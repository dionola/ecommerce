from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Protocol

SafetySource = Literal["input", "output"]


@dataclass(frozen=True)
class SafetyResult:
    allowed: bool
    provider: str
    reason: str = ""


class SafetyError(Exception):
    def __init__(self, message: str, provider: str) -> None:
        super().__init__(message)
        self.provider = provider


class SafetyProvider(Protocol):
    name: str

    async def check(self, text: str, source: SafetySource) -> SafetyResult: ...
