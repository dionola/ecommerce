from __future__ import annotations

from collections.abc import AsyncIterator

from app.providers.types import (
    ChatRequest,
    ProviderResponse,
    StreamEvent,
    Usage,
)


class MockProvider:
    """Deterministic provider for tests and CI. Never used for a real answer."""

    name = "mock"

    def __init__(self, model: str = "mock-deterministic") -> None:
        self.model = model

    def _text(self, request: ChatRequest) -> str:
        user = next(
            (message.content for message in reversed(request.messages) if message.role == "user"),
            "",
        )
        return f"mock: {user}"

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        text = self._text(request)
        return ProviderResponse(
            text=text,
            tool_calls=[],
            usage=Usage(input_tokens=len(request.system.split()), output_tokens=len(text.split())),
            provider=self.name,
            model=self.model,
        )

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        text = self._text(request)
        for word in text.split(" "):
            yield StreamEvent(type="text_delta", text=f"{word} ")
        yield StreamEvent(
            type="usage",
            usage=Usage(input_tokens=len(request.system.split()), output_tokens=len(text.split())),
        )
        yield StreamEvent(type="done")
