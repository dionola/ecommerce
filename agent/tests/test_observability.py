from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import observability
from app.config import Settings
from app.observability import (
    TraceIdMiddleware,
    current_trace_id,
    span,
    trace_id_from_traceparent,
    traced_node,
)


@pytest.fixture(autouse=True)
def fresh_observability() -> Any:
    observability.reset_observability_for_tests()
    yield
    observability.reset_observability_for_tests()


def _probe_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(TraceIdMiddleware)

    @app.get("/probe")
    def probe() -> dict[str, str]:
        return {"trace_id": current_trace_id()}

    return app


def test_traceparent_parsing_and_rejection() -> None:
    trace = "4bf92f3577b34da6a3ce929d0e0e4736"
    span_id = "00f067aa0ba902b7"
    assert trace_id_from_traceparent(f"00-{trace}-{span_id}-01") == trace
    assert trace_id_from_traceparent(f"00-{trace}-{span_id}-01".upper()) == trace
    assert trace_id_from_traceparent(f"00-{'0' * 32}-{span_id}-01") is None
    assert trace_id_from_traceparent(f"00-{trace}-{'0' * 16}-01") is None
    assert trace_id_from_traceparent("not-a-traceparent") is None
    assert trace_id_from_traceparent(None) is None


def test_trace_middleware_uses_traceparent_and_returns_header() -> None:
    trace = "4bf92f3577b34da6a3ce929d0e0e4736"
    span_id = "00f067aa0ba902b7"

    response = TestClient(_probe_app()).get(
        "/probe", headers={"traceparent": f"00-{trace}-{span_id}-01"}
    )

    assert response.status_code == 200
    assert response.headers["x-trace-id"] == trace
    assert response.json()["trace_id"] == trace


def test_trace_middleware_uses_x_trace_id_and_generates_one() -> None:
    trace = "a" * 32
    client = TestClient(_probe_app())

    assert client.get("/probe", headers={"x-trace-id": trace}).json()["trace_id"] == trace

    generated = client.get("/probe")
    assert len(generated.headers["x-trace-id"]) == 32
    assert generated.json()["trace_id"] == generated.headers["x-trace-id"]


def test_trace_middleware_sets_a_sentry_tag_when_enabled(monkeypatch: Any) -> None:
    tags: list[tuple[str, str]] = []
    monkeypatch.setattr(observability, "_sentry_enabled", True)
    monkeypatch.setattr(
        observability.sentry_sdk, "set_tag", lambda key, value: tags.append((key, value))
    )

    response = TestClient(_probe_app()).get("/probe", headers={"x-trace-id": "b" * 32})

    assert response.status_code == 200
    assert ("trace_id", "b" * 32) in tags


def test_observability_is_disabled_without_keys() -> None:
    config = Settings(_env_file=None, langfuse_public_key="", sentry_dsn="")

    assert observability.init_sentry(config) is False
    assert observability.init_tracing(config) is False
    assert observability.observability_status()["tracing"] is False
    observability.flush_traces()
    observability.shutdown_observability()
    assert observability.observability_status()["sentry"] is False


def test_init_sentry_with_a_dsn_is_idempotent(monkeypatch: Any) -> None:
    calls: dict[str, Any] = {}
    monkeypatch.setattr(
        observability.sentry_sdk, "init", lambda **kwargs: calls.update(kwargs)
    )
    config = Settings(
        _env_file=None,
        sentry_dsn="https://public@example.com/1",
        sentry_traces_sample_rate=0.5,
        app_env="test",
        app_version="9.9.9",
    )

    assert observability.init_sentry(config) is True
    assert observability.init_sentry(config) is True
    assert calls["dsn"] == "https://public@example.com/1"
    assert calls["environment"] == "test"
    assert calls["traces_sample_rate"] == 0.5
    assert calls["data_collection"]["user_info"] is False
    assert observability.observability_status()["sentry"] is True
    observability.shutdown_observability()


def test_configure_observability_without_keys_adds_middleware() -> None:
    app = FastAPI()

    @app.get("/hello")
    def hello() -> dict[str, str]:
        return {"ok": "yes"}

    status = observability.configure_observability(
        app, Settings(_env_file=None, langfuse_public_key="", sentry_dsn="")
    )

    assert status == {"tracing": False, "sentry": False}
    with TestClient(app) as client:
        response = client.get("/hello")
    assert response.headers["x-trace-id"]


def test_configure_observability_instruments_when_tracing_is_on(monkeypatch: Any) -> None:
    calls: list[str] = []
    monkeypatch.setattr(observability, "init_tracing", lambda config: True)
    monkeypatch.setattr(
        observability.FastAPIInstrumentor,
        "instrument_app",
        lambda app, **kwargs: calls.append("fastapi"),
    )
    monkeypatch.setattr(
        observability.HTTPXClientInstrumentor,
        "instrument",
        lambda self: calls.append("httpx"),
    )

    status = observability.configure_observability(FastAPI(), Settings(_env_file=None))

    assert status == {"tracing": True, "sentry": False}
    assert calls == ["fastapi", "httpx"]


def test_langfuse_endpoint_and_headers() -> None:
    config = Settings(
        _env_file=None,
        langfuse_public_key="pk-lf-test",
        langfuse_secret_key="sk-lf-test",
        langfuse_host="https://cloud.langfuse.com/",
    )

    assert observability._langfuse_endpoint(config) == (
        "https://cloud.langfuse.com/api/public/otel/v1/traces"
    )
    assert observability._langfuse_endpoint(
        Settings(
            _env_file=None,
            otel_exporter_otlp_endpoint="http://collector:4318/v1/traces",
        )
    ) == "http://collector:4318/v1/traces"
    headers = observability._langfuse_headers(config)
    assert headers["Authorization"].startswith("Basic ")
    assert headers["x-langfuse-ingestion-version"] == "4"


def test_tracer_provider_builds_and_exports_a_span() -> None:
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    exporter = InMemorySpanExporter()
    provider = observability._build_provider(
        Settings(_env_file=None, app_env="test", app_version="9.9.9"), exporter
    )
    tracer = provider.get_tracer("test")
    with tracer.start_as_current_span("probe"):
        pass
    provider.force_flush()

    spans = exporter.get_finished_spans()
    assert len(spans) == 1
    assert spans[0].resource.attributes["service.name"] == "dionola-agent"
    assert spans[0].resource.attributes["service.version"] == "9.9.9"
    provider.shutdown()


def test_span_and_traced_node_noop_without_a_provider() -> None:
    with span("test.span", {"app.test": True}) as current:
        assert current is not None

    async def node(state: dict[str, Any]) -> dict[str, Any]:
        assert state["identity"]["user_id"] in {"user-1", "user-2"}
        return {
            "input_tokens": 10,
            "output_tokens": 5,
            "tool_results": [{"tool": "search_products"}],
            "handoff": False,
            "blocked": False,
        }

    import asyncio

    result = asyncio.run(
        traced_node("agent.tools", node)(
            {"identity": {"channel": "web", "user_id": "user-1"}}
        )
    )
    assert result["input_tokens"] == 10

    generation = asyncio.run(
        traced_node("agent.turn", node)(
            {"identity": {"channel": "eval", "user_id": "user-2"}}
        )
    )
    assert generation["output_tokens"] == 5


def test_scrub_event_removes_bodies_cookies_and_sensitive_headers() -> None:
    event = {
        "request": {
            "data": {"message": "secret"},
            "cookies": {"session": "secret"},
            "headers": {
                "Authorization": "Bearer secret",
                "Cookie": "session=secret",
                "X-Agent-Token": "secret",
                "User-Agent": "pytest",
            },
        }
    }

    scrubbed = observability._scrub_event(event, {})

    assert "data" not in scrubbed["request"]
    assert "cookies" not in scrubbed["request"]
    assert scrubbed["request"]["headers"]["Authorization"] == "[Filtered]"
    assert scrubbed["request"]["headers"]["Cookie"] == "[Filtered]"
    assert scrubbed["request"]["headers"]["X-Agent-Token"] == "[Filtered]"
    assert scrubbed["request"]["headers"]["User-Agent"] == "pytest"
    assert observability._scrub_event("not-a-dict", {}) == "not-a-dict"


def test_capture_exception_is_a_noop_without_sentry() -> None:
    observability.capture_exception(RuntimeError("boom"), source="test")
