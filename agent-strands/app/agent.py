"""Strands agent runner for the AWS profile.

The LangGraph agent (agent/) serves the Startup Stack; this module is its
AWS-native counterpart: Strands Agents SDK + Bedrock Converse on Lambda.
Only this module imports the Strands SDK (lazily, inside ``build_agent``),
so tools/handler remain unit-testable without the SDK installed.

Behavioural parity with agent/app/graph.py is a tested contract: same
system prompt, same tools, same verifier/guardrail outcomes, customer
identity only from the verified agent token.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any, Protocol

from app import tools as store_tools
from app.config import Settings
from app.tools import ToolContext, ToolError

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are the shop's shopping assistant for a Philippine home-goods store.
Use the tools for every factual claim about products, prices, stock, delivery, orders and policies.
Never invent a price, stock count, delivery fee or order status. If a tool fails, say so briefly and
offer a human handoff. Only look up the signed-in shopper's own orders; if they are not signed in,
ask them to sign in. Answer in the shopper's language (English, Tagalog or Taglish). Keep answers
short and include the tool's citation when you answer a policy question. Do not ask for card
numbers, CVVs, OTPs or passwords. When the shopper asks for a human, use handoff_to_human."""

HANDOFF_MESSAGE = (
    "I’m connecting you to a human from the team. "
    "Leave your order number or question here and someone will pick it up."
)


@dataclass
class AgentResult:
    answer: str
    tool_results: list[dict[str, Any]] = field(default_factory=list)
    citations: list[dict[str, str]] = field(default_factory=list)
    handoff: bool = False
    # {"input_tokens": int, "output_tokens": int} when the provider reports
    # usage (Strands metrics); None for the mock runner. The CMS edge uses
    # this for its daily-budget accounting.
    usage: dict[str, int] | None = None


class AgentRunner(Protocol):
    def run(
        self,
        ctx: ToolContext,
        history: list[dict[str, str]],
        message: str,
    ) -> AgentResult: ...


def _citations_from(tool_results: list[dict[str, Any]]) -> list[dict[str, str]]:
    citations: list[dict[str, str]] = []
    for entry in tool_results:
        result = entry.get("result") or {}
        if result.get("type") != "faq":
            continue
        for hit in result.get("hits") or []:
            citations.append(
                {
                    "title": str(hit.get("title") or "Policy"),
                    "url": str(hit.get("url") or "/"),
                }
            )
    return citations[:3]


def _handoff_from(tool_results: list[dict[str, Any]]) -> bool:
    for entry in tool_results:
        result = entry.get("result") or {}
        if result.get("type") == "handoff":
            return True
        if result.get("type") == "faq" and float(result.get("confidence") or 0) < 0.1:
            return True
    return False


def _usage_from(result: Any) -> dict[str, int] | None:
    """Extract token usage from a Strands AgentResult, duck-typed.

    Strands exposes cumulative usage on ``result.metrics.accumulated_usage``
    (camelCase keys); tolerate snake_case variants across SDK versions.
    """
    usage = getattr(getattr(result, "metrics", None), "accumulated_usage", None)
    if not isinstance(usage, dict):
        return None
    input_tokens = usage.get("inputTokens", usage.get("input_tokens"))
    output_tokens = usage.get("outputTokens", usage.get("output_tokens"))
    if not isinstance(input_tokens, (int, float)) or not isinstance(
        output_tokens, (int, float)
    ):
        return None
    return {
        "input_tokens": max(0, int(input_tokens)),
        "output_tokens": max(0, int(output_tokens)),
    }


class MockAgentRunner:
    """Deterministic no-model runner for local dev, CI, and smoke tests.

    Mirrors the LangGraph mock contract: it does not choose tools, it just
    acknowledges. Set STRANDS_USE_MOCK=false (default in CDK) for Bedrock.
    """

    def run(
        self,
        ctx: ToolContext,
        history: list[dict[str, str]],
        message: str,
    ) -> AgentResult:
        return AgentResult(
            answer=(
                "I can help with products, stock, delivery, and orders. "
                "Could you tell me which product or order you mean?"
            )
        )


class StrandsAgentRunner:
    """Bedrock Converse via Strands, tools bound to one shopper context."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    def _model(self) -> Any:
        from strands.models import BedrockModel

        kwargs: dict[str, Any] = {
            "model_id": self.settings.bedrock_model_id,
            "region_name": self.settings.region_name,
        }
        if self.settings.bedrock_guardrail_id:
            kwargs["guardrail_id"] = self.settings.bedrock_guardrail_id
            kwargs["guardrail_version"] = self.settings.bedrock_guardrail_version
        return BedrockModel(**kwargs)

    def _tools(self, ctx: ToolContext, sink: list[dict[str, Any]]) -> list[Any]:
        from strands import tool

        def wrap(name: str) -> Any:
            def call(**kwargs: Any) -> dict[str, Any]:
                try:
                    result = store_tools.execute_tool(name, kwargs, ctx)
                except ToolError as error:
                    result = {
                        "type": "error",
                        "tool": name,
                        "code": error.code,
                        "message": str(error),
                        "retryable": error.retryable,
                    }
                sink.append({"tool": name, "result": result})
                return result

            call.__name__ = name
            call.__doc__ = store_tools.DESCRIPTIONS[name]
            return tool(call)

        return [wrap(name) for name in store_tools.tool_names()]

    def run(
        self,
        ctx: ToolContext,
        history: list[dict[str, str]],
        message: str,
    ) -> AgentResult:
        from strands import Agent

        sink: list[dict[str, Any]] = []
        messages = [
            {"role": turn["role"], "content": [{"text": turn["content"]}]}
            for turn in history
            if turn.get("role") in ("user", "assistant") and turn.get("content")
        ]
        agent = Agent(
            model=self._model(),
            system_prompt=SYSTEM_PROMPT,
            tools=self._tools(ctx, sink),
            messages=messages or None,
            callback_handler=None,
        )
        result = agent(message)
        return AgentResult(
            answer=str(result),
            tool_results=sink,
            citations=_citations_from(sink),
            handoff=_handoff_from(sink),
            usage=_usage_from(result),
        )


def build_runner(settings: Settings) -> AgentRunner:
    if settings.use_mock_agent:
        return MockAgentRunner()
    return StrandsAgentRunner(settings)


def select_runner(settings: Settings, override: AgentRunner | None = None) -> AgentRunner:
    return override or build_runner(settings)
