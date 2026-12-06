import json
import time
from collections import deque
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


def test_health_reports_local_template_mode() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "agent"
    assert body["mock_llm"] is True
    assert body["model"] == "local-template"
    assert body["provider"]["provider"] == "mock"
    assert body["provider"]["model"] == "mock-deterministic"
    assert "errors" in body["provider"]


def test_route_returns_the_keyword_intent() -> None:
    response = client.post("/route", json={"message": "I want a human", "session_id": "route"})

    assert response.status_code == 200
    assert response.json() == {"intent": "handoff"}


def test_chat_sync_returns_the_agent_result(monkeypatch: Any) -> None:
    async def fake(message: str, session_id: str, order_token: str | None) -> dict[str, Any]:
        assert message == "hello"
        assert session_id == "sync"
        assert order_token is None
        return {
            "answer": "hi",
            "intent": "browse",
            "confidence": 0.9,
            "citations": [],
            "handoff": False,
            "history": [],
        }

    monkeypatch.setattr(main, "run_agent", fake)

    response = client.post("/chat/sync", json={"message": "hello", "session_id": "sync"})

    assert response.status_code == 200
    assert response.json()["answer"] == "hi"


def test_chat_streams_word_deltas_and_a_done_event(monkeypatch: Any) -> None:
    async def fake(message: str, session_id: str, order_token: str | None) -> dict[str, Any]:
        return {
            "answer": "hello world",
            "intent": "browse",
            "confidence": 0.9,
            "citations": [{"title": "Product", "url": "/product/1"}],
            "handoff": False,
        }

    monkeypatch.setattr(main, "run_agent", fake)

    response = client.post("/chat", json={"message": "hello", "session_id": "stream"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert {"delta": "hello "} in events
    assert {"delta": "world "} in events
    assert events[-1]["done"] is True
    assert events[-1]["citations"] == [{"title": "Product", "url": "/product/1"}]


def test_chat_rate_limit_returns_a_friendly_error() -> None:
    main._buckets["testclient"] = deque([time.time() for _ in range(20)], maxlen=30)

    response = client.post("/chat", json={"message": "hello", "session_id": "limited"})

    assert response.status_code == 200
    assert "Too many messages" in response.text


def test_chat_rate_limit_expires_old_entries(monkeypatch: Any) -> None:
    old = time.time() - 120
    main._buckets["testclient"] = deque([old for _ in range(20)], maxlen=30)

    async def fake(message: str, session_id: str, order_token: str | None) -> dict[str, Any]:
        return {
            "answer": "ok",
            "intent": "browse",
            "confidence": 0.9,
            "citations": [],
            "handoff": False,
        }

    monkeypatch.setattr(main, "run_agent", fake)

    response = client.post("/chat", json={"message": "hello", "session_id": "expired"})

    assert "Too many messages" not in response.text
    assert '"done": true' in response.text
