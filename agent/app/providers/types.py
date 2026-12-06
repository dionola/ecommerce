from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

Role = Literal["system", "user", "assistant", "tool"]
EventType = Literal["text_delta", "tool_call", "usage", "done"]


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class Message:
    role: Role
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    tool_call_id: str | None = None


@dataclass(frozen=True)
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass
class ChatRequest:
    messages: list[Message]
    system: str = ""
    tools: list[ToolSpec] = field(default_factory=list)
    max_tokens: int = 800
    temperature: float = 0.2


@dataclass(frozen=True)
class ProviderResponse:
    text: str
    tool_calls: list[ToolCall]
    usage: Usage
    provider: str
    model: str


@dataclass(frozen=True)
class StreamEvent:
    type: EventType
    text: str = ""
    tool_call: ToolCall | None = None
    usage: Usage | None = None


class ChatProvider(Protocol):
    name: str
    model: str

    async def complete(self, request: ChatRequest) -> ProviderResponse: ...

    def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]: ...
