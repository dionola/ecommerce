from collections.abc import AsyncIterator

import pytest

from app.providers.errors import ProviderError, ProviderUnavailable
from app.providers.fallback import FallbackProvider
from app.providers.metrics import ProviderMetrics
from app.providers.types import ChatRequest, Message, ProviderResponse, StreamEvent, Usage


def _request() -> ChatRequest:
    return ChatRequest(messages=[Message(role="user", content="hi")])


def _response(provider: str) -> ProviderResponse:
    return ProviderResponse(
        text=f"{provider} answer",
        tool_calls=[],
        usage=Usage(input_tokens=1, output_tokens=1),
        provider=provider,
        model=f"{provider}-model",
    )


class FakeProvider:
    def __init__(
        self,
        name: str,
        *,
        fail: bool = False,
        fail_stream_before_event: bool = False,
        fail_stream_after_event: bool = False,
    ) -> None:
        self.name = name
        self.model = f"{name}-model"
        self.fail = fail
        self.fail_stream_before_event = fail_stream_before_event
        self.fail_stream_after_event = fail_stream_after_event

    def _error(self) -> ProviderError:
        return ProviderError("down", provider=self.name, kind="http_error", retryable=True)

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        if self.fail:
            raise self._error()
        return _response(self.name)

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        if self.fail_stream_before_event:
            raise self._error()
        yield StreamEvent(type="text_delta", text=f"{self.name} ")
        if self.fail_stream_after_event:
            raise self._error()
        yield StreamEvent(type="done")


async def test_fallback_uses_the_second_provider() -> None:
    metrics = ProviderMetrics()
    primary = FakeProvider("primary", fail=True)
    secondary = FakeProvider("secondary")
    provider = FallbackProvider([primary, secondary], metrics=metrics)

    result = await provider.complete(_request())

    assert result.text == "secondary answer"
    assert metrics.snapshot() == {"router:fallback_primary": 1}


async def test_fallback_raises_a_user_safe_error_when_all_fail() -> None:
    metrics = ProviderMetrics()
    provider = FallbackProvider(
        [FakeProvider("primary", fail=True), FakeProvider("secondary", fail=True)],
        metrics=metrics,
    )

    with pytest.raises(ProviderUnavailable) as caught:
        await provider.complete(_request())

    assert "temporarily unavailable" in caught.value.user_message
    assert metrics.snapshot() == {
        "router:fallback_primary": 1,
        "router:fallback_secondary": 1,
    }


async def test_fallback_streams_from_the_second_provider_before_output() -> None:
    primary = FakeProvider("primary", fail_stream_before_event=True)
    secondary = FakeProvider("secondary")
    provider = FallbackProvider([primary, secondary], metrics=ProviderMetrics())

    events = [event async for event in provider.stream(_request())]

    assert [event.text for event in events if event.type == "text_delta"] == ["secondary "]
    assert events[-1].type == "done"


async def test_fallback_does_not_switch_after_partial_output() -> None:
    primary = FakeProvider("primary", fail_stream_after_event=True)
    secondary = FakeProvider("secondary")
    provider = FallbackProvider([primary, secondary], metrics=ProviderMetrics())

    with pytest.raises(ProviderError):
        _ = [event async for event in provider.stream(_request())]


def test_fallback_needs_at_least_one_provider() -> None:
    with pytest.raises(ValueError):
        FallbackProvider([])
