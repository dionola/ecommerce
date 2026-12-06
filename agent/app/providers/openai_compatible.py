from __future__ import annotations

import json
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import httpx

from app.providers.errors import ProviderConfigError, ProviderError
from app.providers.types import (
    ChatRequest,
    Message,
    ProviderResponse,
    StreamEvent,
    ToolCall,
    Usage,
)

TokenProvider = Callable[[], Awaitable[str]]


async def _constant(value: str) -> str:
    return value


def _json_arguments(raw: str | None, provider: str) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ProviderError(
            "tool arguments were not valid JSON",
            provider=provider,
            kind="invalid_tool_arguments",
        ) from error
    if not isinstance(parsed, dict):
        raise ProviderError(
            "tool arguments must be a JSON object",
            provider=provider,
            kind="invalid_tool_arguments",
        )
    return parsed


class _ToolCallAccumulator:
    def __init__(self) -> None:
        self._calls: dict[int, dict[str, str]] = {}

    def add(self, delta: dict[str, Any]) -> None:
        index = int(delta.get("index", 0))
        entry = self._calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
        if delta.get("id"):
            entry["id"] = str(delta["id"])
        function = delta.get("function") or {}
        if function.get("name"):
            entry["name"] = str(function["name"])
        if function.get("arguments"):
            entry["arguments"] += str(function["arguments"])

    def finish(self, provider: str) -> list[ToolCall]:
        calls: list[ToolCall] = []
        for index in sorted(self._calls):
            entry = self._calls[index]
            if not entry["name"]:
                continue
            calls.append(
                ToolCall(
                    id=entry["id"] or f"call_{index}",
                    name=entry["name"],
                    arguments=_json_arguments(entry["arguments"], provider),
                )
            )
        return calls


class OpenAICompatibleProvider:
    """Chat Completions adapter used by OpenAI, Azure OpenAI and Vertex.

    Azure OpenAI's current `/openai/v1/` endpoint and Vertex's OpenAI-compatible
    endpoint accept the same request shape, so they share this transport.
    """

    def __init__(
        self,
        *,
        name: str,
        base_url: str,
        model: str,
        api_key: str = "",
        token_provider: TokenProvider | None = None,
        auth_header: str = "Authorization",
        auth_prefix: str = "Bearer ",
        timeout: float = 20.0,
        max_tokens_field: str = "max_completion_tokens",
        include_temperature: bool = False,
        include_stream_usage: bool = True,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        if not api_key and token_provider is None:
            raise ProviderConfigError(
                f"{name} needs an API key or token provider",
                provider=name,
                kind="missing_credentials",
            )
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._api_key = api_key
        self._token_provider = token_provider or (lambda: _constant(api_key))
        self._auth_header = auth_header
        self._auth_prefix = auth_prefix
        self.timeout = timeout
        self.max_tokens_field = max_tokens_field
        self.include_temperature = include_temperature
        self.include_stream_usage = include_stream_usage
        self.extra_headers = extra_headers or {}

    @property
    def endpoint(self) -> str:
        return f"{self.base_url}/chat/completions"

    async def _headers(self) -> dict[str, str]:
        token = await self._token_provider()
        if not token:
            raise ProviderConfigError(
                f"{self.name} returned an empty access token",
                provider=self.name,
                kind="missing_credentials",
            )
        headers = {
            "Content-Type": "application/json",
            self._auth_header: f"{self._auth_prefix}{token}",
        }
        headers.update(self.extra_headers)
        return headers

    def _message_payload(self, message: Message) -> dict[str, Any]:
        if message.role == "assistant":
            item: dict[str, Any] = {"role": "assistant", "content": message.content or None}
            if message.tool_calls:
                item["tool_calls"] = [
                    {
                        "id": call.id,
                        "type": "function",
                        "function": {"name": call.name, "arguments": json.dumps(call.arguments)},
                    }
                    for call in message.tool_calls
                ]
            return item
        if message.role == "tool":
            return {
                "role": "tool",
                "tool_call_id": message.tool_call_id,
                "content": message.content,
            }
        return {"role": message.role, "content": message.content}

    def _payload(self, request: ChatRequest, *, stream: bool) -> dict[str, Any]:
        messages = [self._message_payload(message) for message in request.messages]
        if request.system:
            messages.insert(0, {"role": "system", "content": request.system})
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": stream,
            self.max_tokens_field: request.max_tokens,
        }
        if self.include_temperature:
            payload["temperature"] = request.temperature
        if request.tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.input_schema,
                    },
                }
                for tool in request.tools
            ]
        if stream and self.include_stream_usage:
            payload["stream_options"] = {"include_usage": True}
        return payload

    def _error(self, response: httpx.Response, detail: str = "") -> ProviderError:
        status = response.status_code
        retryable = status in {408, 409, 425, 429} or status >= 500
        kind = "rate_limit" if status == 429 else "http_error"
        message = f"HTTP {status}"
        if detail:
            message = f"{message}: {detail[:300]}"
        return ProviderError(
            message,
            provider=self.name,
            kind=kind,
            retryable=retryable,
            status_code=status,
        )

    async def _read_error(self, response: httpx.Response) -> ProviderError:
        try:
            detail = (await response.aread()).decode("utf-8", "replace")
        except httpx.HTTPError:
            detail = ""
        return self._error(response, detail)

    @staticmethod
    def _usage(body: dict[str, Any]) -> Usage:
        usage = body.get("usage") or {}
        return Usage(
            input_tokens=int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0),
            output_tokens=int(usage.get("completion_tokens") or usage.get("output_tokens") or 0),
        )

    def _parse_completion(self, body: dict[str, Any]) -> ProviderResponse:
        if body.get("error"):
            raise ProviderError(
                str(body["error"]),
                provider=self.name,
                kind="provider_error",
            )
        choices = body.get("choices") or []
        if not choices:
            raise ProviderError(
                "response had no choices", provider=self.name, kind="empty_response"
            )
        message = choices[0].get("message") or {}
        calls: list[ToolCall] = []
        for index, call in enumerate(message.get("tool_calls") or []):
            function = call.get("function") or {}
            raw = function.get("arguments")
            arguments = raw if isinstance(raw, dict) else _json_arguments(raw, self.name)
            calls.append(
                ToolCall(
                    id=str(call.get("id") or f"call_{index}"),
                    name=str(function.get("name") or ""),
                    arguments=arguments,
                )
            )
        return ProviderResponse(
            text=str(message.get("content") or ""),
            tool_calls=calls,
            usage=self._usage(body),
            provider=self.name,
            model=self.model,
        )

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        headers = await self._headers()
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.post(
                    self.endpoint,
                    json=self._payload(request, stream=False),
                    headers=headers,
                )
        except httpx.TimeoutException as error:
            raise ProviderError(
                "request timed out",
                provider=self.name,
                kind="timeout",
                retryable=True,
            ) from error
        except httpx.HTTPError as error:
            raise ProviderError(
                "network error", provider=self.name, kind="network", retryable=True
            ) from error
        if response.status_code >= 400:
            http_error = await self._read_error(response)
            raise http_error
        try:
            body = response.json()
        except ValueError as error:
            raise ProviderError(
                "response was not JSON", provider=self.name, kind="invalid_json"
            ) from error
        return self._parse_completion(body)

    def _parse_chunk(
        self,
        chunk: dict[str, Any],
        calls: _ToolCallAccumulator,
        usage: Usage | None,
    ) -> tuple[list[StreamEvent], Usage | None]:
        if chunk.get("error"):
            raise ProviderError(str(chunk["error"]), provider=self.name, kind="provider_error")
        if chunk.get("usage"):
            usage = self._usage(chunk)
        return self._delta_events(chunk, calls), usage

    def _delta_events(
        self, chunk: dict[str, Any], calls: _ToolCallAccumulator
    ) -> list[StreamEvent]:
        choices = chunk.get("choices") or []
        if not choices:
            return []
        delta = choices[0].get("delta") or {}
        events: list[StreamEvent] = []
        if delta.get("content"):
            events.append(StreamEvent(type="text_delta", text=str(delta["content"])))
        for call in delta.get("tool_calls") or []:
            calls.add(call)
        return events

    def _decode_line(self, line: str) -> dict[str, Any] | bool | None:
        if not line.startswith("data:"):
            return None
        data = line[5:].strip()
        if data == "[DONE]":
            return False
        try:
            payload = json.loads(data)
        except json.JSONDecodeError as error:
            raise ProviderError(
                "stream chunk was not JSON",
                provider=self.name,
                kind="invalid_json",
            ) from error
        return payload if isinstance(payload, dict) else None

    async def _start_stream(
        self, request: ChatRequest
    ) -> tuple[httpx.AsyncClient, httpx.Response]:
        headers = await self._headers()
        client = httpx.AsyncClient(timeout=self.timeout)
        http_request = client.build_request(
            "POST",
            self.endpoint,
            json=self._payload(request, stream=True),
            headers=headers,
        )
        try:
            response = await client.send(http_request, stream=True)
        except httpx.TimeoutException as error:
            await client.aclose()
            raise ProviderError(
                "stream timed out",
                provider=self.name,
                kind="timeout",
                retryable=True,
            ) from error
        except httpx.HTTPError as error:
            await client.aclose()
            raise ProviderError(
                "stream network error",
                provider=self.name,
                kind="network",
                retryable=True,
            ) from error
        if response.status_code >= 400:
            http_error = await self._read_error(response)
            await response.aclose()
            await client.aclose()
            raise http_error
        return client, response

    async def _stream_chunks(self, request: ChatRequest) -> AsyncIterator[dict[str, Any]]:
        client, response = await self._start_stream(request)
        try:
            async for line in response.aiter_lines():
                chunk = self._decode_line(line)
                if chunk is False:
                    return
                if isinstance(chunk, dict):
                    yield chunk
        finally:
            await response.aclose()
            await client.aclose()

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        calls = _ToolCallAccumulator()
        usage: Usage | None = None
        async for chunk in self._stream_chunks(request):
            events, usage = self._parse_chunk(chunk, calls, usage)
            for event in events:
                yield event
        for call in calls.finish(self.name):
            yield StreamEvent(type="tool_call", tool_call=call)
        if usage is not None:
            yield StreamEvent(type="usage", usage=usage)
        yield StreamEvent(type="done")
