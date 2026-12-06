import json
import time
from collections import deque
from collections.abc import AsyncIterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import main

client = TestClient(main.app)


@pytest.fixture(autouse=True)
def clear_rate_limit_buckets() -> Any:
    main._buckets.clear()
    yield
    main._buckets.clear()


def test_health_reports_provider_checkpoint_and_tools() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "agent"
    assert body["mock_llm"] is True
    assert body["model"] == "local-template"
    assert body["provider"]["provider"] == "mock"
    assert body["provider"]["model"] == "mock-deterministic"
    assert body["checkpoint"] == "memory"
    assert body["tools"] == 10
    assert "errors" in body["provider"]


def test_route_returns_the_keyword_intent() -> None:
    response = client.post("/route", json={"message": "I want a human", "session_id": "route"})

    assert response.status_code == 200
    assert response.json() == {"intent": "handoff"}


def test_chat_sync_passes_the_injected_identity(monkeypatch: Any) -> None:
    async def fake(message: str, session_id: str, **kwargs: Any) -> dict[str, Any]:
        assert message == "hello"
        assert session_id == "sync"
        assert kwargs["channel"] == "web"
        assert kwargs["customer_id"] == 7
        return {
            "answer": "hi",
            "intent": "answer",
            "confidence": 0.9,
            "citations": [],
            "handoff": False,
            "history": [],
        }

    monkeypatch.setattr(main, "run_agent", fake)
    monkeypatch.setattr(main, "identity_from_token", lambda token: 7 if token == "signed" else None)

    response = client.post(
        "/chat/sync",
        json={"message": "hello", "session_id": "sync", "identity_token": "signed"},
    )

    assert response.status_code == 200
    assert response.json()["answer"] == "hi"


def test_chat_streams_citations_deltas_replace_and_done(monkeypatch: Any) -> None:
    async def fake(
        message: str, session_id: str, *, channel: str = "web", customer_id: int | None = None
    ) -> AsyncIterator[dict[str, Any]]:
        yield {"type": "citations", "citations": [{"title": "Delivery", "url": "/delivery"}]}
        yield {"type": "text_delta", "text": "hello "}
        yield {"type": "text_delta", "text": "world"}
        yield {"type": "replace", "text": "hello world"}
        yield {
            "done": True,
            "intent": "answer",
            "confidence": 0.9,
            "citations": [{"title": "Delivery", "url": "/delivery"}],
            "handoff": False,
            "answer": "hello world",
        }

    monkeypatch.setattr(main, "run_agent_stream", fake)

    response = client.post("/chat", json={"message": "hello", "session_id": "stream"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert events[0] == {
        "citations": [{"title": "Delivery", "url": "/delivery"}]
    }
    assert {"delta": "hello "} in events
    assert {"replace": "hello world"} in events
    assert events[-1]["done"] is True
    assert events[-1]["citations"] == [{"title": "Delivery", "url": "/delivery"}]


def test_chat_rate_limit_returns_a_friendly_error() -> None:
    main._buckets["testclient"] = deque([time.time() for _ in range(20)], maxlen=30)

    response = client.post("/chat", json={"message": "hello", "session_id": "limited"})

    assert response.status_code == 200
    assert "Too many messages" in response.text


def test_chat_rate_limit_expires_old_entries(monkeypatch: Any) -> None:
    old = time.time() - 120
    main._buckets["testclient"] = deque([old for _ in range(20)], maxlen=30)

    async def fake(
        message: str, session_id: str, *, channel: str = "web", customer_id: int | None = None
    ) -> AsyncIterator[dict[str, Any]]:
        yield {"type": "text_delta", "text": "ok"}
        yield {"done": True, "intent": "answer", "confidence": 1, "citations": [], "handoff": False}

    monkeypatch.setattr(main, "run_agent_stream", fake)

    response = client.post("/chat", json={"message": "hello", "session_id": "expired"})

    assert "Too many messages" not in response.text
    assert '"done": true' in response.text
