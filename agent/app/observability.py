from __future__ import annotations

import base64
import json
import logging
import secrets
from collections.abc import Callable, Coroutine, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

import sentry_sdk
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace import Span, Status, StatusCode
from sentry_sdk.integrations.fastapi import FastApiIntegration
from sentry_sdk.integrations.starlette import StarletteIntegration
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings, settings

logger = logging.getLogger(__name__)

_trace_id: ContextVar[str] = ContextVar("trace_id", default="")
_tracing_provider: TracerProvider | None = None
_sentry_enabled = False
_configured = False

_SENSITIVE_HEADERS = {
    "authorization",
    "cookie",
    "set-cookie",
    "x-agent-token",
    "x-eval-token",
    "x-api-key",
    "x-turnstile-token",
}


def _is_hex(value: str, length: int) -> bool:
    allowed = "0123456789abcdefABCDEF"
    return len(value) == length and all(character in allowed for character in value)


def trace_id_from_traceparent(value: str | None) -> str | None:
    """Return the 32-hex trace id from a W3C traceparent, or None."""
    if not value:
        return None
    parts = value.strip().split("-")
    if len(parts) != 4:
        return None
    version, trace_id, span_id, flags = parts
    if not (
        _is_hex(version, 2)
        and _is_hex(trace_id, 32)
        and _is_hex(span_id, 16)
        and _is_hex(flags, 2)
    ):
        return None
    if set(trace_id) == {"0"} or set(span_id) == {"0"}:
        return None
    return trace_id.lower()


def _otel_trace_id() -> str:
    context = trace.get_current_span().get_span_context()
    return format(context.trace_id, "032x") if context.is_valid else ""


def current_trace_id() -> str:
    value = _trace_id.get()
    return value or _otel_trace_id()


def _request_trace_id(headers: Headers) -> str:
    from_traceparent = trace_id_from_traceparent(headers.get("traceparent"))
    if from_traceparent:
        return from_traceparent
    otel_id = _otel_trace_id()
    if otel_id:
        return otel_id
    header = headers.get("x-trace-id")
    if header and _is_hex(header.strip(), 32):
        return header.strip().lower()
    return secrets.token_hex(16)


def _annotate_span(trace_id: str, client_trace_id: str | None) -> None:
    current = trace.get_current_span()
    if current.is_recording():
        current.set_attribute("langfuse.trace.metadata.app_trace_id", trace_id)
        if client_trace_id and client_trace_id.strip().lower() != trace_id:
            current.set_attribute(
                "langfuse.trace.metadata.client_trace_id", client_trace_id.strip()
            )
    if _sentry_enabled:
        sentry_sdk.set_tag("trace_id", trace_id)


class TraceIdMiddleware:
    """Pure ASGI middleware so SSE streams are not buffered or broken."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        trace_id = _request_trace_id(headers)
        token = _trace_id.set(trace_id)
        scope.setdefault("state", {})["trace_id"] = trace_id
        _annotate_span(trace_id, headers.get("x-trace-id"))

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["x-trace-id"] = trace_id
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            _trace_id.reset(token)


def _set_attributes(span: Span, attributes: Mapping[str, Any]) -> None:
    for key, value in attributes.items():
        if value is not None:
            span.set_attribute(key, value)


@contextmanager
def span(name: str, attributes: Mapping[str, Any] | None = None) -> Iterator[Span]:
    tracer = trace.get_tracer("dionola.agent")
    with tracer.start_as_current_span(name) as current:
        _set_attributes(current, attributes or {})
        try:
            yield current
        except Exception as error:
            current.record_exception(error)
            current.set_status(Status(StatusCode.ERROR, str(error)))
            raise


def _model_name() -> str:
    return (
        settings.bedrock_model_id
        or settings.azure_openai_deployment
        or settings.vertex_model
        or settings.openai_model
    )


def _state_attributes(state: Mapping[str, Any]) -> dict[str, Any]:
    identity = state.get("identity") or {}
    channel = str(identity.get("channel") or "web")
    user = str(identity.get("user_id") or "anonymous")
    return {
        "langfuse.trace.name": "dionola.agent.chat",
        "langfuse.session.id": f"{channel}:{user}",
        "langfuse.user.id": user,
        "langfuse.environment": settings.app_env,
        "langfuse.release": settings.app_version,
        "langfuse.trace.tags": ["agent", f"channel:{channel}"],
        "langfuse.trace.metadata.app_trace_id": current_trace_id(),
        "app.channel": channel,
    }


def _apply_usage(span: Span, result: Mapping[str, Any]) -> None:
    input_tokens = int(result.get("input_tokens") or 0)
    output_tokens = int(result.get("output_tokens") or 0)
    if not input_tokens and not output_tokens:
        return
    cost = (
        input_tokens / 1_000_000 * settings.input_usd_per_million
        + output_tokens / 1_000_000 * settings.output_usd_per_million
    )
    span.set_attribute("gen_ai.usage.input_tokens", input_tokens)
    span.set_attribute("gen_ai.usage.output_tokens", output_tokens)
    span.set_attribute(
        "langfuse.observation.usage_details",
        json.dumps(
            {
                "input": input_tokens,
                "output": output_tokens,
                "total": input_tokens + output_tokens,
            }
        ),
    )
    span.set_attribute(
        "langfuse.observation.cost_details", json.dumps({"total": round(cost, 8)})
    )


def _apply_generation(span: Span) -> None:
    model = _model_name()
    span.set_attribute("langfuse.observation.type", "generation")
    span.set_attribute("gen_ai.operation.name", "chat")
    span.set_attribute("gen_ai.system", settings.llm_provider)
    span.set_attribute("gen_ai.request.model", model)
    span.set_attribute("langfuse.observation.model.name", model)


def _apply_tools(span: Span, result: Mapping[str, Any]) -> None:
    span.set_attribute("langfuse.observation.type", "tool")
    names = [
        str(item.get("tool"))
        for item in result.get("tool_results") or []
        if item.get("tool")
    ]
    if names:
        span.set_attribute("gen_ai.tool.name", ",".join(names))


def _apply_result(span: Span, name: str, result: Mapping[str, Any]) -> None:
    _apply_usage(span, result)
    if name == "agent.turn":
        _apply_generation(span)
    elif name == "agent.tools":
        _apply_tools(span, result)
    if "handoff" in result:
        span.set_attribute("app.handoff", bool(result.get("handoff")))
    if result.get("blocked"):
        span.set_attribute("app.blocked", True)


def traced_node(
    name: str, function: Callable[..., Coroutine[Any, Any, dict[str, Any]]]
) -> Any:
    async def wrapped(state: Mapping[str, Any]) -> dict[str, Any]:
        with span(name, _state_attributes(state)) as current:
            result = await function(state)
            _apply_result(current, name, result)
            return result

    return wrapped


def _langfuse_endpoint(config: Settings) -> str:
    endpoint = config.otel_exporter_otlp_endpoint or (
        f"{config.langfuse_host.rstrip('/')}/api/public/otel/v1/traces"
    )
    return endpoint.strip()


def _langfuse_headers(config: Settings) -> dict[str, str]:
    credentials = base64.b64encode(
        f"{config.langfuse_public_key}:{config.langfuse_secret_key}".encode()
    ).decode()
    return {
        "Authorization": f"Basic {credentials}",
        "x-langfuse-ingestion-version": "4",
    }


def init_sentry(config: Settings | None = None) -> bool:
    global _sentry_enabled
    config = config or settings
    if not config.sentry_dsn:
        return False
    if _sentry_enabled:
        return True
    sentry_sdk.init(
        dsn=config.sentry_dsn,
        environment=config.app_env,
        release=config.app_version,
        traces_sample_rate=max(0.0, min(1.0, config.sentry_traces_sample_rate)),
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
        },
        max_request_body_size="never",
        integrations=[StarletteIntegration(), FastApiIntegration()],
        before_send=_scrub_event,
    )
    _sentry_enabled = True
    logger.info("sentry enabled", extra={"environment": config.app_env})
    return True


def _build_provider(config: Settings, exporter: SpanExporter) -> TracerProvider:
    provider = TracerProvider(
        resource=Resource.create(
            {
                "service.name": "dionola-agent",
                "service.version": config.app_version,
                "deployment.environment": config.app_env,
            }
        ),
        sampler=ParentBased(
            TraceIdRatioBased(max(0.0, min(1.0, config.otel_traces_sample_rate)))
        ),
    )
    provider.add_span_processor(BatchSpanProcessor(exporter))
    return provider


def init_tracing(config: Settings | None = None) -> bool:
    global _tracing_provider
    config = config or settings
    if _tracing_provider is not None:
        return True
    if not config.langfuse_public_key or not config.langfuse_secret_key:
        return False
    provider = _build_provider(
        config,
        OTLPSpanExporter(
            endpoint=_langfuse_endpoint(config),
            headers=_langfuse_headers(config),
            timeout=10,
        ),
    )
    trace.set_tracer_provider(provider)
    _tracing_provider = provider
    logger.info("langfuse tracing enabled", extra={"endpoint": _langfuse_endpoint(config)})
    return True


def configure_observability(app: Any, config: Settings | None = None) -> dict[str, Any]:
    global _configured
    sentry = init_sentry(config)
    tracing = init_tracing(config)
    if not _configured:
        app.add_middleware(TraceIdMiddleware)
        if tracing:
            FastAPIInstrumentor.instrument_app(app, excluded_urls="health")
            HTTPXClientInstrumentor().instrument()  # type: ignore[no-untyped-call]
        _configured = True
    return {"tracing": tracing, "sentry": sentry}


def flush_traces() -> None:
    if _tracing_provider is not None:
        _tracing_provider.force_flush(timeout_millis=2000)


def shutdown_observability() -> None:
    global _tracing_provider, _sentry_enabled, _configured
    if _tracing_provider is not None:
        _tracing_provider.force_flush(timeout_millis=2000)
        _tracing_provider.shutdown()
        _tracing_provider = None
    if _sentry_enabled:
        sentry_sdk.flush(timeout=2)
    _sentry_enabled = False
    _configured = False


def observability_status() -> dict[str, Any]:
    return {
        "tracing": _tracing_provider is not None,
        "sentry": _sentry_enabled,
        "environment": settings.app_env,
        "release": settings.app_version,
    }


def capture_exception(error: BaseException, **tags: str) -> None:
    if not _sentry_enabled:
        return
    with sentry_sdk.new_scope() as scope:
        for key, value in tags.items():
            scope.set_tag(key, value)
        scope.set_tag("trace_id", current_trace_id())
        sentry_sdk.capture_exception(error)


def _scrub_headers(headers: Any) -> None:
    if not isinstance(headers, dict):
        return
    for key in list(headers):
        if str(key).lower() in _SENSITIVE_HEADERS:
            headers[key] = "[Filtered]"


def _scrub_event(event: Any, hint: Any) -> Any:
    del hint
    if not isinstance(event, dict):
        return event
    request = event.get("request")
    if isinstance(request, dict):
        request.pop("data", None)
        request.pop("cookies", None)
        _scrub_headers(request.get("headers"))
    return event


def reset_observability_for_tests() -> None:
    global _tracing_provider, _sentry_enabled, _configured
    _tracing_provider = None
    _sentry_enabled = False
    _configured = False
    _trace_id.set("")
