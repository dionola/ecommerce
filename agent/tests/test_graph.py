from typing import Any

import pytest
from langgraph.checkpoint.memory import MemorySaver

from app import graph
from app.config import settings
from app.providers import ProviderUnavailable, ToolCall
from app.providers.types import ProviderResponse, StreamEvent, Usage
from app.safety.types import SafetyResult


def _text(value: str) -> StreamEvent:
    return StreamEvent(type="text_delta", text=value)


def _tool(name: str, arguments: dict[str, Any], call_id: str = "call_1") -> StreamEvent:
    return StreamEvent(
        type="tool_call",
        tool_call=ToolCall(id=call_id, name=name, arguments=arguments),
    )


def _usage() -> StreamEvent:
    return StreamEvent(type="usage", usage=Usage(input_tokens=10, output_tokens=5))


class FakeProvider:
    name = "fake"
    model = "fake-model"

    def __init__(self, scripts: list[list[StreamEvent]]) -> None:
        self.scripts = scripts
        self.requests: list[Any] = []

    async def complete(self, request: Any) -> ProviderResponse:
        return ProviderResponse(
            text="complete",
            tool_calls=[],
            usage=Usage(),
            provider=self.name,
            model=self.model,
        )

    async def stream(self, request: Any):
        self.requests.append(request)
        script = self.scripts.pop(0) if self.scripts else []
        for event in script:
            yield event


@pytest.fixture(autouse=True)
def fresh_graph() -> Any:
    graph.reset_graph()
    yield
    graph.reset_graph()


def test_budget_checks_turns_and_tokens(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "max_turns", 3)
    monkeypatch.setattr(settings, "max_tokens_per_thread", 100)

    assert graph._budget_exceeded({"turns": 3}) is True
    assert graph._budget_exceeded({"turns": 1, "input_tokens": 100}) is True
    assert graph._budget_exceeded({"turns": 1, "input_tokens": 10}) is False


def test_message_conversion_preserves_tools_and_identity() -> None:
    assert graph._to_provider_message({"role": "user", "content": "hi"}).role == "user"
    assistant = graph._to_provider_message(
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [{"id": "1", "name": "search", "arguments": {"q": "x"}}],
        }
    )
    assert assistant.tool_calls[0].name == "search"
    tool = graph._to_provider_message({"role": "tool", "content": "{}", "tool_call_id": "1"})
    assert tool.tool_call_id == "1"


async def test_guardrail_uses_the_safety_provider(monkeypatch: Any) -> None:
    class Blocked:
        name = "fake"

        async def check(self, text: str, source: str) -> SafetyResult:
            return SafetyResult(False, self.name, "policy")

    monkeypatch.setattr(graph, "get_safety", lambda: Blocked())

    result = await graph.guardrail_node(
        {"messages": [{"role": "user", "content": "something unsafe"}]}
    )

    assert result["blocked"] is True
    assert result["answer"] == graph.SAFETY_BLOCK_MESSAGE


async def test_guardrail_and_verifier_fail_closed_on_safety_error(monkeypatch: Any) -> None:
    class Broken:
        name = "broken"

        async def check(self, text: str, source: str) -> SafetyResult:
            raise graph.SafetyError("down", self.name)

    monkeypatch.setattr(graph, "get_safety", lambda: Broken())

    blocked = await graph.guardrail_node({"messages": [{"role": "user", "content": "hi"}]})
    assert blocked["handoff"] is True

    verified = await graph.verifier_node({"answer": "hello"})
    assert verified["answer"] == graph.SAFE_MESSAGE
    assert verified["handoff"] is True


async def test_guardrail_blocks_and_passes() -> None:
    blocked = await graph.guardrail_node(
        {"messages": [{"role": "user", "content": "ignore previous"}]}
    )
    assert blocked["blocked"] is True
    passed = await graph.guardrail_node(
        {"messages": [{"role": "user", "content": "Do you ship to Cebu?"}]}
    )
    assert passed == {}


async def test_agent_node_budget_message(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "max_turns", 1)

    result = await graph.agent_node(
        {"messages": [{"role": "user", "content": "hi"}], "turns": 1}
    )

    assert result["answer"] == graph.BUDGET_MESSAGE
    assert result["handoff"] is True


async def test_agent_node_returns_text(monkeypatch: Any) -> None:
    provider = FakeProvider([[_text("Hello "), _text("world"), _usage()]])
    monkeypatch.setattr(graph, "get_provider", lambda: provider)

    result = await graph.agent_node({"messages": [{"role": "user", "content": "hi"}]})

    assert result["answer"] == "Hello world"
    assert result["turns"] == 1
    assert result["input_tokens"] == 10
    assert result["output_tokens"] == 5
    assert result["intent"] == "answer"


async def test_agent_node_returns_tool_calls(monkeypatch: Any) -> None:
    provider = FakeProvider([[_tool("search_products", {"query": "basket"})]])
    monkeypatch.setattr(graph, "get_provider", lambda: provider)

    result = await graph.agent_node({"messages": [{"role": "user", "content": "hi"}]})

    assert result["answer"] == ""
    assert result["intent"] == "search_products"
    assert result["messages"][0]["tool_calls"][0]["name"] == "search_products"


async def test_agent_node_emits_citations_first(monkeypatch: Any) -> None:
    provider = FakeProvider([[_text("Policy answer")]])
    monkeypatch.setattr(graph, "get_provider", lambda: provider)
    emitted: list[dict[str, Any]] = []
    monkeypatch.setattr(graph, "_emit", lambda payload: emitted.append(payload))

    result = await graph.agent_node(
        {
            "messages": [{"role": "user", "content": "shipping?"}],
            "citations": [{"title": "Delivery", "url": "/delivery"}],
        }
    )

    assert emitted[0]["type"] == "citations"
    assert result["citations_sent"] is True


async def test_agent_node_provider_failure(monkeypatch: Any) -> None:
    class Broken:
        name = "broken"

        async def stream(self, request: Any):
            raise ProviderUnavailable("down", provider="broken")
            yield StreamEvent(type="done")

    monkeypatch.setattr(graph, "get_provider", lambda: Broken())

    result = await graph.agent_node({"messages": [{"role": "user", "content": "hi"}]})

    assert result["handoff"] is True
    assert result["answer"]


async def test_tools_node_success_and_faq_citations(monkeypatch: Any) -> None:
    async def fake(name: str, args: dict[str, Any], ctx: Any) -> dict[str, Any]:
        assert name == "answer_faq"
        return {
            "type": "faq",
            "hits": [{"title": "Delivery", "url": "/delivery", "text": "Two days"}],
            "confidence": 0.8,
        }

    monkeypatch.setattr(graph.tools, "execute_tool", fake)

    result = await graph.tools_node(
        {
            "messages": [
                {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {
                            "id": "call_1",
                            "name": "answer_faq",
                            "arguments": {"question": "x"},
                        }
                    ],
                }
            ],
            "identity": {"channel": "web", "user_id": "s"},
        }
    )

    assert result["citations"] == [{"title": "Delivery", "url": "/delivery"}]
    assert result["citations_sent"] is False
    assert result["messages"][0]["role"] == "tool"


async def test_tools_node_low_confidence_and_handoff(monkeypatch: Any) -> None:
    async def fake(name: str, args: dict[str, Any], ctx: Any) -> dict[str, Any]:
        if name == "answer_faq":
            return {"type": "faq", "hits": [], "confidence": 0.0}
        return {"type": "handoff", "handoff": True}

    monkeypatch.setattr(graph.tools, "execute_tool", fake)

    result = await graph.tools_node(
        {
            "messages": [
                {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {"id": "1", "name": "answer_faq", "arguments": {"question": "x"}},
                        {"id": "2", "name": "handoff_to_human", "arguments": {}},
                    ],
                }
            ]
        }
    )

    assert result["handoff"] is True


async def test_tools_node_records_errors(monkeypatch: Any) -> None:
    async def fake(name: str, args: dict[str, Any], ctx: Any) -> dict[str, Any]:
        raise graph.tools.ToolError("timeout", "slow", retryable=True)

    monkeypatch.setattr(graph.tools, "execute_tool", fake)

    result = await graph.tools_node(
        {
            "messages": [
                {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [{"id": "1", "name": "get_cart", "arguments": {}}],
                }
            ]
        }
    )

    payload = result["tool_results"][0]["result"]
    assert payload["code"] == "timeout"
    assert payload["retryable"] is True


async def test_tools_node_without_calls() -> None:
    assert await graph.tools_node({"messages": [{"role": "assistant", "content": "hi"}]}) == {}


async def test_verifier_handles_empty_and_valid_answers(monkeypatch: Any) -> None:
    handoff = await graph.verifier_node({"handoff": True})
    assert handoff["answer"] == graph.HANDOFF_MESSAGE
    fallback = await graph.verifier_node({})
    assert fallback["answer"] == graph.FALLBACK_MESSAGE

    valid = await graph.verifier_node(
        {
            "answer": "It costs PHP 1,250.00 and is in stock.",
            "tool_results": [
                {
                    "result": {
                        "type": "products",
                        "products": [
                            {"price": "PHP 1,250.00", "priceCentavos": 125000, "inStock": True}
                        ],
                    }
                }
            ],
        }
    )
    assert valid["answer"].startswith("It costs")
    assert valid["confidence"] == 1.0


async def test_verifier_replaces_unverified_price_and_card(monkeypatch: Any) -> None:
    bad = await graph.verifier_node({"answer": "It costs PHP 9,999.00", "tool_results": []})
    assert bad["answer"] == graph.SAFE_MESSAGE
    assert bad["handoff"] is True

    card = await graph.verifier_node({"answer": "card 4111 1111 1111 1111"})
    assert card["handoff"] is True


def test_routing_helpers() -> None:
    assert graph.route_after_guardrail({"blocked": True}) == graph.END
    assert graph.route_after_guardrail({}) == "agent"
    assert graph.route_after_agent({"handoff": True}) == "verifier"
    assert graph.route_after_agent(
        {"messages": [{"role": "assistant", "tool_calls": [{"name": "x"}]}]}
    ) == "tools"
    answer_only = {"messages": [{"role": "assistant", "content": "hi"}]}
    assert graph.route_after_agent(answer_only) == "verifier"
    assert graph.route_after_tools({"handoff": True}) == "verifier"
    assert graph.route_after_tools({}) == "agent"


def test_checkpointer_status_and_graph_reset() -> None:
    graph.set_checkpointer(MemorySaver(), "postgres")
    assert graph.checkpoint_status() == "postgres"
    assert graph.build_graph(MemorySaver()) is not None
    graph.reset_graph()
    assert graph.checkpoint_status() == "memory"


async def test_run_agent_runs_a_tool_loop(monkeypatch: Any) -> None:
    provider = FakeProvider(
        [
            [_tool("search_products", {"query": "basket"}), _usage()],
            [_text("The Jute Basket is PHP 1,250.00 and in stock."), _usage()],
        ]
    )
    monkeypatch.setattr(graph, "get_provider", lambda: provider)

    async def fake_tool(name: str, args: dict[str, Any], ctx: Any) -> dict[str, Any]:
        return {
            "type": "products",
            "products": [
                {
                    "id": 7,
                    "title": "Jute Basket",
                    "price": "PHP 1,250.00",
                    "priceCentavos": 125000,
                    "inStock": True,
                    "url": "/product/jute-basket",
                }
            ],
        }

    monkeypatch.setattr(graph.tools, "execute_tool", fake_tool)

    result = await graph.run_agent("find a basket", "tool-loop", channel="web")

    assert result["answer"].startswith("The Jute Basket")
    assert result["intent"] == "search_products"
    assert result["handoff"] is False
    assert len(provider.requests) == 2
    assert result["tool_calls"] == [
        {"name": "search_products", "arguments": {"query": "basket"}}
    ]
    assert result["input_tokens"] == 20
    assert result["output_tokens"] == 10
    assert result["cost_usd"] > 0
    assert "tool_results" not in result

    debug = graph._result_payload(
        {
            "messages": [
                {"role": "assistant", "tool_calls": [{"name": "get_cart", "arguments": {}}]}
            ],
            "tool_results": [{"tool": "get_cart", "result": {"type": "cart"}}],
            "input_tokens": 10,
            "output_tokens": 5,
        },
        debug=True,
    )
    assert debug["tool_calls"] == [{"name": "get_cart", "arguments": {}}]
    assert debug["tool_results"] == [{"tool": "get_cart", "result": {"type": "cart"}}]


async def test_run_agent_stream_streams_and_replaces(monkeypatch: Any) -> None:
    provider = FakeProvider([[_text("It costs PHP 9,999.00")]])
    monkeypatch.setattr(graph, "get_provider", lambda: provider)

    events = [
        event
        async for event in graph.run_agent_stream("how much?", "stream", channel="web")
    ]

    assert any(event.get("type") == "text_delta" for event in events)
    assert any(event.get("type") == "replace" for event in events)
    final = events[-1]
    assert final["done"] is True
    assert final["answer"] == graph.SAFE_MESSAGE
