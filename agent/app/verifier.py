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


def _prices_in_string(value: str) -> set[Decimal]:
    prices: set[Decimal] = set()
    for match in PRICE_RE.finditer(value):
        amount = _money(match.group(1))
        if amount is not None:
            prices.add(amount)
    return prices


def _prices_in_value(value: Any) -> set[Decimal]:
    if isinstance(value, str):
        return _prices_in_string(value)
    if isinstance(value, dict):
        return {
            Decimal(str(item)) / Decimal(100)
            for key, item in value.items()
            if key.endswith("Centavos") and isinstance(item, (int, float))
        }
    return set()


def _allowed_prices(tool_results: list[dict[str, Any]]) -> set[Decimal]:
    allowed: set[Decimal] = set()
    for value in _walk(tool_results):
        allowed.update(_prices_in_value(value))
    return allowed


def _stock_claims(tool_results: list[dict[str, Any]]) -> list[bool]:
    claims: list[bool] = []
    for value in _walk(tool_results):
        if isinstance(value, dict) and isinstance(value.get("inStock"), bool):
            claims.append(value["inStock"])
        if isinstance(value, dict) and isinstance(value.get("available"), (int, float)):
            claims.append(value["available"] > 0)
    return claims


def _price_violation(answer: str, allowed: set[Decimal]) -> str | None:
    for match in PRICE_RE.finditer(answer):
        amount = _money(match.group(1))
        if amount is not None and amount not in allowed:
            return f"price {match.group(0)} was not in a tool result"
    return None


def _stock_violation(answer: str, stock: list[bool]) -> str | None:
    lower = answer.lower()
    if not stock:
        return None
    if "out of stock" in lower and all(stock):
        return "answer says out of stock but tool results say in stock"
    if "in stock" in lower and not any(stock):
        return "answer says in stock but tool results say out of stock"
    return None


def verify_answer(answer: str, tool_results: list[dict[str, Any]]) -> str | None:
    """Return a reason when the answer contains an unsupported price or stock claim."""
    return _price_violation(answer, _allowed_prices(tool_results)) or _stock_violation(
        answer, _stock_claims(tool_results)
    )
