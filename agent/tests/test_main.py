import json
from collections.abc import AsyncIterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import abuse, main
from app.config import settings

client = TestClient(main.app)


@pytest.fixture(autouse=True)
def fresh_abuse_store() -> Any:
    abuse.reset_abuse_store_for_tests()
    yield
    abuse.reset_abuse_store_for_tests()


def test_health_reports_provider_checkpoint_safety_and_tools() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "agent"
    assert body["mock_llm"] is True
    assert body["provider"]["provider"] == "mock"
    assert body["checkpoint"] == "memory"
    assert body["safety"] == "none"
    assert body["abuse"] == "memory"
    assert body["observability"]["tracing"] is False
    assert body["observability"]["sentry"] is False
    assert body["tools"] == 10


def test_route_returns_the_keyword_intent() -> None:
    response = client.post("/route", json={"message": "I want a human", "session_id": "route"})

    assert response.status_code == 200
    assert response.json() == {"intent": "handoff"}


def test_chat_sync_passes_the_injected_identity(monkeypatch: Any) -> None:
    async def fake(message: str, session_id: str, **kwargs: Any) -> dict[str, Any]:
        assert message == "hello"
        assert session_id == "sync"
        assert kwargs["customer_id"] == 7
        assert kwargs["debug"] is False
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


def test_chat_sync_passes_debug_for_evals(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "eval_debug_token", "eval-token")

    async def fake(message: str, session_id: str, **kwargs: Any) -> dict[str, Any]:
        assert kwargs["debug"] is True
        return {
            "answer": "hi",
            "intent": "answer",
            "confidence": 1,
            "citations": [],
            "handoff": False,
            "tool_calls": [{"name": "get_cart", "arguments": {}}],
            "tool_results": [{"tool": "get_cart", "result": {"type": "cart"}}],
        }

    monkeypatch.setattr(main, "run_agent", fake)

    response = client.post(
        "/chat/sync",
        json={"message": "hello", "session_id": "debug", "debug": True},
        headers={"x-eval-token": "eval-token"},
    )

    assert response.status_code == 200
    assert response.json()["tool_results"][0]["tool"] == "get_cart"


def test_chat_sync_rejects_debug_without_the_eval_token(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "eval_debug_token", "eval-token")

    response = client.post(
        "/chat/sync",
        json={"message": "hello", "session_id": "debug-denied", "debug": True},
    )

    assert response.status_code == 403
    assert response.json()["error"] == "Eval debug is not enabled."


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
    events = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert events[0] == {"citations": [{"title": "Delivery", "url": "/delivery"}]}
    assert {"delta": "hello "} in events
    assert {"replace": "hello world"} in events
    assert events[-1]["done"] is True


def test_chat_rate_limit_returns_a_friendly_error(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "rate_limit_ip_per_minute", 0)

    response = client.post("/chat", json={"message": "hello", "session_id": "limited"})

    assert response.status_code == 200
    assert "Too many messages" in response.text


def test_chat_sync_rate_limit_returns_429(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "rate_limit_ip_per_minute", 0)

    response = client.post("/chat/sync", json={"message": "hello", "session_id": "limited"})

    assert response.status_code == 429
    assert response.json()["error"] == "Too many messages. Try again in a minute."


def test_chat_kill_switch_blocks_all_paths(monkeypatch: Any) -> None:
    store = abuse.get_abuse_store()
    monkeypatch.setattr(settings, "rate_limit_ip_per_minute", 100)

    async def enabled() -> bool:
        return True

    monkeypatch.setattr(store, "kill_switch", enabled)

    response = client.post("/chat/sync", json={"message": "hello", "session_id": "killed"})

    assert response.status_code == 503
    assert "resting" in response.json()["error"]


def test_turnstile_is_required_only_for_a_new_web_session(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "turnstile_secret", "secret")
    monkeypatch.setattr(main, "thread_exists", lambda channel, user: _false())
    monkeypatch.setattr(main, "verify_turnstile", lambda token, ip, secret: _false())

    blocked = client.post("/chat/sync", json={"message": "hi", "session_id": "new"})
    assert blocked.status_code == 403

    monkeypatch.setattr(main, "thread_exists", lambda channel, user: _true())

    async def fake(message: str, session_id: str, **kwargs: Any) -> dict[str, Any]:
        return {
            "answer": "ok",
            "intent": "answer",
            "confidence": 1,
            "citations": [],
            "handoff": False,
        }

    monkeypatch.setattr(main, "run_agent", fake)
    allowed = client.post("/chat/sync", json={"message": "hi", "session_id": "existing"})
    assert allowed.status_code == 200


async def _false() -> bool:
    return False


async def _true() -> bool:
    return True


def test_chat_disabled_returns_resting_message(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "chat_enabled", False)
    response = client.post("/chat/sync", json={"message": "hi", "session_id": "off"})
    assert response.status_code == 503
    assert "resting" in response.json()["error"]
    assert client.get("/health").json()["chat_enabled"] is False


def test_admin_endpoints_require_a_token(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "admin_token", "admin-token")
    assert client.get("/admin/status").status_code == 401
    authorized = {"Authorization": "Bearer admin-token"}
    assert client.get("/admin/status", headers=authorized).status_code == 200
    assert client.post("/admin/kill-switch", headers=authorized, json={"enabled": True}).json()[
        "kill_switch"
    ] is True
