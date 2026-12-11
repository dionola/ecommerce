import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.abuse import (
    admin_status,
    close_abuse_store,
    configure_abuse_store,
    get_abuse_store,
)
from app.checkpoint import close_checkpointer, configure_checkpointer
from app.config import settings
from app.graph import (
    checkpoint_status,
    run_agent,
    run_agent_stream,
    thread_exists,
)
from app.identity import identity_from_token
from app.observability import (
    capture_exception,
    configure_observability,
    flush_traces,
    observability_status,
    shutdown_observability,
)
from app.providers import provider_status
from app.router import classify
from app.safety import safety_status
from app.tools import tool_specs
from app.turnstile import verify_turnstile


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    await configure_abuse_store()
    await configure_checkpointer()
    yield
    await close_checkpointer()
    await close_abuse_store()
    shutdown_observability()


app = FastAPI(title="dionola Agent", version="0.3.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.client_url, "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
configure_observability(app)


class AbuseBlocked(Exception):
    def __init__(self, message: str, status: int = 429) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=settings.max_message_length)
    session_id: str = Field(default="web-demo", max_length=200)
    channel: str = Field(default="web", max_length=32)
    identity_token: str | None = Field(default=None, max_length=4096)
    turnstile_token: str | None = Field(default=None, max_length=4096)
    debug: bool = False


class KillSwitchRequest(BaseModel):
    enabled: bool


def _identity(request: ChatRequest) -> dict[str, Any]:
    return {
        "channel": request.channel.strip().lower() or "web",
        "customer_id": identity_from_token(request.identity_token),
    }


def _remote_ip(raw: Request) -> str:
    forwarded = raw.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return raw.client.host if raw.client else "unknown"


async def _kill_or_budget() -> AbuseBlocked | None:
    if not settings.chat_enabled:
        return AbuseBlocked(
            "The assistant is resting for today. Please try again later or contact support.",
            503,
        )
    store = get_abuse_store()
    if await store.kill_switch() or await store.budget_exceeded():
        return AbuseBlocked(
            "The assistant is resting for today. Please try again later or contact support.",
            503,
        )
    return None


async def _rate_guard(request: ChatRequest, raw: Request, identity: dict[str, Any]) -> None:
    store = get_abuse_store()
    ip = _remote_ip(raw)
    if await store.check_rate("ip", ip, settings.rate_limit_ip_per_minute):
        raise AbuseBlocked("Too many messages. Try again in a minute.", 429)
    session_key = f"{identity['channel']}:{request.session_id}"
    if await store.check_rate("session", session_key, settings.rate_limit_session_per_minute):
        raise AbuseBlocked("Too many messages. Try again in a minute.", 429)


async def _turnstile_guard(
    request: ChatRequest, raw: Request, identity: dict[str, Any]
) -> None:
    if identity["channel"] != "web":
        return
    if await thread_exists(identity["channel"], request.session_id):
        return
    if not await verify_turnstile(
        request.turnstile_token, _remote_ip(raw), settings.turnstile_secret
    ):
        raise AbuseBlocked("Please complete the security check.", 403)


async def _entry_guard(request: ChatRequest, raw: Request, identity: dict[str, Any]) -> None:
    blocked = await _kill_or_budget()
    if blocked is not None:
        raise blocked
    await _rate_guard(request, raw, identity)
    await _turnstile_guard(request, raw, identity)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "agent",
        "mock_llm": settings.use_mock_llm,
        "chat_enabled": settings.chat_enabled,
        "model": settings.bedrock_model_id or "local-template",
        "provider": provider_status(),
        "checkpoint": checkpoint_status(),
        "safety": safety_status(),
        "abuse": get_abuse_store().backend,
        "observability": observability_status(),
        "tools": len(tool_specs()),
    }


@app.post("/route")
async def route(request: ChatRequest) -> dict[str, str]:
    return {"intent": classify(request.message)}


def _debug_authorized(raw: Request) -> bool:
    import hmac

    token = settings.eval_debug_token
    header = raw.headers.get("x-eval-token", "")
    return bool(token) and hmac.compare_digest(header, token)


@app.post("/chat/sync")
async def chat_sync(request: ChatRequest, raw: Request) -> Any:
    identity = _identity(request)
    debug = request.debug and _debug_authorized(raw)
    if request.debug and not debug:
        return JSONResponse({"error": "Eval debug is not enabled."}, status_code=403)
    try:
        await _entry_guard(request, raw, identity)
    except AbuseBlocked as blocked:
        return JSONResponse({"error": blocked.message}, status_code=blocked.status)
    try:
        return await run_agent(
            request.message,
            request.session_id,
            channel=identity["channel"],
            customer_id=identity["customer_id"],
            debug=debug,
        )
    finally:
        flush_traces()


def _sse_payload(event: dict[str, Any]) -> dict[str, Any] | None:
    kind = event.get("type")
    if kind == "text_delta":
        return {"delta": event.get("text", "")}
    if kind == "citations":
        return {"citations": event.get("citations", [])}
    if kind == "replace":
        return {"replace": event.get("text", "")}
    if event.get("done"):
        return {
            "done": True,
            "intent": event.get("intent", "answer"),
            "confidence": event.get("confidence", 0),
            "citations": event.get("citations", []),
            "handoff": event.get("handoff", False),
            "answer": event.get("answer", ""),
        }
    return None


def _blocked_stream(message: str) -> StreamingResponse:
    body = f"data: {json.dumps({'error': message})}\n\n"
    return StreamingResponse(
        iter([body]),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache"},
    )


async def _chat_events(request: ChatRequest, identity: dict[str, Any]) -> AsyncIterator[str]:
    try:
        async for event in run_agent_stream(
            request.message,
            request.session_id,
            channel=identity["channel"],
            customer_id=identity["customer_id"],
        ):
            payload = _sse_payload(event)
            if payload is not None:
                yield f"data: {json.dumps(payload)}\n\n"
    except Exception as error:  # noqa: BLE001 - the client needs a safe terminal event
        capture_exception(error, source="chat_stream")
        yield f"data: {json.dumps({'error': 'The assistant is temporarily unavailable.'})}\n\n"
    finally:
        flush_traces()


async def _chat_blocked(
    request: ChatRequest, raw: Request
) -> tuple[StreamingResponse | None, dict[str, Any]]:
    identity = _identity(request)
    try:
        await _entry_guard(request, raw, identity)
    except AbuseBlocked as blocked:
        return _blocked_stream(blocked.message), identity
    return None, identity


@app.post("/chat")
async def chat(request: ChatRequest, raw: Request) -> StreamingResponse:
    blocked, identity = await _chat_blocked(request, raw)
    if blocked is not None:
        return blocked
    return StreamingResponse(
        _chat_events(request, identity),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _admin_authorized(raw: Request) -> bool:
    import hmac

    token = settings.admin_token
    header = raw.headers.get("authorization", "")
    return bool(token) and hmac.compare_digest(header, f"Bearer {token}")


@app.get("/admin/status")
async def admin_status_endpoint(raw: Request) -> Any:
    if not _admin_authorized(raw):
        return JSONResponse({"error": "Unauthorized"}, status_code=401)
    status = await admin_status()
    status.update(
        {
            "safety": safety_status(),
            "checkpoint": checkpoint_status(),
            "provider": provider_status(),
            "observability": observability_status(),
        }
    )
    return status


@app.post("/admin/kill-switch")
async def kill_switch_endpoint(request: KillSwitchRequest, raw: Request) -> Any:
    if not _admin_authorized(raw):
        return JSONResponse({"error": "Unauthorized"}, status_code=401)
    store = get_abuse_store()
    await store.set_kill_switch(request.enabled)
    return {"ok": True, "kill_switch": await store.kill_switch()}
