from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any, cast

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.providers.errors import ProviderConfigError, ProviderError
from app.providers.types import (
    ChatRequest,
    Message,
    ProviderResponse,
    StreamEvent,
    ToolCall,
    Usage,
)

_RETRYABLE_CODES = {
    "ThrottlingException",
    "ServiceUnavailableException",
    "ModelTimeoutException",
    "InternalServerException",
    "ModelStreamErrorException",
    "ModelNotReadyException",
}
_HANDLED_EVENTS = (
    "contentBlockStart",
    "contentBlockDelta",
    "contentBlockStop",
    "metadata",
)


class BedrockProvider:
    """Amazon Bedrock Converse / ConverseStream adapter."""

    name = "bedrock"

    def __init__(
        self,
        *,
        model: str,
        region: str,
        timeout: float = 20.0,
        client: Any | None = None,
    ) -> None:
        if not model:
            raise ProviderConfigError(
                "BEDROCK_MODEL_ID is required for the bedrock provider",
                provider=self.name,
                kind="missing_model",
            )
        self.model = model
        self._client = client or boto3.client(
            "bedrock-runtime",
            region_name=region,
            config=Config(
                connect_timeout=timeout,
                read_timeout=timeout,
                retries={"max_attempts": 1, "mode": "standard"},
            ),
        )

    def _message_payload(self, message: Message) -> dict[str, Any] | None:
        if message.role == "tool":
            return {
                "role": "user",
                "content": [
                    {
                        "toolResult": {
                            "toolUseId": message.tool_call_id or "",
                            "content": [{"text": message.content}],
                        }
                    }
                ],
            }
        content: list[dict[str, Any]] = []
        if message.content:
            content.append({"text": message.content})
        for call in message.tool_calls:
            content.append(
                {
                    "toolUse": {
                        "toolUseId": call.id,
                        "name": call.name,
                        "input": call.arguments,
                    }
                }
            )
        if not content:
            return None
        return {"role": "assistant" if message.role == "assistant" else "user", "content": content}

    def _payload(self, request: ChatRequest) -> dict[str, Any]:
        messages: list[dict[str, Any]] = []
        for message in request.messages:
            item = self._message_payload(message)
            if item is not None:
                messages.append(item)
        payload: dict[str, Any] = {
            "modelId": self.model,
            "messages": messages,
            "inferenceConfig": {
                "maxTokens": request.max_tokens,
                "temperature": request.temperature,
            },
        }
        if request.system:
            payload["system"] = [{"text": request.system}]
        if request.tools:
            payload["toolConfig"] = {
                "tools": [
                    {
                        "toolSpec": {
                            "name": tool.name,
                            "description": tool.description,
                            "inputSchema": {"json": tool.input_schema},
                        }
                    }
                    for tool in request.tools
                ]
            }
        return payload

    def _map_error(self, error: BaseException) -> ProviderError:
        if isinstance(error, ClientError):
            details = error.response.get("Error", {})
            code = str(details.get("Code", "ClientError"))
            status = error.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            return ProviderError(
                f"{code}: {details.get('Message', '')}",
                provider=self.name,
                kind=code,
                retryable=code in _RETRYABLE_CODES,
                status_code=int(status) if status else None,
            )
        return ProviderError(
            str(error),
            provider=self.name,
            kind="network",
            retryable=True,
        )

    def _parse_response(self, response: dict[str, Any]) -> ProviderResponse:
        message = response.get("output", {}).get("message", {})
        text = ""
        calls: list[ToolCall] = []
        for block in message.get("content", []):
            if "text" in block:
                text += str(block["text"])
            elif "toolUse" in block:
                use = block["toolUse"]
                calls.append(
                    ToolCall(
                        id=str(use.get("toolUseId") or ""),
                        name=str(use.get("name") or ""),
                        arguments=dict(use.get("input") or {}),
                    )
                )
        usage = response.get("usage") or {}
        return ProviderResponse(
            text=text,
            tool_calls=calls,
            usage=Usage(
                input_tokens=int(usage.get("inputTokens") or 0),
                output_tokens=int(usage.get("outputTokens") or 0),
            ),
            provider=self.name,
            model=self.model,
        )

    async def complete(self, request: ChatRequest) -> ProviderResponse:
        try:
            response = await asyncio.to_thread(
                self._client.converse,
                **self._payload(request),
            )
        except (ClientError, BotoCoreError) as error:
            raise self._map_error(error) from error
        return self._parse_response(response)

    def _raise_stream_error(self, event: dict[str, Any]) -> None:
        codes = {
            "throttlingException": "ThrottlingException",
            "serviceUnavailableException": "ServiceUnavailableException",
            "modelStreamErrorException": "ModelStreamErrorException",
            "internalServerException": "InternalServerException",
            "validationException": "ValidationException",
        }
        for key, code in codes.items():
            if key in event:
                raise self._map_error(ClientError({"Error": {"Code": code}}, "converse-stream"))

    def _handle_start(
        self, payload: dict[str, Any], calls: dict[int, dict[str, str]]
    ) -> list[StreamEvent]:
        start = payload.get("start") or {}
        tool = start.get("toolUse") or {}
        if tool:
            calls[int(payload.get("contentBlockIndex", 0))] = {
                "id": str(tool.get("toolUseId") or ""),
                "name": str(tool.get("name") or ""),
                "input": "",
            }
        return []

    def _handle_delta(
        self, payload: dict[str, Any], calls: dict[int, dict[str, str]]
    ) -> list[StreamEvent]:
        delta = payload.get("delta") or {}
        if delta.get("text"):
            return [StreamEvent(type="text_delta", text=str(delta["text"]))]
        tool = delta.get("toolUse") or {}
        index = int(payload.get("contentBlockIndex", 0))
        if tool.get("input") and index in calls:
            calls[index]["input"] += str(tool["input"])
        return []

    def _handle_stop(
        self, payload: dict[str, Any], calls: dict[int, dict[str, str]]
    ) -> list[StreamEvent]:
        entry = calls.pop(int(payload.get("contentBlockIndex", 0)), None)
        if not entry or not entry["name"]:
            return []
        try:
            arguments = json.loads(entry["input"]) if entry["input"] else {}
        except json.JSONDecodeError as error:
            raise ProviderError(
                "tool arguments were not valid JSON",
                provider=self.name,
                kind="invalid_tool_arguments",
            ) from error
        return [
            StreamEvent(
                type="tool_call",
                tool_call=ToolCall(
                    id=entry["id"] or "call_0",
                    name=entry["name"],
                    arguments=dict(arguments),
                ),
            )
        ]

    def _handle_metadata(self, payload: dict[str, Any]) -> list[StreamEvent]:
        usage = payload.get("usage") or {}
        return [
            StreamEvent(
                type="usage",
                usage=Usage(
                    input_tokens=int(usage.get("inputTokens") or 0),
                    output_tokens=int(usage.get("outputTokens") or 0),
                ),
            )
        ]

    def _parse_event(
        self, event: dict[str, Any], calls: dict[int, dict[str, str]]
    ) -> list[StreamEvent]:
        self._raise_stream_error(event)
        key = next((name for name in _HANDLED_EVENTS if name in event), "")
        if not key:
            return []
        handler = getattr(self, f"_handle_{key.removeprefix('contentBlock').lower()}")
        if key == "metadata":
            return cast(list[StreamEvent], handler(event[key]))
        return cast(list[StreamEvent], handler(event[key], calls))

    def _pump(
        self,
        response: dict[str, Any],
        queue: asyncio.Queue[dict[str, Any] | BaseException | None],
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        try:
            for event in response["stream"]:
                loop.call_soon_threadsafe(queue.put_nowait, event)
        except BaseException as error:  # noqa: BLE001 - forwarded to the async side
            loop.call_soon_threadsafe(queue.put_nowait, error)
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    async def _queue_events(
        self, response: dict[str, Any]
    ) -> AsyncIterator[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any] | BaseException | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()
        task = asyncio.create_task(asyncio.to_thread(self._pump, response, queue, loop))
        try:
            while True:
                item = await queue.get()
                if item is None:
                    return
                if isinstance(item, BaseException):
                    raise self._map_error(item)
                yield item
        finally:
            task.cancel()

    async def _stream_response(
        self, response: dict[str, Any]
    ) -> AsyncIterator[StreamEvent]:
        calls: dict[int, dict[str, str]] = {}
        async for item in self._queue_events(response):
            for event in self._parse_event(item, calls):
                yield event
        yield StreamEvent(type="done")

    async def stream(self, request: ChatRequest) -> AsyncIterator[StreamEvent]:
        try:
            response = await asyncio.to_thread(
                self._client.converse_stream,
                **self._payload(request),
            )
        except (ClientError, BotoCoreError) as error:
            raise self._map_error(error) from error
        async for event in self._stream_response(response):
            yield event
