# ADR 0011 — OpenTelemetry to Langfuse, Sentry for errors

**Status:** accepted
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

## Alternatives considered

- **Langfuse only.** Good for LLM traces, weak for frontend/CMS exceptions.
- **Sentry only.** Good for errors, not token/cost/retrieval traces.
- **Self-hosted Langfuse.** More control, but another service to run and pay for.
- **Cloud-native tracing only.** Makes the cross-target comparison harder.

## Consequences

- Langfuse's Hobby unit limit is a real cap: one agent turn can produce several units (trace,
  generations, tool spans). Sample or trim spans if the demo exceeds it.
- The Langfuse SDK/OTel exporter choice must be verified before implementation; the declared
  `langfuse>=2.57` is the older SDK line.
- Trace ids become part of the error contract and the demo script.
