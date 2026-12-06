from __future__ import annotations

import json
import logging
import operator
from collections.abc import AsyncIterator
from typing import Annotated, Any, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph

from app import tools
from app.abuse import record_usage
from app.config import settings
from app.guardrail import check_input, check_output
from app.llm import FALLBACK_MESSAGE
from app.observability import traced_node
from app.providers import (
    ChatRequest,
    Message,
    ProviderError,
    ProviderUnavailable,
    ToolCall,
    get_provider,
)
from app.safety import SafetyError, get_safety
from app.verifier import verify_answer

logger = logging.getLogger(__name__)

HANDOFF_MESSAGE = (
    "I’m connecting you to a human from the dionola team. "
    "Leave your order number or question here and someone will pick it up."
)
BUDGET_MESSAGE = (
    "We’ve reached the limit for this conversation. I can connect you to a human "
    "so they can continue from here."
)
SAFETY_BLOCK_MESSAGE = (
    "I can’t help with that request. If you need help with an order or product, "
    "I can connect you to a human."
)
SAFE_MESSAGE = (
    "I couldn’t verify that answer against the store data, so I’ve stopped rather than "
    "risk giving you a wrong price or stock figure. I can connect you to a human."
)

SYSTEM_PROMPT = """You are dionola's shopping assistant for a Philippine home-goods store.
Use the tools for every factual claim about products, prices, stock, delivery, orders and policies.
Never invent a price, stock count, delivery fee or order status. If a tool fails, say so briefly and
offer a human handoff. Only look up the signed-in shopper's own orders; if they are not signed in,
ask them to sign in. Answer in the shopper's language (English, Tagalog or Taglish). Keep answers
short and include the tool's citation when you answer a policy question. Do not ask for card
numbers, CVVs, OTPs or passwords. When the shopper asks for a human, use handoff_to_human."""


class AgentState(TypedDict, total=False):
    messages: Annotated[list[dict[str, Any]], operator.add]
    citations: list[dict[str, str]]
    citations_sent: bool
    tool_results: Annotated[list[dict[str, Any]], operator.add]
    turns: int
    input_tokens: int
    output_tokens: int
    handoff: bool
    blocked: bool
    answer: str
    confidence: float
    intent: str
    identity: dict[str, Any]


def _emit(payload: dict[str, Any]) -> None:
    try:
        writer = get_stream_writer()
        writer(payload)
    except Exception:  # noqa: BLE001 - no writer outside a streaming run
        return


def _context(state: AgentState) -> tools.ToolContext:
    identity = state.get("identity") or {}
    customer = identity.get("customer_id")
    return tools.ToolContext(
        channel=str(identity.get("channel") or "web"),
        user_id=str(identity.get("user_id") or "anonymous"),
        customer_id=int(customer) if customer is not None else None,
    )


def _to_provider_message(message: dict[str, Any]) -> Message:
    role = str(message.get("role") or "user")
    if role == "assistant":
        calls = [
            ToolCall(
                id=str(call.get("id") or ""),
                name=str(call.get("name") or ""),
                arguments=dict(call.get("arguments") or {}),
            )
            for call in message.get("tool_calls") or []
        ]
        return Message(
            role="assistant",
            content=str(message.get("content") or ""),
            tool_calls=calls,
        )
    if role == "tool":
        return Message(
            role="tool",
            content=str(message.get("content") or ""),
            tool_call_id=str(message.get("tool_call_id") or ""),
        )
    return Message(
        role="user" if role == "user" else "system",
        content=str(message.get("content") or ""),
    )


def _last_message(state: AgentState) -> dict[str, Any]:
    messages = state.get("messages") or []
    return messages[-1] if messages else {}


def _last_assistant_text(state: AgentState) -> str:
    for message in reversed(state.get("messages") or []):
        if message.get("role") == "assistant" and message.get("content"):
            return str(message["content"])
    return ""


def _budget_exceeded(state: AgentState) -> bool:
    turns = int(state.get("turns") or 0)
    tokens = int(state.get("input_tokens") or 0) + int(state.get("output_tokens") or 0)
    return turns >= settings.max_turns or tokens >= settings.max_tokens_per_thread


async def guardrail_node(state: AgentState) -> dict[str, Any]:
    text = str(_last_message(state).get("content") or "")
    reason = check_input(text)
    if reason:
        _emit({"type": "text_delta", "text": reason})
        return {
            "answer": reason,
            "blocked": True,
            "messages": [{"role": "assistant", "content": reason}],
        }
    try:
        verdict = await get_safety().check(text, "input")
    except SafetyError:
        logger.exception("input safety check failed")
        _emit({"type": "text_delta", "text": SAFE_MESSAGE})
        return {
            "answer": SAFE_MESSAGE,
            "handoff": True,
            "blocked": True,
            "messages": [{"role": "assistant", "content": SAFE_MESSAGE}],
        }
    if not verdict.allowed:
        logger.warning("input safety block", extra={"provider": verdict.provider})
        _emit({"type": "text_delta", "text": SAFETY_BLOCK_MESSAGE})
        return {
            "answer": SAFETY_BLOCK_MESSAGE,
            "blocked": True,
            "messages": [{"role": "assistant", "content": SAFETY_BLOCK_MESSAGE}],
        }
    return {}


def _provider_failure(error: ProviderError) -> dict[str, Any]:
    message = error.user_message if isinstance(error, ProviderUnavailable) else FALLBACK_MESSAGE
    logger.warning(
        "agent_provider_failure",
        extra={"provider": error.provider, "kind": error.kind, "retryable": error.retryable},
    )
    _emit({"type": "text_delta", "text": message})
    return {
        "answer": message,
        "handoff": True,
        "confidence": 0.0,
        "messages": [{"role": "assistant", "content": message}],
    }


def _budget_response(state: AgentState) -> dict[str, Any] | None:
    if not _budget_exceeded(state):
        return None
    _emit({"type": "text_delta", "text": BUDGET_MESSAGE})
    return {
        "answer": BUDGET_MESSAGE,
        "handoff": True,
        "confidence": 0.0,
        "messages": [{"role": "assistant", "content": BUDGET_MESSAGE}],
    }


def _citation_preamble(state: AgentState) -> bool:
    citations = state.get("citations") or []
    if not citations or state.get("citations_sent"):
        return bool(state.get("citations_sent"))
    _emit({"type": "citations", "citations": citations})
    return True


async def _stream_model(
    state: AgentState,
) -> tuple[str, list[ToolCall], Any]:
    request = ChatRequest(
        system=SYSTEM_PROMPT,
        messages=[
            _to_provider_message(message) for message in (state.get("messages") or [])[-20:]
        ],
        tools=tools.tool_specs(),
        max_tokens=500,
        temperature=0.2,
    )
    text = ""
    calls: list[ToolCall] = []
    usage = None
    async for event in get_provider().stream(request):
        if event.type == "text_delta" and event.text:
            text += event.text
            _emit({"type": "text_delta", "text": event.text})
        elif event.type == "tool_call" and event.tool_call:
            calls.append(event.tool_call)
        elif event.type == "usage" and event.usage:
            usage = event.usage
    return text, calls, usage


async def _record_tokens(text: str, usage: Any) -> None:
    try:
        await record_usage(
            usage.input_tokens if usage else len(text.split()),
            usage.output_tokens if usage else len(text.split()),
        )
    except Exception:  # noqa: BLE001 - metering must not break the answer
        logger.exception("usage recording failed")


async def agent_node(state: AgentState) -> dict[str, Any]:
    if state.get("blocked"):
        return {}
    budget = _budget_response(state)
    if budget is not None:
        return budget
    citations_sent = _citation_preamble(state)
    try:
        text, calls, usage = await _stream_model(state)
    except ProviderError as error:
        return _provider_failure(error)
    if not text and not calls:
        return _provider_failure(
            ProviderUnavailable("provider returned an empty answer", provider="agent")
        )

    assistant = {
        "role": "assistant",
        "content": text,
        "tool_calls": [
            {"id": call.id, "name": call.name, "arguments": call.arguments} for call in calls
        ],
    }
    input_tokens = int(state.get("input_tokens") or 0) + (
        usage.input_tokens if usage else len(text.split())
    )
    output_tokens = int(state.get("output_tokens") or 0) + (
        usage.output_tokens if usage else len(text.split())
    )
    await _record_tokens(text, usage)
    return {
        "messages": [assistant],
        "turns": int(state.get("turns") or 0) + 1,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "citations_sent": citations_sent,
        "answer": text if not calls else "",
        "intent": state.get("intent") or (calls[0].name if calls else "answer"),
    }


def _result_handoff(result: dict[str, Any]) -> bool:
    if result.get("type") == "handoff":
        return True
    return result.get("type") == "faq" and float(result.get("confidence") or 0) < 0.1


def _result_citations(result: dict[str, Any]) -> list[dict[str, str]]:
    if result.get("type") != "faq":
        return []
    return [
        {"title": str(hit.get("title") or "Policy"), "url": str(hit.get("url") or "/")}
        for hit in result.get("hits") or []
    ]


async def _run_tool(
    call: dict[str, Any], ctx: tools.ToolContext
) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, str]], bool]:
    name = str(call.get("name") or "")
    try:
        result = await tools.execute_tool(name, dict(call.get("arguments") or {}), ctx)
    except tools.ToolError as error:
        result = {
            "type": "error",
            "tool": name,
            "code": error.code,
            "message": str(error),
            "retryable": error.retryable,
        }
    message = {
        "role": "tool",
        "tool_call_id": str(call.get("id") or ""),
        "content": json.dumps(result, ensure_ascii=False),
    }
    return message, result, _result_citations(result), _result_handoff(result)


async def tools_node(state: AgentState) -> dict[str, Any]:
    calls = _last_message(state).get("tool_calls") or []
    if not calls:
        return {}
    ctx = _context(state)
    messages: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    citations: list[dict[str, str]] = []
    handoff = False
    for call in calls:
        message, result, found_citations, should_handoff = await _run_tool(call, ctx)
        messages.append(message)
        results.append({"tool": call.get("name"), "result": result})
        citations.extend(found_citations)
        handoff = handoff or should_handoff
    update: dict[str, Any] = {
        "messages": messages,
        "tool_results": results,
        "citations_sent": False,
    }
    if citations:
        update["citations"] = citations[:3]
    if handoff:
        update["handoff"] = True
    return update


def _safe_answer(message: str, *, replace: bool = True) -> dict[str, Any]:
    if replace:
        _emit({"type": "replace", "text": message})
    return {
        "answer": message,
        "handoff": True,
        "confidence": 0.0,
        "messages": [{"role": "assistant", "content": message}],
    }


async def _output_safety_blocked(answer: str) -> bool:
    try:
        verdict = await get_safety().check(answer, "output")
    except SafetyError:
        logger.exception("output safety check failed")
        return True
    if verdict.allowed:
        return False
    logger.warning("output safety block", extra={"provider": verdict.provider})
    return True


async def verifier_node(state: AgentState) -> dict[str, Any]:
    answer = str(state.get("answer") or _last_assistant_text(state) or "")
    if not answer:
        answer = HANDOFF_MESSAGE if state.get("handoff") else FALLBACK_MESSAGE
    violation = check_output(answer)
    if violation:
        return _safe_answer(violation, replace=False)
    if await _output_safety_blocked(answer):
        return _safe_answer(SAFE_MESSAGE)
    reason = verify_answer(answer, state.get("tool_results") or [])
    if reason:
        logger.warning("agent_output_verifier_failed", extra={"reason": reason})
        return _safe_answer(SAFE_MESSAGE)
    return {
        "answer": answer,
        "confidence": 0.0 if state.get("handoff") else 1.0,
    }


def route_after_guardrail(state: AgentState) -> str:
    return END if state.get("blocked") else "agent"


def route_after_agent(state: AgentState) -> str:
    if state.get("handoff"):
        return "verifier"
    return "tools" if _last_message(state).get("tool_calls") else "verifier"


def route_after_tools(state: AgentState) -> str:
    return "verifier" if state.get("handoff") else "agent"


def build_graph(checkpointer: Any | None = None) -> Any:
    graph = StateGraph(AgentState)
    graph.add_node("guardrail", traced_node("agent.guardrail", guardrail_node))
    graph.add_node("agent", traced_node("agent.turn", agent_node))
    graph.add_node("tools", traced_node("agent.tools", tools_node))
    graph.add_node("verifier", traced_node("agent.verifier", verifier_node))
    graph.add_edge(START, "guardrail")
    graph.add_conditional_edges("guardrail", route_after_guardrail)
    graph.add_conditional_edges("agent", route_after_agent)
    graph.add_conditional_edges("tools", route_after_tools)
    graph.add_edge("verifier", END)
    return graph.compile(checkpointer=checkpointer or MemorySaver())


_graph = build_graph()
_checkpointer_backend = "memory"


def set_checkpointer(checkpointer: Any, backend: str = "postgres") -> None:
    global _graph, _checkpointer_backend
    _graph = build_graph(checkpointer)
    _checkpointer_backend = backend


def reset_graph() -> None:
    global _graph, _checkpointer_backend
    _graph = build_graph()
    _checkpointer_backend = "memory"


def checkpoint_status() -> str:
    return _checkpointer_backend


async def thread_exists(channel: str, user_id: str) -> bool:
    config = {"configurable": {"thread_id": _thread_id(channel, user_id)}}
    snapshot = await _graph.aget_state(config)
    return bool(snapshot.values)


def _thread_id(channel: str, user_id: str) -> str:
    return f"{channel}:{user_id}"


def _result_payload(values: dict[str, Any], *, debug: bool = False) -> dict[str, Any]:
    messages = values.get("messages") or []
    answer = str(values.get("answer") or "")
    if not answer:
        answer = _last_assistant_text(values)  # type: ignore[arg-type]
    tool_calls = [
        {"name": call.get("name"), "arguments": call.get("arguments")}
        for message in messages
        for call in (message.get("tool_calls") or [])
    ]
    input_tokens = int(values.get("input_tokens") or 0)
    output_tokens = int(values.get("output_tokens") or 0)
    cost_usd = (
        input_tokens / 1_000_000 * settings.input_usd_per_million
        + output_tokens / 1_000_000 * settings.output_usd_per_million
    )
    payload: dict[str, Any] = {
        "answer": answer,
        "intent": values.get("intent") or "answer",
        "confidence": float(values.get("confidence") or 0),
        "citations": values.get("citations") or [],
        "handoff": bool(values.get("handoff")),
        "blocked": bool(values.get("blocked")),
        "tool_calls": tool_calls,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cost_usd": round(cost_usd, 8),
        "cost_php": round(cost_usd * settings.usd_to_php, 6),
        "history": [
            {"role": message.get("role"), "content": message.get("content")}
            for message in messages[-10:]
        ],
    }
    if debug:
        payload["tool_results"] = values.get("tool_results") or []
    return payload


def _input_state(
    message: str,
    channel: str,
    user_id: str,
    customer_id: int | None,
) -> dict[str, Any]:
    return {
        "messages": [{"role": "user", "content": message}],
        "identity": {
            "channel": channel,
            "user_id": user_id,
            "customer_id": customer_id,
        },
    }


async def run_agent(
    message: str,
    session_id: str,
    *,
    channel: str = "web",
    customer_id: int | None = None,
    user_id: str | None = None,
    debug: bool = False,
) -> dict[str, Any]:
    user = user_id or session_id
    config = {"configurable": {"thread_id": _thread_id(channel, user)}}
    result = await _graph.ainvoke(
        _input_state(message, channel, user, customer_id),
        config,
    )
    return _result_payload(result, debug=debug)


async def run_agent_stream(
    message: str,
    session_id: str,
    *,
    channel: str = "web",
    customer_id: int | None = None,
    user_id: str | None = None,
) -> AsyncIterator[dict[str, Any]]:
    user = user_id or session_id
    config = {"configurable": {"thread_id": _thread_id(channel, user)}}
    input_state = _input_state(message, channel, user, customer_id)
    streamed: list[str] = []
    async for chunk in _graph.astream(input_state, config, stream_mode="custom"):
        if not isinstance(chunk, dict):
            continue
        if chunk.get("type") == "text_delta":
            streamed.append(str(chunk.get("text") or ""))
        yield chunk
    snapshot = await _graph.aget_state(config)
    values = dict(snapshot.values)
    payload = _result_payload(values)
    text = payload["answer"]
    emitted = "".join(streamed)
    if text and text.strip() != emitted.strip():
        yield {"type": "replace", "text": text}
    yield {"done": True, **payload}
