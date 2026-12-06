from typing import Any

import httpx
import pytest
import respx

from app import tools
from app.config import settings

CTX = tools.ToolContext(channel="web", user_id="session-1", customer_id=7)


def _ctx() -> tools.ToolContext:
    return CTX


def _enabled(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "agent_service_token", "service-token")


@respx.mock
async def test_search_products_maps_money_stock_and_url(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.get(f"{settings.cms_url}/api/store/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "docs": [
                    {
                        "id": 7,
                        "title": "Jute Basket",
                        "slug": "jute-basket",
                        "priceCentavos": 125000,
                        "inStock": True,
                    }
                ]
            },
        )
    )

    result = await tools.execute_tool(
        "search_products", {"query": "basket", "limit": 5}, _ctx()
    )

    assert result["type"] == "products"
    assert result["products"][0] == {
        "id": 7,
        "title": "Jute Basket",
        "slug": "jute-basket",
        "price": "PHP 1,250.00",
        "priceCentavos": 125000,
        "inStock": True,
        "url": f"{settings.client_url}/product/jute-basket",
    }


@respx.mock
async def test_get_product_and_stock(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.get(f"{settings.cms_url}/api/store/agent/products/jute-basket").mock(
        return_value=httpx.Response(200, json={"product": {"id": 7, "title": "Jute Basket"}})
    )
    respx.post(f"{settings.cms_url}/api/store/agent/stock").mock(
        return_value=httpx.Response(200, json={"available": 4, "enough": True})
    )

    product = await tools.execute_tool("get_product", {"slug": "jute-basket"}, _ctx())
    stock = await tools.execute_tool(
        "check_stock", {"product_id": 7, "variant_id": "v1", "quantity": 2}, _ctx()
    )

    assert product["product"]["id"] == 7
    assert stock["type"] == "stock"
    assert stock["enough"] is True


@respx.mock
async def test_cart_tools(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.post(f"{settings.cms_url}/api/store/agent/cart/items").mock(
        return_value=httpx.Response(200, json={"count": 1, "subtotalCentavos": 125000})
    )
    respx.get(f"{settings.cms_url}/api/store/agent/cart").mock(
        return_value=httpx.Response(200, json={"count": 1, "subtotalCentavos": 125000})
    )
    respx.post(f"{settings.cms_url}/api/store/agent/checkout-link").mock(
        return_value=httpx.Response(200, json={"url": "https://shop.test/checkout"})
    )

    added = await tools.execute_tool(
        "add_to_cart", {"product_id": 7, "quantity": 1}, _ctx()
    )
    cart = await tools.execute_tool("get_cart", {}, _ctx())
    link = await tools.execute_tool("create_checkout_link", {}, _ctx())

    assert added["count"] == 1
    assert cart["count"] == 1
    assert link["url"] == "https://shop.test/checkout"


@respx.mock
async def test_delivery_quote(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.post(f"{settings.cms_url}/api/store/agent/shipping-quote").mock(
        return_value=httpx.Response(
            200, json={"feeCentavos": 15000, "provider": "flat-rate", "eta": "2–5 days"}
        )
    )

    result = await tools.execute_tool("get_delivery_quote", {"city": "Makati"}, _ctx())

    assert result["type"] == "delivery_quote"
    assert result["feeCentavos"] == 15000


async def test_order_status_requires_a_signed_in_customer(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    guest = tools.ToolContext(channel="web", user_id="guest", customer_id=None)

    result = await tools.execute_tool(
        "get_order_status", {"order_number": "TDH-20261204-ABCD"}, guest
    )

    assert result["found"] is False
    assert result["reason"] == "sign_in_required"


@respx.mock
async def test_order_status_uses_the_injected_customer(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    route = respx.get(
        f"{settings.cms_url}/api/store/agent/orders/TDH-20261204-ABCD"
    ).mock(
        return_value=httpx.Response(
            200,
            json={"order": {"orderNumber": "TDH-20261204-ABCD", "status": "shipped"}},
        )
    )

    result = await tools.execute_tool(
        "get_order_status", {"order_number": "TDH-20261204-ABCD"}, _ctx()
    )

    assert result["found"] is True
    assert route.calls[0].request.headers["x-agent-customer-id"] == "7"


@respx.mock
async def test_answer_faq_and_handoff(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.post(f"{settings.cms_url}/api/store/rag").mock(
        return_value=httpx.Response(
            200,
            json={
                "hits": [{"title": "Delivery", "url": "/delivery", "text": "Two days"}],
                "confidence": 0.8,
            },
        )
    )
    respx.post(f"{settings.cms_url}/api/store/agent/handoff").mock(
        return_value=httpx.Response(200, json={"ok": True})
    )

    faq = await tools.execute_tool("answer_faq", {"question": "Shipping?"}, _ctx())
    handoff = await tools.execute_tool(
        "handoff_to_human", {"reason": "Shopper asked"}, _ctx()
    )

    assert faq["confidence"] == 0.8
    assert handoff["handoff"] is True


async def test_tool_schemas_are_strict_and_complete() -> None:
    specs = tools.tool_specs()

    assert len(specs) == 10
    assert {spec.name for spec in specs} == set(tools._TOOLS)
    assert all(spec.input_schema["additionalProperties"] is False for spec in specs)


async def test_invalid_arguments_and_unknown_tool(monkeypatch: Any) -> None:
    _enabled(monkeypatch)

    with pytest.raises(tools.ToolError) as invalid:
        await tools.execute_tool("search_products", {"query": "x", "extra": True}, _ctx())
    assert invalid.value.code == "invalid_arguments"

    with pytest.raises(tools.ToolError) as unknown:
        await tools.execute_tool("mystery", {}, _ctx())
    assert unknown.value.code == "unknown_tool"


async def test_missing_service_token_is_explicit(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "agent_service_token", "")

    with pytest.raises(tools.ToolError) as caught:
        await tools.execute_tool("get_cart", {}, _ctx())

    assert caught.value.code == "missing_service_token"


@respx.mock
async def test_tool_maps_http_errors(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.get(f"{settings.cms_url}/api/store/agent/cart").mock(
        return_value=httpx.Response(404, json={"error": "missing"})
    )
    with pytest.raises(tools.ToolError) as not_found:
        await tools.execute_tool("get_cart", {}, _ctx())
    assert not_found.value.code == "not_found"

    respx.get(f"{settings.cms_url}/api/store/agent/cart").mock(
        return_value=httpx.Response(500, json={"error": "boom"})
    )
    with pytest.raises(tools.ToolError) as server:
        await tools.execute_tool("get_cart", {}, _ctx())
    assert server.value.retryable is True


@respx.mock
async def test_tool_maps_timeout_and_invalid_json(monkeypatch: Any) -> None:
    _enabled(monkeypatch)
    respx.get(f"{settings.cms_url}/api/store/agent/cart").mock(
        side_effect=httpx.TimeoutException("timeout")
    )
    with pytest.raises(tools.ToolError) as timeout:
        await tools.execute_tool("get_cart", {}, _ctx())
    assert timeout.value.code == "timeout"

    respx.get(f"{settings.cms_url}/api/store/agent/cart").mock(
        return_value=httpx.Response(200, content=b"not json")
    )
    with pytest.raises(tools.ToolError) as invalid:
        await tools.execute_tool("get_cart", {}, _ctx())
    assert invalid.value.code == "invalid_response"
