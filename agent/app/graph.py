from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph

from app import tools
from app.config import settings
from app.guardrail import check_input, check_output
from app.llm import FALLBACK_MESSAGE, paraphrase
from app.memory import history_for, remember
from app.providers import ProviderConfigError, ProviderUnavailable
from app.router import classify, extract_order_number


class AgentState(TypedDict, total=False):
    message: str
    session_id: str
    order_token: str
    intent: str
    tool_data: dict[str, Any]
    answer: str
    citations: list[dict[str, str]]
    confidence: float
    handoff: bool
    blocked: bool


def guardrail_node(state: AgentState) -> dict[str, Any]:
    reason = check_input(state["message"])
    if reason:
        return {"answer": reason, "blocked": True, "intent": "blocked"}
    return {}


def router_node(state: AgentState) -> dict[str, Any]:
    return {"intent": classify(state["message"])}


def handoff_node(state: AgentState) -> dict[str, Any]:
    return {
        "answer": (
            "I’m connecting you to a human from the dionola team. "
            "Leave your order number or question here and someone will pick it up."
        ),
        "handoff": True,
        "citations": [],
    }


async def tool_node(state: AgentState) -> dict[str, Any]:
    intent = state["intent"]
    if intent == "faq":
        return {"tool_data": await tools.answer_faq(state["message"])}
    if intent == "order_status":
        order_number = extract_order_number(state["message"])
        if not order_number:
            return {
                "tool_data": {
                    "type": "order_status",
                    "found": False,
                    "needsOrderNumber": True,
                }
            }
        return {
            "tool_data": await tools.get_order_status(
                order_number, state.get("order_token")
            )
        }
    return {"tool_data": await tools.search_products(state["message"])}


def format_products(data: dict[str, Any]) -> tuple[str, list[dict[str, str]], float]:
    products = data.get("products", [])
    if not products:
        return (
            "I couldn’t find a matching product. Try a material, room, or use a "
            "simpler phrase like “abaca basket”.",
            [],
            0.2,
        )
    lines = [
        f"- **{item['title']}** · {item['price']} · "
        f"{'in stock' if item['inStock'] else 'out of stock'}"
        for item in products
    ]
    answer = "Here’s what I found:\n\n" + "\n".join(lines)
    answer += (
        f"\n\nYou can open the storefront at {settings.client_url} or continue to "
        f"checkout at {settings.client_url}/checkout."
    )
    citations = [
        {"title": item["title"], "url": item["url"]} for item in products[:3]
    ]
    return answer, citations, 0.9


async def format_faq(data: dict[str, Any]) -> tuple[str, list[dict[str, str]], float]:
    hits = data.get("hits", [])
    confidence = float(data.get("confidence", 0))
    if not hits or confidence < 0.1:
        return (
            "I’m not confident about that answer from our policies. "
            "Would you like me to connect you to a human?",
            [],
            confidence,
        )
    hit = hits[0]
    body = str(hit.get("text", ""))[:700]
    citations = [{"title": hit.get("title", "Policy"), "url": hit.get("url", "/")}]
    if settings.use_mock_llm or settings.llm_provider == "mock":
        return body, citations, confidence
    try:
        reply = await paraphrase(
            "Answer only from the provided policy text. Never invent a price or stock value.",
            f"Question: {hit.get('title')}\nPolicy: {body}",
        )
    except (ProviderConfigError, ProviderUnavailable):
        return FALLBACK_MESSAGE, [], 0.0
    return reply, citations, confidence


def format_order_status(data: dict[str, Any]) -> tuple[str, list[dict[str, str]], float]:
    if data.get("needsOrderNumber"):
        return (
            "Share the order number (it starts with TDH-) and I’ll check the status. "
            "You can find it in your confirmation email.",
            [],
            1.0,
        )
    if not data.get("found"):
        return (
            "I couldn’t find that order. Check the order number or open "
            "the link in your confirmation email.",
            [],
            0.3,
        )
    status = str(data["status"]).replace("_", " ")
    answer = f"Order **{data['orderNumber']}** is **{status}**."
    if data.get("trackingNumber"):
        answer += f" Tracking: **{data['trackingNumber']}**."
    return answer, [], 1.0


def finalize_answer(
    answer: str,
    citations: list[dict[str, str]],
    confidence: float,
    handoff: bool,
) -> dict[str, Any]:
    violation = check_output(answer)
    if violation:
        return {"answer": violation, "citations": [], "confidence": 0.0}
    if confidence < 0.1 and not handoff:
        return {
            "answer": answer,
            "citations": citations,
            "confidence": confidence,
            "handoff": True,
        }
    return {"answer": answer, "citations": citations, "confidence": confidence}


async def answer_node(state: AgentState) -> dict[str, Any]:
    data = state.get("tool_data", {})
    kind = data.get("type")
    if kind == "faq":
        answer, citations, confidence = await format_faq(data)
    elif kind == "order_status":
        answer, citations, confidence = format_order_status(data)
    else:
        answer, citations, confidence = format_products(data)
    return finalize_answer(
        answer,
        citations,
        confidence,
        bool(state.get("handoff")),
    )


def route_after_guardrail(state: AgentState) -> str:
    return END if state.get("blocked") else "router"


def route_after_router(state: AgentState) -> str:
    return "handoff" if state["intent"] == "handoff" else "tools"


def build_graph() -> Any:
    graph = StateGraph(AgentState)
    graph.add_node("guardrail", guardrail_node)
    graph.add_node("router", router_node)
    graph.add_node("tools", tool_node)
    graph.add_node("answer", answer_node)
    graph.add_node("handoff", handoff_node)
    graph.add_edge(START, "guardrail")
    graph.add_conditional_edges("guardrail", route_after_guardrail)
    graph.add_conditional_edges("router", route_after_router)
    graph.add_edge("tools", "answer")
    graph.add_edge("answer", END)
    graph.add_edge("handoff", END)
    return graph.compile()


agent_graph = build_graph()


async def run_agent(
    message: str, session_id: str, order_token: str | None = None
) -> dict[str, Any]:
    history = history_for(session_id)
    remember(session_id, "user", message)
    result = await agent_graph.ainvoke(
        {
            "message": message,
            "session_id": session_id,
            "order_token": order_token or "",
        }
    )
    answer = str(result.get("answer", ""))
    remember(session_id, "assistant", answer)
    return {
        "answer": answer,
        "intent": result.get("intent", "browse"),
        "confidence": float(result.get("confidence", 0)),
        "citations": result.get("citations", []),
        "handoff": bool(result.get("handoff", False)),
        "history": history,
    }
