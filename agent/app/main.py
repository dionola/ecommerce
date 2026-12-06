import json
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.checkpoint import close_checkpointer, configure_checkpointer
from app.config import settings
from app.graph import checkpoint_status, run_agent, run_agent_stream
from app.identity import identity_from_token
from app.providers import provider_status
from app.router import classify
from app.tools import tool_specs


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    await configure_checkpointer()
    yield
    await close_checkpointer()


app = FastAPI(title="dionola Agent", version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.client_url, "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_buckets: dict[str, deque[float]] = defaultdict(lambda: deque(maxlen=30))


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=settings.max_message_length)
    session_id: str = Field(default="web-demo", max_length=200)
    channel: str = Field(default="web", max_length=32)
    identity_token: str | None = Field(default=None, max_length=4096)


def rate_limited(ip: str) -> bool:
    now = time.time()
    bucket = _buckets[ip]
    while bucket and now - bucket[0] > 60:
        bucket.popleft()
    if len(bucket) >= 20:
        return True
    bucket.append(now)
    return False


def _identity(request: ChatRequest) -> dict[str, Any]:
    return {
        "channel": request.channel.strip().lower() or "web",
        "customer_id": identity_from_token(request.identity_token),
    }


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "agent",
        "mock_llm": settings.use_mock_llm,
        "model": settings.bedrock_model_id or "local-template",
        "provider": provider_status(),
        "checkpoint": checkpoint_status(),
        "tools": len(tool_specs()),
    }


@app.post("/route")
async def route(request: ChatRequest) -> dict[str, str]:
    return {"intent": classify(request.message)}


@app.post("/chat/sync")
async def chat_sync(request: ChatRequest) -> dict[str, Any]:
    identity = _identity(request)
    return await run_agent(
        request.message,
        request.session_id,
        channel=identity["channel"],
        customer_id=identity["customer_id"],
    )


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


def _limited_response(raw: Request) -> StreamingResponse | None:
    ip = raw.client.host if raw.client else "unknown"
    if not rate_limited(ip):
        return None
    return StreamingResponse(
        iter(
            [
                "data: "
                + json.dumps({"error": "Too many messages. Try again in a minute."})
                + "\n\n"
            ]
        ),
        media_type="text/event-stream",
    )


def _event_stream(request: ChatRequest, identity: dict[str, Any]) -> AsyncIterator[str]:
    async def events() -> AsyncIterator[str]:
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
        except Exception:  # noqa: BLE001 - the client needs a safe terminal event
            yield f"data: {json.dumps({'error': 'The assistant is temporarily unavailable.'})}\n\n"

    return events()


@app.post("/chat")
async def chat(request: ChatRequest, raw: Request) -> StreamingResponse:
    limited = _limited_response(raw)
    if limited is not None:
        return limited
    identity = _identity(request)
    return StreamingResponse(
        _event_stream(request, identity),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
