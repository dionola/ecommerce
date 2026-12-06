from __future__ import annotations

from app.safety.types import SafetyResult, SafetySource


class NoopSafety:
    """Local/CI fallback; the keyword guard and verifier still run."""

    name = "none"

    async def check(self, text: str, source: SafetySource) -> SafetyResult:
        return SafetyResult(True, self.name)
