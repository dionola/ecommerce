from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Sequence

from app.providers.errors import ProviderError, ProviderUnavailable
from app.providers.metrics import ProviderMetrics, provider_metrics
from app.providers.types import ChatProvider, ChatRequest, ProviderResponse, StreamEvent

logger = logging.getLogger(__name__)


class FallbackProvider:
    """Try providers in order. A stream is only retried before its first event."""

    def __init__(
        self,
        providers: Sequence[ChatProvider],
        *,
        metrics: ProviderMetrics | None = None,
    ) -> None:
        if not providers:
            raise ValueError("FallbackProvider needs at least one provider")
        self.providers = list(providers)
        self.name = "|".join(provider.name for provider in self.providers)
        self.model = self.providers[0].model
        self._metrics = metrics or provider_metrics

    def _log(self, provider: ChatProvider, error: ProviderError) -> None:
        self._metrics.record_failure("router", f"fallback_{provider.name}")
        logger.warning(
            "provider_failure",
            extra={
                "provider": provider.name,
                "kind": error.kind,
                "retryable": error.retryable,
                "status_code": error.status_code,
            },
        )

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        last: ProviderError | None = None
        for provider in self.providers:
            try:
                return await provider.complete(request)
            except ProviderError as error:
                last = error
                self._log(provider, error)
        raise ProviderUnavailable(str(last) if last else "no providers configured")

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        last: ProviderError | None = None
        for provider in self.providers:
            emitted = False
            try:
                async for event in provider.stream(request):
                    emitted = True
                    yield event
                return
            except ProviderError as error:
                last = error
                self._log(provider, error)
                if emitted:
                    raise
        raise ProviderUnavailable(str(last) if last else "no providers configured")
