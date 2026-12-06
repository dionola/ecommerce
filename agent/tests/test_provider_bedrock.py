from typing import Any

import pytest
from botocore.exceptions import BotoCoreError, ClientError

from app.providers.bedrock import BedrockProvider
from app.providers.errors import ProviderConfigError, ProviderError
from app.providers.types import ChatRequest, Message, ToolCall, ToolSpec


class FakeClient:
    def __init__(
        self,
        *,
        response: dict[str, Any] | None = None,
        events: list[dict[str, Any]] | None = None,
        error: BaseException | None = None,
        stream_error: BaseException | None = None,
        raise_during_stream: BaseException | None = None,
    ) -> None:
        self.response = response or {}
        self.events = events or []
        self.error = error
        self.stream_error = stream_error
        self.raise_during_stream = raise_during_stream
        self.calls: list[dict[str, Any]] = []

    def converse(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.response

    def converse_stream(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.stream_error:
            raise self.stream_error
        if self.raise_during_stream:
            def broken() -> Any:
                yield self.events[0] if self.events else {"messageStart": {"role": "assistant"}}
                raise self.raise_during_stream

            return {"stream": broken()}
        return {"stream": iter(self.events)}


def _tool_start() -> dict[str, Any]:
    return {
        "contentBlockStart": {
            "contentBlockIndex": 0,
            "start": {"toolUse": {"toolUseId": "call_1", "name": "search"}},
        }
    }


def _tool_delta(value: str) -> dict[str, Any]:
    return {
        "contentBlockDelta": {
            "contentBlockIndex": 0,
            "delta": {"toolUse": {"input": value}},
        }
    }


def _tool_stop() -> dict[str, Any]:
    return {"contentBlockStop": {"contentBlockIndex": 0}}


def _provider(client: FakeClient, model: str = "test-model") -> BedrockProvider:
    return BedrockProvider(model=model, region="ap-southeast-1", client=client)


def _request() -> ChatRequest:
    return ChatRequest(
        system="be helpful",
        messages=[
            Message(role="user", content="find bags"),
            Message(
                role="assistant",
                content="",
                tool_calls=[ToolCall(id="call_1", name="search", arguments={"q": "bags"})],
            ),
            Message(role="tool", content='{"count": 2}', tool_call_id="call_1"),
        ],
        tools=[ToolSpec(name="search", description="search", input_schema={"type": "object"})],
    )


def _client_error(code: str, status: int = 400) -> ClientError:
    return ClientError(
        {
            "Error": {"Code": code, "Message": "details"},
            "ResponseMetadata": {"HTTPStatusCode": status},
        },
        "Converse",
    )


def test_model_is_required() -> None:
    with pytest.raises(ProviderConfigError):
        BedrockProvider(model="", region="ap-southeast-1", client=FakeClient())


def test_payload_shapes_messages_system_and_tools() -> None:
    provider = _provider(FakeClient())

    payload = provider._payload(_request())

    assert payload["modelId"] == "test-model"
    assert payload["system"] == [{"text": "be helpful"}]
    assert payload["messages"][0] == {"role": "user", "content": [{"text": "find bags"}]}
    assert payload["messages"][1]["content"][0]["toolUse"]["name"] == "search"
    assert payload["messages"][2]["content"][0]["toolResult"]["toolUseId"] == "call_1"
    assert payload["toolConfig"]["tools"][0]["toolSpec"]["name"] == "search"
    assert payload["inferenceConfig"]["maxTokens"] == 800


def test_payload_skips_empty_messages() -> None:
    provider = _provider(FakeClient())

    payload = provider._payload(ChatRequest(messages=[Message(role="assistant", content="")]))

    assert payload["messages"] == []


async def test_complete_parses_text_tool_calls_and_usage() -> None:
    client = FakeClient(
        response={
            "output": {
                "message": {
                    "content": [
                        {"text": "Hello "},
                        {
                            "toolUse": {
                                "toolUseId": "call_1",
                                "name": "search",
                                "input": {"q": "bags"},
                            }
                        },
                    ]
                }
            },
            "usage": {"inputTokens": 5, "outputTokens": 2},
        }
    )

    result = await _provider(client).complete(ChatRequest(messages=[]))

    assert result.text == "Hello "
    assert result.tool_calls == [ToolCall(id="call_1", name="search", arguments={"q": "bags"})]
    assert result.usage.input_tokens == 5
    assert result.usage.output_tokens == 2
    assert client.calls[0]["modelId"] == "test-model"


async def test_complete_maps_client_errors() -> None:
    with pytest.raises(ProviderError) as throttled:
        await _provider(FakeClient(error=_client_error("ThrottlingException", 429))).complete(
            ChatRequest(messages=[])
        )
    assert throttled.value.retryable is True
    assert throttled.value.status_code == 429

    with pytest.raises(ProviderError) as validation:
        await _provider(FakeClient(error=_client_error("ValidationException", 400))).complete(
            ChatRequest(messages=[])
        )
    assert validation.value.retryable is False


async def test_complete_maps_botocore_errors_as_retryable() -> None:
    with pytest.raises(ProviderError) as caught:
        await _provider(FakeClient(error=BotoCoreError())).complete(ChatRequest(messages=[]))

    assert caught.value.retryable is True
    assert caught.value.kind == "network"


async def test_stream_emits_text_tool_call_usage_and_done() -> None:
    events = [
        {"messageStart": {"role": "assistant"}},
        _tool_start(),
        _tool_delta('{"q":"bags"}'),
        _tool_stop(),
        {"contentBlockDelta": {"contentBlockIndex": 1, "delta": {"text": "Hi "}}},
        {"contentBlockStop": {"contentBlockIndex": 1}},
        {"metadata": {"usage": {"inputTokens": 5, "outputTokens": 2}}},
        {"messageStop": {"stopReason": "tool_use"}},
    ]

    stream_events = [
        event
        async for event in _provider(FakeClient(events=events)).stream(ChatRequest(messages=[]))
    ]

    assert [event.text for event in stream_events if event.type == "text_delta"] == ["Hi "]
    assert [event.tool_call for event in stream_events if event.type == "tool_call"] == [
        ToolCall(id="call_1", name="search", arguments={"q": "bags"})
    ]
    assert stream_events[-2].type == "usage"
    assert stream_events[-1].type == "done"


async def test_stream_maps_initial_client_error() -> None:
    with pytest.raises(ProviderError) as caught:
        _ = [
            event
            async for event in _provider(
                FakeClient(stream_error=_client_error("ServiceUnavailableException", 503))
            ).stream(ChatRequest(messages=[]))
        ]

    assert caught.value.retryable is True


async def test_stream_maps_error_events() -> None:
    with pytest.raises(ProviderError) as caught:
        _ = [
            event
            async for event in _provider(
                FakeClient(events=[{"throttlingException": {}}])
            ).stream(ChatRequest(messages=[]))
        ]

    assert caught.value.kind == "ThrottlingException"
    assert caught.value.retryable is True


async def test_stream_maps_worker_exceptions() -> None:
    with pytest.raises(ProviderError) as caught:
        _ = [
            event
            async for event in _provider(
                FakeClient(raise_during_stream=RuntimeError("worker failed"))
            ).stream(ChatRequest(messages=[]))
        ]

    assert caught.value.retryable is True
    assert caught.value.kind == "network"


async def test_stream_rejects_invalid_tool_json() -> None:
    events = [_tool_start(), _tool_delta("not json"), _tool_stop()]

    with pytest.raises(ProviderError) as caught:
        _ = [
            event
            async for event in _provider(FakeClient(events=events)).stream(ChatRequest(messages=[]))
        ]

    assert caught.value.kind == "invalid_tool_arguments"


def test_parse_event_ignores_unknown_events_and_empty_tools() -> None:
    provider = _provider(FakeClient())

    assert provider._parse_event({"messageStart": {"role": "assistant"}}, {}) == []
    assert provider._parse_event({"contentBlockStop": {"contentBlockIndex": 99}}, {}) == []
