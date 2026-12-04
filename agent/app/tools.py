from typing import Any

import httpx

from app.config import settings


def _money(centavos: int) -> str:
    return f"PHP {centavos / 100:,.2f}"


async def search_products(query: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=settings.request_timeout_seconds) as client:
        response = await client.get(
            f"{settings.cms_url}/api/store/search",
            params={"q": query, "limit": 5},
        )
        response.raise_for_status()
        body = response.json()
    products = [
        {
            "title": doc.get("title"),
            "slug": doc.get("slug"),
            "price": _money(int(doc.get("priceCentavos") or 0)),
            "inStock": bool(doc.get("inStock")),
            "url": f"{settings.client_url}/product/{doc.get('slug')}",
        }
        for doc in body.get("docs", [])
    ]
    return {"type": "products", "products": products, "count": len(products)}


async def answer_faq(query: str) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=settings.request_timeout_seconds) as client:
        response = await client.post(
            f"{settings.cms_url}/api/store/rag",
            json={"query": query, "topK": 4},
        )
        response.raise_for_status()
        body = response.json()
    return {
        "type": "faq",
        "hits": body.get("hits", []),
        "confidence": float(body.get("confidence") or 0),
        "citation": body.get("citation"),
    }


async def get_order_status(order_number: str, token: str | None = None) -> dict[str, Any]:
    params = {"token": token} if token else {}
    async with httpx.AsyncClient(timeout=settings.request_timeout_seconds) as client:
        response = await client.get(
            f"{settings.cms_url}/api/store/orders/{order_number}",
            params=params,
        )
    if response.status_code != 200:
        return {"type": "order_status", "found": False}
    order = response.json().get("order", {})
    return {
        "type": "order_status",
        "found": True,
        "orderNumber": order.get("orderNumber"),
        "status": order.get("status"),
        "trackingNumber": order.get("trackingNumber"),
        "total": _money(int(order.get("totalCentavos") or 0)),
    }


async def create_checkout_link() -> dict[str, Any]:
    return {
        "type": "checkout",
        "url": f"{settings.client_url}/checkout",
        "note": "Your bag is on the storefront. Open checkout when you are ready.",
    }
