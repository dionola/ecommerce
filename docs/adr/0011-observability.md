# ADR 0011 — OpenTelemetry to Langfuse, Sentry for errors

**Status:** accepted; implemented in Phase 8
**Date:** 6 December 2026

## Context

Langfuse is declared in the agent dependencies and config but never called (`agent/app/config.py`,
`agent/pyproject.toml`). Sentry is planned but absent. The multi-cloud comparison needs the
same observability lens on every target, not four different dashboards.

## Decision

- Instrument each chat turn with OpenTelemetry spans: model/provider, prompt version, input
  and output tokens, estimated ₱ cost, latency, tool calls, retrieval ids and trace id.
- Export to Langfuse Cloud (Hobby: 50k units/month, 30 days, 2 users) from every target.
- Use Sentry's free Developer plan for exceptions in the storefront, CMS and agent. Attach
  the trace id to failures so a user-facing error can be followed into the trace.
- Redact PII (email, phone, address, message bodies where not needed) before export.
- Keep platform basics only: CloudWatch with three alarms + DLQ alarm on AWS, App Insights on
  Azure, Cloud Logging on GCP. Do not build custom dashboards in the lean target.

## Implementation (Phase 8, verified 6 December 2026)

- **Native OpenTelemetry, not the Langfuse SDK.** The agent uses
  `opentelemetry-sdk` + `opentelemetry-exporter-otlp-proto-http`, with
  `BatchSpanProcessor`. This removes the stale `langfuse>=2.57` v2 SDK and avoids a second
  tracing abstraction. Traces go to
  `<LANGFUSE_HOST>/api/public/otel/v1/traces` with Basic auth and
  `x-langfuse-ingestion-version: 4`.
- **Span structure:** `agent.guardrail`, `agent.turn` (type `generation`), `agent.tools` (type
  `tool`) and `agent.verifier`. Attributes include `langfuse.session.id`, `langfuse.user.id`,
  `langfuse.trace.name`, `langfuse.environment`, `langfuse.release`,
  `gen_ai.request.model`, token usage and cost details. Message bodies, emails, addresses and
  card data are never added to spans.
- **Trace propagation:** the browser and CMS generate a W3C `traceparent`; the agent also
  accepts `x-trace-id` and always returns `x-trace-id`. A pure ASGI middleware keeps SSE
  streaming intact and attaches the trace id to the OTel span and the Sentry scope.
- **Sentry:** `sentry-sdk[fastapi]` 3.x in the agent, `@sentry/nextjs` 11.x in the CMS and
  `@sentry/react` 11.x in the storefront. `data_collection.user_info` is false, request
  bodies/cookies are disabled, and a `before_send` hook scrubs auth/cookie/agent/eval tokens.
- **Sampling:** `OTEL_TRACES_SAMPLE_RATE` (default 1.0 for the demo) and
  `SENTRY_TRACES_SAMPLE_RATE` (default 0.1). Empty Langfuse keys or Sentry DSN means no-op;
  CI and local tests never call a cloud endpoint.
- **Alarms:** Lambda errors, throttles, p95 duration above 20 seconds and the webhook DLQ.
- **Verified plans:** Langfuse Hobby is free with 50k units/month, 30 days of data access and
  2 users. Sentry's free Developer plan includes 50k errors and 5M spans/month (plus 5GB logs
  and 5GB application metrics). Both were checked on 6 December 2026.

## Alternatives considered

- **Langfuse only.** Good for LLM traces, weak for frontend/CMS exceptions.
- **Sentry only.** Good for errors, not token/cost/retrieval traces.
- **Self-hosted Langfuse.** More control, but another service to run and pay for.
- **Cloud-native tracing only.** Makes the cross-target comparison harder.

## Consequences

- Langfuse's Hobby unit limit is a real cap: one agent turn can produce several units (trace,
  generations, tool spans). Sample or trim spans if the demo exceeds it.
- The native OTel exporter is now the supported path; the old `langfuse>=2.57` SDK line is
  removed. Langfuse's Hobby cap is still a real limit if sampling is turned off.
- Trace ids become part of the error contract and the demo script.
