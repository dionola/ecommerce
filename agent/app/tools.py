from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.config import settings
from app.providers.types import ToolSpec

TOOL_TIMEOUT_SECONDS = 15.0


class ToolError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable


@dataclass(frozen=True)
class ToolContext:
    channel: str
    user_id: str
    customer_id: int | None = None

    @property
    def service_token(self) -> str:
        return settings.agent_service_token


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SearchProductsInput(_StrictModel):
    query: str = Field(min_length=1, max_length=200)
    limit: int = Field(default=5, ge=1, le=10)


class GetProductInput(_StrictModel):
    slug: str = Field(min_length=1, max_length=200)


class CheckStockInput(_StrictModel):
    product_id: int = Field(ge=1)
    variant_id: str | None = Field(default=None, max_length=120)
    quantity: int = Field(default=1, ge=1, le=10)


class AddToCartInput(_StrictModel):
    product_id: int = Field(ge=1)
    variant_id: str | None = Field(default=None, max_length=120)
    quantity: int = Field(default=1, ge=1, le=10)


class GetCartInput(_StrictModel):
    pass


class CreateCheckoutLinkInput(_StrictModel):
    pass


class GetDeliveryQuoteInput(_StrictModel):
    city: str | None = Field(default=None, max_length=120)


class GetOrderStatusInput(_StrictModel):
    order_number: str = Field(min_length=1, max_length=40, pattern=r"^TDH-[0-9]{8}-[A-Z0-9]{4}$")


class AnswerFaqInput(_StrictModel):
    question: str = Field(min_length=1, max_length=500)


class HandoffInput(_StrictModel):
    reason: str = Field(default="Shopper asked for a human", max_length=500)


def _money(centavos: int) -> str:
    return f"PHP {centavos / 100:,.2f}"


def _headers(ctx: ToolContext) -> dict[str, str]:
    if not ctx.service_token:
        raise ToolError("missing_service_token", "Agent service token is not configured")
    headers = {
        "Content-Type": "application/json",
        "x-agent-token": ctx.service_token,
        "x-agent-channel": ctx.channel,
        "x-agent-user-id": ctx.user_id,
    }
    if ctx.customer_id is not None:
        headers["x-agent-customer-id"] = str(ctx.customer_id)
    return headers


async def _send(
    ctx: ToolContext,
    method: str,
    path: str,
    *,
    body: dict[str, Any] | None,
    params: dict[str, Any] | None,
) -> httpx.Response:
    url = f"{settings.cms_url.rstrip('/')}{path}"
    try:
        async with httpx.AsyncClient(timeout=TOOL_TIMEOUT_SECONDS) as client:
            return await client.request(
                method,
                url,
                headers=_headers(ctx),
                json=body,
                params=params,
            )
    except httpx.TimeoutException as error:
        raise ToolError("timeout", "The store did not respond in time", retryable=True) from error
    except httpx.HTTPError as error:
        raise ToolError("network", "The store is unavailable", retryable=True) from error


def _error_from_response(response: httpx.Response) -> ToolError:
    message = f"Store request failed ({response.status_code})"
    try:
        payload = response.json()
        if isinstance(payload, dict) and payload.get("error"):
            message = str(payload["error"])
    except ValueError:
        pass
    code = "not_found" if response.status_code == 404 else "store_error"
    return ToolError(code, message, retryable=response.status_code >= 500)


def _parse_response(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError as error:
        raise ToolError("invalid_response", "The store returned invalid JSON") from error
    if not isinstance(payload, dict):
        raise ToolError("invalid_response", "The store returned a non-object response")
    return payload


async def _request(
    ctx: ToolContext,
    method: str,
    path: str,
    *,
    body: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    response = await _send(ctx, method, path, body=body, params=params)
    if response.status_code >= 400:
        raise _error_from_response(response)
    return _parse_response(response)


async def search_products(ctx: ToolContext, args: SearchProductsInput) -> dict[str, Any]:
    payload = await _request(
        ctx,
        "GET",
        "/api/store/search",
        params={"q": args.query, "limit": args.limit},
    )
    products = [
        {
            "id": doc.get("id"),
            "title": doc.get("title"),
            "slug": doc.get("slug"),
            "price": _money(int(doc.get("priceCentavos") or 0)),
            "priceCentavos": int(doc.get("priceCentavos") or 0),
            "inStock": bool(doc.get("inStock")),
            "url": f"{settings.client_url.rstrip('/')}/product/{doc.get('slug')}",
        }
        for doc in payload.get("docs", [])
    ]
    return {"type": "products", "products": products, "count": len(products)}


async def get_product(ctx: ToolContext, args: GetProductInput) -> dict[str, Any]:
    payload = await _request(ctx, "GET", f"/api/store/agent/products/{args.slug}")
    return {"type": "product", "product": payload.get("product")}


async def check_stock(ctx: ToolContext, args: CheckStockInput) -> dict[str, Any]:
    payload = await _request(
        ctx,
        "POST",
        "/api/store/agent/stock",
        body={
            "productId": args.product_id,
            "variantId": args.variant_id,
            "quantity": args.quantity,
        },
    )
    return {"type": "stock", **payload}


async def add_to_cart(ctx: ToolContext, args: AddToCartInput) -> dict[str, Any]:
    payload = await _request(
        ctx,
        "POST",
        "/api/store/agent/cart/items",
        body={
            "productId": args.product_id,
            "variantId": args.variant_id,
            "quantity": args.quantity,
        },
    )
    return {"type": "cart", **payload}


async def get_cart(ctx: ToolContext, args: GetCartInput) -> dict[str, Any]:
    payload = await _request(ctx, "GET", "/api/store/agent/cart")
    return {"type": "cart", **payload}


async def create_checkout_link(
    ctx: ToolContext, args: CreateCheckoutLinkInput
) -> dict[str, Any]:
    payload = await _request(ctx, "POST", "/api/store/agent/checkout-link", body={})
    return {"type": "checkout", "url": payload.get("url")}


async def get_delivery_quote(
    ctx: ToolContext, args: GetDeliveryQuoteInput
) -> dict[str, Any]:
    payload = await _request(
        ctx,
        "POST",
        "/api/store/agent/shipping-quote",
        body={"city": args.city},
    )
    return {"type": "delivery_quote", **payload}


async def get_order_status(
    ctx: ToolContext, args: GetOrderStatusInput
) -> dict[str, Any]:
    if ctx.customer_id is None:
        return {
            "type": "order_status",
            "found": False,
            "reason": "sign_in_required",
            "message": "Sign in to check your own orders.",
        }
    payload = await _request(ctx, "GET", f"/api/store/agent/orders/{args.order_number}")
    return {"type": "order_status", "found": True, "order": payload.get("order")}


async def answer_faq(ctx: ToolContext, args: AnswerFaqInput) -> dict[str, Any]:
    payload = await _request(
        ctx,
        "POST",
        "/api/store/rag",
        body={"query": args.question, "topK": 4},
    )
    return {
        "type": "faq",
        "hits": payload.get("hits", []),
        "confidence": float(payload.get("confidence") or 0),
        "citation": payload.get("citation"),
    }


async def handoff_to_human(ctx: ToolContext, args: HandoffInput) -> dict[str, Any]:
    await _request(
        ctx,
        "POST",
        "/api/store/agent/handoff",
        body={"reason": args.reason},
    )
    return {"type": "handoff", "handoff": True, "reason": args.reason}


async def execute_tool(name: str, arguments: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    registration = _TOOLS.get(name)
    if registration is None:
        raise ToolError("unknown_tool", f"Unknown tool: {name}")
    model, func = registration
    try:
        parsed = model.model_validate(arguments)
    except ValidationError as error:
        raise ToolError("invalid_arguments", error.errors()[0]["msg"]) from error
    return await func(ctx, parsed)


_ToolCallable = Callable[[ToolContext, Any], Awaitable[dict[str, Any]]]
_TOOLS: dict[str, tuple[type[BaseModel], _ToolCallable]] = {
    "search_products": (SearchProductsInput, search_products),
    "get_product": (GetProductInput, get_product),
    "check_stock": (CheckStockInput, check_stock),
    "add_to_cart": (AddToCartInput, add_to_cart),
    "get_cart": (GetCartInput, get_cart),
    "create_checkout_link": (CreateCheckoutLinkInput, create_checkout_link),
    "get_delivery_quote": (GetDeliveryQuoteInput, get_delivery_quote),
    "get_order_status": (GetOrderStatusInput, get_order_status),
    "answer_faq": (AnswerFaqInput, answer_faq),
    "handoff_to_human": (HandoffInput, handoff_to_human),
}

_DESCRIPTIONS = {
    "search_products": "Search the store catalog. Use for product discovery before checking stock.",
    "get_product": "Get a product's variants and live availability by slug.",
    "check_stock": "Check available stock for a product variant before adding to cart.",
    "add_to_cart": "Add a product variant to the shopper's server-side cart.",
    "get_cart": "Show the shopper's current cart.",
    "create_checkout_link": "Create a checkout link for the current cart.",
    "get_delivery_quote": "Quote delivery for the current cart.",
    "get_order_status": "Look up the signed-in shopper's own order by order number.",
    "answer_faq": "Answer a shipping, returns, payment or policy question with citations.",
    "handoff_to_human": "Hand the conversation to a human support person.",
}


def tool_specs() -> list[ToolSpec]:
    return [
        ToolSpec(
            name=name,
            description=_DESCRIPTIONS[name],
            input_schema=model.model_json_schema(),
        )
        for name, (model, _func) in _TOOLS.items()
    ]
