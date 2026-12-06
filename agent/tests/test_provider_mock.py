from typing import Any

from app.providers.mock import MockProvider
from app.providers.types import ChatRequest, Message


def _request() -> ChatRequest:
    return ChatRequest(system="be helpful", messages=[Message(role="user", content="hello")])


async def test_mock_complete_is_deterministic() -> None:
    provider = MockProvider()

    response = await provider.complete(_request())

    assert response.text == "mock: hello"
    assert response.provider == "mock"
    assert response.model == "mock-deterministic"
    assert response.usage.output_tokens == 2
    assert response.tool_calls == []


async def test_mock_stream_emits_deltas_usage_and_done() -> None:
    provider = MockProvider()
    events: list[Any] = [event async for event in provider.stream(_request())]

    assert "".join(event.text for event in events if event.type == "text_delta") == "mock: hello "
    assert events[-2].type == "usage"
    assert events[-1].type == "done"
