import json
from typing import Any

import httpx
import pytest
import respx

from app.providers.errors import ProviderConfigError, ProviderError
from app.providers.openai_compatible import (
    OpenAICompatibleProvider,
    _json_arguments,
    _ToolCallAccumulator,
)
from app.providers.types import ChatRequest, Message, ToolCall, ToolSpec


def _provider(**overrides: Any) -> OpenAICompatibleProvider:
    defaults: dict[str, Any] = {
        "name": "test",
        "base_url": "https://example.test/v1/",
        "model": "test-model",
        "api_key": "test-key",
        "max_tokens_field": "max_completion_tokens",
        "include_temperature": True,
        "include_stream_usage": True,
    }
    defaults.update(overrides)
    return OpenAICompatibleProvider(**defaults)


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


def _sse(*chunks: dict[str, Any]) -> bytes:
    lines = [f"data: {json.dumps(chunk)}\n\n" for chunk in chunks]
    lines.append("data: [DONE]\n\n")
    return "".join(lines).encode()


def test_json_arguments_validates_shape() -> None:
    assert _json_arguments('{"a": 1}', "test") == {"a": 1}
    assert _json_arguments("", "test") == {}
    with pytest.raises(ProviderError):
        _json_arguments("not json", "test")
    with pytest.raises(ProviderError):
        _json_arguments("[1, 2]", "test")


def test_tool_call_accumulator_joins_fragments() -> None:
    calls = _ToolCallAccumulator()
    calls.add({"index": 0, "id": "call_1", "function": {"name": "search", "arguments": '{"q":'}})
    calls.add({"index": 0, "function": {"arguments": '"bags"}'}})
    calls.add({"index": 1, "function": {"name": ""}})

    result = calls.finish("test")

    assert result == [ToolCall(id="call_1", name="search", arguments={"q": "bags"})]


def test_message_and_payload_shapes() -> None:
    provider = _provider()
    request = _request()

    payload = provider._payload(request, stream=True)

    assert payload["model"] == "test-model"
    assert payload["stream"] is True
    assert payload["max_completion_tokens"] == 800
    assert payload["temperature"] == 0.2
    assert payload["stream_options"] == {"include_usage": True}
    assert payload["messages"][0] == {"role": "system", "content": "be helpful"}
    assert payload["messages"][2]["tool_calls"][0]["function"]["arguments"] == '{"q": "bags"}'
    assert payload["messages"][3] == {
        "role": "tool",
        "tool_call_id": "call_1",
        "content": '{"count": 2}',
    }
    assert payload["tools"][0]["function"]["name"] == "search"


def test_payload_can_omit_temperature_and_stream_usage() -> None:
    provider = _provider(include_temperature=False, include_stream_usage=False)

    request = ChatRequest(messages=[Message(role="user", content="hi")])
    payload = provider._payload(request, stream=True)

    assert "temperature" not in payload
    assert "stream_options" not in payload


def test_parse_completion_text_tool_calls_and_usage() -> None:
    provider = _provider()
    body = {
        "choices": [
            {
                "message": {
                    "content": "hello",
                    "tool_calls": [
                        {
                            "id": "call_1",
                            "function": {"name": "search", "arguments": '{"q": "bags"}'},
                        }
                    ],
                }
            }
        ],
        "usage": {"prompt_tokens": 7, "completion_tokens": 3},
    }

    result = provider._parse_completion(body)

    assert result.text == "hello"
    assert result.tool_calls == [ToolCall(id="call_1", name="search", arguments={"q": "bags"})]
    assert result.usage.input_tokens == 7
    assert result.usage.output_tokens == 3


def test_parse_completion_errors() -> None:
    provider = _provider()
    with pytest.raises(ProviderError):
        provider._parse_completion({"error": "bad"})
    with pytest.raises(ProviderError):
        provider._parse_completion({"choices": []})


@respx.mock
async def test_complete_posts_json_and_parses_text() -> None:
    route = respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "hello"}}],
                "usage": {"prompt_tokens": 2, "completion_tokens": 1},
            },
        )
    )

    result = await _provider().complete(ChatRequest(messages=[Message(role="user", content="hi")]))

    assert result.text == "hello"
    request = route.calls[0].request
    assert request.headers["authorization"] == "Bearer test-key"
    assert json.loads(request.content)["model"] == "test-model"


@respx.mock
async def test_complete_maps_http_errors() -> None:
    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(401, json={"error": "unauthorized"})
    )
    with pytest.raises(ProviderError) as unauthorized:
        await _provider().complete(ChatRequest(messages=[Message(role="user", content="hi")]))
    assert unauthorized.value.retryable is False
    assert unauthorized.value.status_code == 401

    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(500, json={"error": "boom"})
    )
    with pytest.raises(ProviderError) as server:
        await _provider().complete(ChatRequest(messages=[Message(role="user", content="hi")]))
    assert server.value.retryable is True


@respx.mock
async def test_complete_maps_timeout_and_invalid_json() -> None:
    respx.post("https://example.test/v1/chat/completions").mock(
        side_effect=httpx.TimeoutException("timeout")
    )
    with pytest.raises(ProviderError) as timeout:
        await _provider().complete(ChatRequest(messages=[Message(role="user", content="hi")]))
    assert timeout.value.retryable is True
    assert timeout.value.kind == "timeout"

    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, content=b"not json")
    )
    with pytest.raises(ProviderError):
        await _provider().complete(ChatRequest(messages=[Message(role="user", content="hi")]))


async def test_headers_require_a_token() -> None:
    async def empty() -> str:
        return ""

    provider = _provider(token_provider=empty, api_key="")

    with pytest.raises(ProviderConfigError):
        await provider._headers()


def test_decode_line_handles_data_done_and_invalid_json() -> None:
    provider = _provider()

    assert provider._decode_line("event: ping") is None
    assert provider._decode_line("data: [DONE]") is False
    assert provider._decode_line('data: {"a": 1}') == {"a": 1}
    assert provider._decode_line("data: [1, 2]") is None
    with pytest.raises(ProviderError):
        provider._decode_line("data: not json")


@respx.mock
async def test_stream_emits_text_tool_call_usage_and_done() -> None:
    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            content=_sse(
                {"choices": [{"delta": {"content": "Hel"}}]},
                {"choices": [{"delta": {"content": "lo"}}]},
                {
                    "choices": [
                        {
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "call_1",
                                        "function": {"name": "search", "arguments": '{"q":'},
                                    }
                                ]
                            }
                        }
                    ]
                },
                {
                    "choices": [
                        {
                            "delta": {
                                "tool_calls": [
                                    {"index": 0, "function": {"arguments": '"bags"}'}}
                                ]
                            }
                        }
                    ]
                },
                {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
                {"usage": {"prompt_tokens": 5, "completion_tokens": 3}},
            ),
        )
    )

    events = [
        event
        async for event in _provider().stream(
            ChatRequest(messages=[Message(role="user", content="hi")])
        )
    ]

    assert "".join(event.text for event in events if event.type == "text_delta") == "Hello"
    tool_calls = [event.tool_call for event in events if event.type == "tool_call"]
    assert tool_calls == [ToolCall(id="call_1", name="search", arguments={"q": "bags"})]
    assert events[-2].type == "usage"
    assert events[-1].type == "done"


@respx.mock
async def test_stream_maps_http_error_and_invalid_json() -> None:
    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(500, json={"error": "boom"})
    )
    with pytest.raises(ProviderError) as error:
        _ = [
            event
            async for event in _provider().stream(
                ChatRequest(messages=[Message(role="user", content="hi")])
            )
        ]
    assert error.value.retryable is True

    respx.post("https://example.test/v1/chat/completions").mock(
        return_value=httpx.Response(200, content=b"data: not json\n\n")
    )
    with pytest.raises(ProviderError):
        _ = [
            event
            async for event in _provider().stream(
                ChatRequest(messages=[Message(role="user", content="hi")])
            )
        ]


@respx.mock
async def test_stream_maps_timeout_and_network_errors() -> None:
    respx.post("https://example.test/v1/chat/completions").mock(
        side_effect=httpx.TimeoutException("timeout")
    )
    with pytest.raises(ProviderError) as timeout:
        _ = [
            event
            async for event in _provider().stream(
                ChatRequest(messages=[Message(role="user", content="hi")])
            )
        ]
    assert timeout.value.kind == "timeout"

    respx.post("https://example.test/v1/chat/completions").mock(
        side_effect=httpx.ConnectError("network")
    )
    with pytest.raises(ProviderError) as network:
        _ = [
            event
            async for event in _provider().stream(
                ChatRequest(messages=[Message(role="user", content="hi")])
            )
        ]
    assert network.value.kind == "network"
