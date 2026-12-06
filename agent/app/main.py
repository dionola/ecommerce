import asyncio
import json
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.graph import run_agent
from app.providers import provider_status
from app.router import classify

app = FastAPI(title="dionola Agent", version="0.1.0")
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
    session_id: str = Field(default="web-demo", max_length=120)
    order_token: str | None = None


def rate_limited(ip: str) -> bool:
    now = time.time()
    bucket = _buckets[ip]
    while bucket and now - bucket[0] > 60:
        bucket.popleft()
    if len(bucket) >= 20:
        return True
    bucket.append(now)
    return False


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "agent",
        "mock_llm": settings.use_mock_llm,
        "model": settings.bedrock_model_id or "local-template",
        "provider": provider_status(),
    }


@app.post("/route")
async def route(request: ChatRequest) -> dict[str, str]:
    return {"intent": classify(request.message)}


@app.post("/chat/sync")
async def chat_sync(request: ChatRequest) -> dict[str, Any]:
    return await run_agent(request.message, request.session_id, request.order_token)


@app.post("/chat")
async def chat(request: ChatRequest, raw: Request) -> StreamingResponse:
    ip = raw.client.host if raw.client else "unknown"
    if rate_limited(ip):
        return StreamingResponse(
            iter(
                [
                    "data: "
                    + json.dumps({'error': 'Too many messages. Try again in a minute.'})
                    + "\n\n"
                ]
            ),
            media_type="text/event-stream",
        )

    result = await run_agent(request.message, request.session_id, request.order_token)

    async def events() -> AsyncIterator[str]:
        for word in result["answer"].split(" "):
            yield f"data: {json.dumps({'delta': word + ' '})}\n\n"
            await asyncio.sleep(0.01)
        payload = {
            "done": True,
            "intent": result["intent"],
            "confidence": result["confidence"],
            "citations": result["citations"],
            "handoff": result["handoff"],
        }
        yield f"data: {json.dumps(payload)}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
