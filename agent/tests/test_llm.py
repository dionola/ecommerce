import json
from typing import Any

from app import llm
from app.config import settings


class _Body:
    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload

    def read(self) -> bytes:
        return json.dumps(self.payload).encode()


class _Client:
    def __init__(self, payload: dict[str, Any] | None = None) -> None:
        self.payload = payload
        self.calls: list[dict[str, Any]] = []

    def invoke_model(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return {"body": _Body(self.payload or {})}


class _FailingClient:
    def invoke_model(self, **kwargs: Any) -> dict[str, Any]:
        raise RuntimeError("bedrock unavailable")


def test_mock_mode_returns_none(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "use_mock_llm", True)
    assert llm.bedrock_reply("system", "user") is None


def test_missing_model_id_returns_none(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "use_mock_llm", False)
    monkeypatch.setattr(settings, "bedrock_model_id", "")
    assert llm.bedrock_reply("system", "user") is None


def test_success_returns_the_first_text_block(monkeypatch: Any) -> None:
    client = _Client({"content": [{"text": "hello"}]})
    monkeypatch.setattr(settings, "use_mock_llm", False)
    monkeypatch.setattr(settings, "bedrock_model_id", "test-model")
    monkeypatch.setattr(llm.boto3, "client", lambda *args, **kwargs: client)

    assert llm.bedrock_reply("system", "user") == "hello"
    assert client.calls[0]["modelId"] == "test-model"
    assert client.calls[0]["contentType"] == "application/json"


def test_empty_content_returns_none(monkeypatch: Any) -> None:
    client = _Client({"content": []})
    monkeypatch.setattr(settings, "use_mock_llm", False)
    monkeypatch.setattr(settings, "bedrock_model_id", "test-model")
    monkeypatch.setattr(llm.boto3, "client", lambda *args, **kwargs: client)

    assert llm.bedrock_reply("system", "user") is None


def test_content_without_text_returns_none(monkeypatch: Any) -> None:
    client = _Client({"content": [{"type": "tool_use"}]})
    monkeypatch.setattr(settings, "use_mock_llm", False)
    monkeypatch.setattr(settings, "bedrock_model_id", "test-model")
    monkeypatch.setattr(llm.boto3, "client", lambda *args, **kwargs: client)

    assert llm.bedrock_reply("system", "user") is None


def test_provider_failure_is_not_raised(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "use_mock_llm", False)
    monkeypatch.setattr(settings, "bedrock_model_id", "test-model")
    monkeypatch.setattr(llm.boto3, "client", lambda *args, **kwargs: _FailingClient())

    assert llm.bedrock_reply("system", "user") is None
