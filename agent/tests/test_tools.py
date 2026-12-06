import httpx
import pytest
import respx

from app import tools
from app.config import settings


@respx.mock
async def test_search_products_maps_money_and_links() -> None:
    respx.get(f"{settings.cms_url}/api/store/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "docs": [
                    {
                        "title": "Jute Basket",
                        "slug": "jute-basket",
                        "priceCentavos": 125000,
                        "inStock": True,
                    },
                    {
                        "title": "Sold Out",
                        "slug": "sold-out",
                        "priceCentavos": 5000,
                        "inStock": False,
                    },
                ]
            },
        )
    )

    result = await tools.search_products("basket")

    assert result["type"] == "products"
    assert result["count"] == 2
    assert result["products"][0] == {
        "title": "Jute Basket",
        "slug": "jute-basket",
        "price": "PHP 1,250.00",
        "inStock": True,
        "url": f"{settings.client_url}/product/jute-basket",
    }
    assert result["products"][1]["inStock"] is False


@respx.mock
async def test_search_products_handles_empty_results() -> None:
    respx.get(f"{settings.cms_url}/api/store/search").mock(
        return_value=httpx.Response(200, json={"docs": []})
    )

    result = await tools.search_products("nothing")

    assert result == {"type": "products", "products": [], "count": 0}


@respx.mock
async def test_answer_faq_returns_hits_and_confidence() -> None:
    respx.post(f"{settings.cms_url}/api/store/rag").mock(
        return_value=httpx.Response(
            200,
            json={
                "hits": [{"title": "Delivery", "text": "Two to five days."}],
                "confidence": 0.82,
                "citation": "https://example.test/delivery",
            },
        )
    )

    result = await tools.answer_faq("How long is delivery?")

    assert result["type"] == "faq"
    assert result["confidence"] == 0.82
    assert result["hits"][0]["title"] == "Delivery"
    assert result["citation"] == "https://example.test/delivery"


@respx.mock
async def test_get_order_status_found_passes_the_token() -> None:
    route = respx.get(
        f"{settings.cms_url}/api/store/orders/TDH-20261204-ABCD"
    ).mock(
        return_value=httpx.Response(
            200,
            json={
                "order": {
                    "orderNumber": "TDH-20261204-ABCD",
                    "status": "shipped",
                    "trackingNumber": "TRACK-1",
                    "totalCentavos": 199900,
                }
            },
        )
    )

    result = await tools.get_order_status("TDH-20261204-ABCD", "signed-token")

    assert result["found"] is True
    assert result["status"] == "shipped"
    assert result["total"] == "PHP 1,999.00"
    assert route.calls[0].request.url.params["token"] == "signed-token"


@respx.mock
async def test_get_order_status_not_found_returns_false() -> None:
    respx.get(f"{settings.cms_url}/api/store/orders/TDH-20261204-NOPE").mock(
        return_value=httpx.Response(404, json={"error": "not found"})
    )

    result = await tools.get_order_status("TDH-20261204-NOPE")

    assert result == {"type": "order_status", "found": False}


@respx.mock
async def test_get_order_status_treats_non_200_as_not_found() -> None:
    respx.get(f"{settings.cms_url}/api/store/orders/TDH-20261204-FAIL").mock(
        return_value=httpx.Response(500, json={"error": "boom"})
    )

    result = await tools.get_order_status("TDH-20261204-FAIL")

    assert result == {"type": "order_status", "found": False}


@respx.mock
async def test_search_products_surfaces_server_errors() -> None:
    respx.get(f"{settings.cms_url}/api/store/search").mock(
        return_value=httpx.Response(500, json={"error": "boom"})
    )

    with pytest.raises(httpx.HTTPStatusError):
        await tools.search_products("basket")


async def test_create_checkout_link_is_a_stub_with_the_storefront_url() -> None:
    result = await tools.create_checkout_link()

    assert result["type"] == "checkout"
    assert result["url"] == f"{settings.client_url}/checkout"
    assert "note" in result
