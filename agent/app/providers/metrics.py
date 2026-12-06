from __future__ import annotations

from threading import Lock


class ProviderMetrics:
    """Small in-process counter. Phase 8 replaces this with OpenTelemetry spans."""

    def __init__(self) -> None:
        self._counts: dict[str, int] = {}
        self._lock = Lock()

    def record_failure(self, provider: str, kind: str) -> None:
        key = f"{provider}:{kind}"
        with self._lock:
            self._counts[key] = self._counts.get(key, 0) + 1

    def snapshot(self) -> dict[str, int]:
        with self._lock:
            return dict(sorted(self._counts.items()))

    def reset(self) -> None:
        with self._lock:
            self._counts.clear()


provider_metrics = ProviderMetrics()
