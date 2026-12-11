"""Price/stock output verifier.

Shared contract with the LangGraph agent (agent/app/verifier.py): an answer
may only state prices that appear in tool results (as ``*Centavos`` fields
or explicit PHP/₱ amounts) and its stock wording must not contradict the
tool results. Keep the two implementations behaviour-identical.
"""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any

PRICE_RE = re.compile(r"(?:PHP|₱)\s*([0-9][0-9,]*\.?[0-9]{0,2})", re.IGNORECASE)


def _walk(value: Any) -> list[Any]:
    items: list[Any] = []
    if isinstance(value, dict):
        items.append(value)
        for item in value.values():
            items.extend(_walk(item))
    elif isinstance(value, list):
        for item in value:
            items.extend(_walk(item))
    else:
        items.append(value)
    return items


def _money(value: str) -> Decimal | None:
    try:
        return Decimal(value.replace(",", ""))
    except (InvalidOperation, ValueError):
        return None


def _allowed_prices(tool_results: list[dict[str, Any]]) -> set[Decimal]:
    allowed: set[Decimal] = set()
    for value in _walk(tool_results):
        if isinstance(value, dict):
            for key, item in value.items():
                if key.endswith("Centavos") and isinstance(item, (int, float)):
                    allowed.add(Decimal(str(item)) / Decimal(100))
        elif isinstance(value, str):
            for match in PRICE_RE.finditer(value):
                amount = _money(match.group(1))
                if amount is not None:
                    allowed.add(amount)
    return allowed


def _stock_claims(tool_results: list[dict[str, Any]]) -> list[bool]:
    claims: list[bool] = []
    for value in _walk(tool_results):
        if isinstance(value, dict) and isinstance(value.get("inStock"), bool):
            claims.append(value["inStock"])
        if isinstance(value, dict) and isinstance(value.get("available"), (int, float)):
            claims.append(value["available"] > 0)
    return claims


def verify_answer(answer: str, tool_results: list[dict[str, Any]]) -> str | None:
    """Return a reason when the answer contains an unsupported claim."""
    allowed = _allowed_prices(tool_results)
    for match in PRICE_RE.finditer(answer):
        amount = _money(match.group(1))
        if amount is not None and amount not in allowed:
            return f"price {match.group(0)} was not in a tool result"
    stock = _stock_claims(tool_results)
    lower = answer.lower()
    if stock:
        if "out of stock" in lower and all(stock):
            return "answer says out of stock but tool results say in stock"
        if "in stock" in lower and not any(stock):
            return "answer says in stock but tool results say out of stock"
    return None
