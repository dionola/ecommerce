import base64
import hashlib
import hmac
import json
import time
from typing import ClassVar

import httpx
from app.agent import AgentResult
from app.config import Settings
from app.handler import run_turn
from app.identity import verify_agent_identity
from app.tools import ToolContext, ToolError, execute_tool


def _settings(**overrides):
    values = {
        "cms_url": "https://cms.example.com",
        "client_url": "https://shop.example.com",
        "agent_service_token": "tok",
        "agent_identity_secret": "sekret",
    }
    values.update(overrides)
    return Settings(**values)


def _ctx(settings, handler, customer_id=None):
    return ToolContext(
        settings=settings,
        channel="web",
        user_id="session-1",
        customer_id=customer_id,
        client_factory=lambda timeout=None: httpx.Client(
            transport=httpx.MockTransport(handler), timeout=timeout
        ),
    )


def _token(secret="sekret", sub="42", exp=None):
    payload = {"sub": sub, "exp": exp or int(time.time()) + 600}
    payload_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    sig = hmac.new(secret.encode(), payload_b64.encode(), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode().rstrip("=")
    return f"{payload_b64}.{sig_b64}"


class FakeRunner:
    def __init__(self, result):
        self.result = result
        self.seen_ctx = None

    def run(self, ctx, history, message):
        self.seen_ctx = ctx
        return self.result


def test_search_products_maps_prices_and_requires_token_header():
    seen = {}

    def handler(request):
        seen["token"] = request.headers.get("x-agent-token")
        seen["path"] = request.url.path
        return httpx.Response(
            200,
            json={
                "docs": [
                    {
                        "id": 7,
                        "title": "Basahan",
                        "slug": "basahan",
                        "priceCentavos": 15000,
                        "inStock": True,
                    }
                ]
            },
        )

    ctx = _ctx(_settings(), handler)
    out = execute_tool("search_products", {"query": "basahan"}, ctx)
    assert seen["token"] == "tok"
    assert seen["path"] == "/api/store/search"
    assert out["products"][0]["price"] == "PHP 150.00"
    assert out["products"][0]["url"].endswith("/product/basahan")


def test_invalid_tool_arguments_rejected():
    ctx = _ctx(_settings(), lambda r: httpx.Response(200, json={}))
    try:
        execute_tool("search_products", {"query": "x", "bogus": 1}, ctx)
        raise AssertionError("expected ToolError")
    except ToolError as error:
        assert error.code == "invalid_arguments"


def test_order_status_requires_verified_customer():
    out = execute_tool(
        "get_order_status", {"order_number": "TDH-20261211-ABCD"}, _ctx(_settings(), None)
    )
    assert out["reason"] == "sign_in_required"


def test_identity_token_round_trip_and_expiry():
    assert verify_agent_identity(_token(), "sekret") == 42
    assert verify_agent_identity(_token(secret="wrong"), "sekret") is None
    assert verify_agent_identity(_token(exp=int(time.time()) - 5), "sekret") is None


def test_handler_uses_token_customer_not_body():
    runner = FakeRunner(AgentResult(answer="ok"))
    events, payload = run_turn(
        {"message": "where is my order", "userId": "s1", "customerId": 999},
        {"headers": {"x-agent-identity": _token()}},
        _settings(),
        runner=runner,
    )
    assert runner.seen_ctx.customer_id == 42
    assert payload["answer"] == "ok"
    assert events[-1]["type"] == "done"


def test_handler_blocks_unverified_price_claim():
    runner = FakeRunner(
        AgentResult(
            answer="This one is PHP 999.00 today.",
            tool_results=[{"tool": "search_products", "result": {"priceCentavos": 15000}}],
        )
    )
    _, payload = run_turn({"message": "price?"}, {}, _settings(), runner=runner)
    assert "couldn’t verify" in payload["answer"]
    assert payload["handoff"] is True


def test_handler_emits_guardrail_block_without_model():
    runner = FakeRunner(AgentResult(answer="should not run"))
    _, payload = run_turn(
        {"message": "my card is 4111 1111 1111 1111"}, {}, _settings(), runner=runner
    )
    assert runner.seen_ctx is None
    assert payload["blocked"] is True


def test_handler_passes_usage_through_for_edge_budget():
    from app.agent import _usage_from

    class Metrics:
        accumulated_usage: ClassVar[dict[str, int]] = {"inputTokens": 120, "outputTokens": 30}

    class Result:
        metrics = Metrics()

    assert _usage_from(Result()) == {"input_tokens": 120, "output_tokens": 30}
    assert _usage_from(object()) is None

    runner = FakeRunner(
        AgentResult(answer="ok", usage={"input_tokens": 10, "output_tokens": 5})
    )
    _, payload = run_turn({"message": "hi"}, {}, _settings(), runner=runner)
    assert payload["usage"] == {"input_tokens": 10, "output_tokens": 5}


def test_handler_stream_fallback_returns_ndjson_iterable(monkeypatch):
    monkeypatch.setenv("STRANDS_USE_MOCK", "true")
    from app.handler import lambda_handler

    class BrokenStream:
        def write(self, data):
            raise RuntimeError("writer API mismatch")

    class Context:
        response_stream = BrokenStream()

    out = lambda_handler({"message": "hello", "channel": "web", "userId": "s1"}, Context())
    lines = [json.loads(chunk.decode()) for chunk in out]
    assert lines[-1]["type"] == "done"
    assert lines[-1]["answer"]


def test_handler_citations_precede_answer():
    runner = FakeRunner(
        AgentResult(
            answer="Shipping is flat rate.",
            citations=[{"title": "Shipping", "url": "/policies/shipping"}],
        )
    )
    events, payload = run_turn(
        {"message": "shipping?"}, {}, _settings(), runner=runner
    )
    assert events[0]["type"] == "citations"
    assert payload["citations"][0]["title"] == "Shipping"
