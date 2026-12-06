from __future__ import annotations

import asyncio
import random
from collections.abc import AsyncIterator, Awaitable, Callable

from app.providers.errors import ProviderError
from app.providers.metrics import ProviderMetrics
from app.providers.types import ChatProvider, ChatRequest, ProviderResponse, StreamEvent


class RetryingProvider:
    """Retry retryable provider failures with exponential backoff and jitter."""

    def __init__(
        self,
        inner: ChatProvider,
        *,
        max_attempts: int = 3,
        base_delay: float = 0.25,
        max_delay: float = 2.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
        metrics: ProviderMetrics | None = None,
    ) -> None:
        self.inner = inner
        self.name = inner.name
        self.model = inner.model
        self.max_attempts = max(1, max_attempts)
        self.base_delay = base_delay
        self.max_delay = max_delay
        self._sleep = sleep
        self._jitter = jitter
        self._metrics = metrics

    def _delay(self, attempt: int) -> float:
        delay = min(self.max_delay, self.base_delay * (2 ** (attempt - 1)))
        return float(delay * (0.5 + self._jitter()))

    def _record(self, error: ProviderError) -> None:
        if self._metrics is not None:
            self._metrics.record_failure(self.name, error.kind)

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        for attempt in range(1, self.max_attempts + 1):
            try:
                return await self.inner.complete(request)
            except ProviderError as error:
                self._record(error)
                if not error.retryable or attempt == self.max_attempts:
                    raise
                await self._sleep(self._delay(attempt))
        raise AssertionError("unreachable")

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        for attempt in range(1, self.max_attempts + 1):
            emitted = False
            try:
                async for event in self.inner.stream(request):
                    emitted = True
                    yield event
                return
            except ProviderError as error:
                self._record(error)
                if emitted or not error.retryable or attempt == self.max_attempts:
                    raise
                await self._sleep(self._delay(attempt))
