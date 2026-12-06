from app.verifier import verify_answer


def _tools() -> list[dict[str, object]]:
    return [
        {
            "tool": "search_products",
            "result": {
                "type": "products",
                "products": [
                    {"price": "PHP 1,250.00", "priceCentavos": 125000, "inStock": True},
                    {"price": "PHP 300.50", "priceCentavos": 30050, "inStock": False},
                ],
            },
        }
    ]


def test_prices_and_stock_must_come_from_tool_results() -> None:
    assert verify_answer("The basket is PHP 1,250.00 and in stock.", _tools()) is None
    assert "not in a tool result" in (
        verify_answer("It costs PHP 9,999.00.", _tools()) or ""
    )
    assert verify_answer("The mug is out of stock.", _tools()) is None
    assert "out of stock" in (
        verify_answer("Everything is out of stock.", [{"result": {"inStock": True}}]) or ""
    )


def test_answer_without_prices_or_stock_is_allowed() -> None:
    assert verify_answer("Hello! How can I help?", []) is None
    assert verify_answer("I can connect you to a human.", []) is None


def test_centavo_fields_and_missing_tools() -> None:
    assert verify_answer("Total is PHP 1,250.00", [{"totalCentavos": 125000}]) is None
    assert "not in a tool result" in (verify_answer("PHP 10.00", []) or "")
