from collections.abc import AsyncIterator

import pytest

from app.providers.errors import ProviderError
from app.providers.metrics import ProviderMetrics
from app.providers.retry import RetryingProvider
from app.providers.types import ChatRequest, Message, ProviderResponse, StreamEvent, Usage


def _request() -> ChatRequest:
    return ChatRequest(messages=[Message(role="user", content="hi")])


def _response(text: str) -> ProviderResponse:
    return ProviderResponse(
        text=text,
        tool_calls=[],
        usage=Usage(input_tokens=1, output_tokens=1),
        provider="fake",
        model="fake-model",
    )


class FlakyProvider:
    name = "fake"
    model = "fake-model"

    def __init__(
        self,
        *,
        complete_failures: int = 0,
        stream_failures: int = 0,
        emit_before_stream_failure: bool = False,
        retryable: bool = True,
    ) -> None:
        self.complete_failures = complete_failures
        self.stream_failures = stream_failures
        self.emit_before_stream_failure = emit_before_stream_failure
        self.retryable = retryable
        self.complete_calls = 0
        self.stream_calls = 0

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        self.complete_calls += 1
        if self.complete_calls <= self.complete_failures:
            raise ProviderError(
                "temporary",
                provider=self.name,
                kind="http_error",
                retryable=self.retryable,
            )
        return _response("ok")

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        self.stream_calls += 1
        if self.stream_calls <= self.stream_failures:
            if self.emit_before_stream_failure:
                yield StreamEvent(type="text_delta", text="partial")
            raise ProviderError(
                "temporary",
                provider=self.name,
                kind="http_error",
                retryable=self.retryable,
            )
        yield StreamEvent(type="text_delta", text="ok")
        yield StreamEvent(type="done")


async def test_retry_succeeds_after_retryable_failures_with_jitter() -> None:
    inner = FlakyProvider(complete_failures=2)
    sleeps: list[float] = []

    async def sleep(delay: float) -> None:
        sleeps.append(delay)

    metrics = ProviderMetrics()
    provider = RetryingProvider(
        inner,
        max_attempts=3,
        base_delay=0.1,
        max_delay=1.0,
        sleep=sleep,
        jitter=lambda: 0.0,
        metrics=metrics,
    )

    result = await provider.complete(_request())

    assert result.text == "ok"
    assert inner.complete_calls == 3
    assert sleeps == [0.05, 0.1]
    assert metrics.snapshot() == {"fake:http_error": 2}


async def test_retry_does_not_retry_a_non_retryable_error() -> None:
    inner = FlakyProvider(complete_failures=1, retryable=False)
    provider = RetryingProvider(inner, max_attempts=3)

    with pytest.raises(ProviderError):
        await provider.complete(_request())

    assert inner.complete_calls == 1


async def test_retry_stops_at_max_attempts() -> None:
    inner = FlakyProvider(complete_failures=5)
    provider = RetryingProvider(inner, max_attempts=2)

    with pytest.raises(ProviderError):
        await provider.complete(_request())

    assert inner.complete_calls == 2


async def test_retry_stream_before_first_event() -> None:
    inner = FlakyProvider(stream_failures=1)
    provider = RetryingProvider(inner, max_attempts=3, sleep=_no_sleep)

    events = [event async for event in provider.stream(_request())]

    assert inner.stream_calls == 2
    assert [event.type for event in events] == ["text_delta", "done"]


async def test_retry_stream_does_not_retry_after_output() -> None:
    inner = FlakyProvider(stream_failures=1, emit_before_stream_failure=True)
    provider = RetryingProvider(inner, max_attempts=3, sleep=_no_sleep)

    with pytest.raises(ProviderError):
        _ = [event async for event in provider.stream(_request())]

    assert inner.stream_calls == 1


async def _no_sleep(delay: float) -> None:
    return None
