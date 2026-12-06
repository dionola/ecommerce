# Observability: OpenTelemetry, Langfuse and Sentry

**Status:** implemented in Phase 8. The SDKs and configuration are wired; a real Langfuse or
Sentry project has not been connected in this checkout, so the cloud calls are untested.

## What it is

Three signals with one correlation id:

- **Langfuse** receives OpenTelemetry traces for the agent: model, provider, tokens, estimated
  cost, latency, tool calls, retrieval and session.
- **Sentry** receives exceptions from the agent, the CMS (Next.js server, edge and browser) and
  the storefront. The trace id is attached as a tag.
- **Platform alarms** stay minimal: Lambda errors, throttles, p95 duration and the webhook DLQ.

```text
browser / CMS
  └─ traceparent + x-trace-id
       └─ agent (FastAPI + OTel)
            ├─ agent.guardrail
            ├─ agent.turn   (generation: model, tokens, cost)
            ├─ agent.tools  (tool: names)
            └─ agent.verifier
                 ├─ OTLP/HTTP → Langfuse
                 └─ exceptions → Sentry
```

Files: `agent/app/observability.py`, `agent/app/main.py`, `agent/app/graph.py`,
`cms/src/instrumentation.ts`, `cms/src/sentry.*.config.ts`, `cms/src/lib/trace.ts`,
`client/src/lib/sentry.ts`, `client/src/lib/trace.ts`, `infra/lib/agent-stack.ts`.

## Why it is used here

- A public support assistant is non-deterministic and spends money per turn. A trace shows the
  model, token count, cost, latency, tool calls and session in one place.
- The agent, CMS and storefront fail in different ways. One error tool with the same trace id
  beats three unrelated log files.
- The cross-target comparison needs the same observability lens on AWS, Azure and GCP.
- A lean demo cannot afford a custom dashboard stack. Free tiers plus the platform's native
  alarms are enough.

## Configuration

### Agent (`agent/.env`)

| Variable | Meaning |
| --- | --- |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_HOST` | OTLP endpoint and Basic auth. Empty keys disable tracing. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional override; defaults to `<LANGFUSE_HOST>/api/public/otel/v1/traces`. |
| `OTEL_TRACES_SAMPLE_RATE` | 0–1; default 1.0 for the demo. |
| `SENTRY_DSN`, `SENTRY_TRACES_SAMPLE_RATE` | Empty DSN disables Sentry. |
| `APP_ENV`, `APP_VERSION` | Sentry environment/release and Langfuse environment/release. |

### CMS (`cms/.env`)

| Variable | Meaning |
| --- | --- |
| `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | Server/edge and browser projects. |
| `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` | Release context and sampling. |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | Optional source-map upload; never commit the token. |

### Storefront (`client/.env`)

| Variable | Meaning |
| --- | --- |
| `VITE_SENTRY_DSN` | Empty disables browser error reporting. |
| `VITE_SENTRY_ENVIRONMENT`, `VITE_SENTRY_TRACES_SAMPLE_RATE` | Release context and sampling. |

When the keys are empty, every provider is a no-op. CI never contacts Langfuse or Sentry.

## Trace ids

- The storefront and the CMS generate a W3C `traceparent`:
  `00-<32 hex trace id>-<16 hex span id>-01`.
- The agent accepts `traceparent` first, then a 32-hex `x-trace-id`, then the OTel trace id,
  then generates one. It always returns `x-trace-id`.
- The agent middleware is pure ASGI, not `BaseHTTPMiddleware`, so SSE responses are not
  buffered or closed early.
- Sentry gets `trace_id` as a tag; Langfuse gets it as
  `langfuse.trace.metadata.app_trace_id`. A client-supplied `x-trace-id` that differs from the
  OTel trace id is stored as `langfuse.trace.metadata.client_trace_id`.

## Langfuse attributes

The agent uses the `langfuse.*` namespace so Langfuse maps the fields directly:

| Field | Attribute |
| --- | --- |
| Trace name | `langfuse.trace.name` |
| Session | `langfuse.session.id` |
| User | `langfuse.user.id` |
| Environment / release | `langfuse.environment`, `langfuse.release` |
| Observation type | `langfuse.observation.type` (`generation` / `tool`) |
| Model | `gen_ai.request.model`, `langfuse.observation.model.name` |
| Tokens | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` |
| Cost | `langfuse.observation.cost_details` |

The exporter uses HTTP/protobuf (Langfuse does not accept OTLP/gRPC yet) and the
`x-langfuse-ingestion-version: 4` header for real-time ingestion.

## Privacy

- No chat message bodies, emails, phone numbers, addresses or card data are added to spans.
- Sentry's `data_collection.user_info` is false; request bodies and cookies are disabled.
- A `before_send` hook filters `authorization`, `cookie`, `set-cookie`, `x-agent-token`,
  `x-eval-token`, `x-api-key` and `x-turnstile-token`.
- The eval debug token gates tool results separately; observability does not change that.

## Free-tier limits (verified 6 December 2026)

| Service | Free allowance | Notes |
| --- | --- | --- |
| Langfuse Hobby | 50k units/month, 30 days, 2 users | A unit is a trace, observation, score or facet. Sample if the demo exceeds it. |
| Sentry Developer | 50k errors, 5M spans, 5GB logs, 5GB metrics/month | 1 user; source-map upload is optional. |

Set `OTEL_TRACES_SAMPLE_RATE` and `SENTRY_TRACES_SAMPLE_RATE` before a high-traffic demo. The
defaults (1.0 / 0.1) are chosen for a small demo, not production.

## Alarms

`infra/lib/agent-stack.ts` creates four CloudWatch alarms:

- Lambda errors ≥ 5 over two 5-minute periods,
- Lambda throttles ≥ 5 over two 5-minute periods,
- Lambda p95 duration > 20 seconds over two 5-minute periods,
- webhook DLQ visible messages ≥ 1.

They have no actions by default; wire an SNS topic or on-call destination when a target is
created. The ADR deliberately avoids custom dashboards in the lean target.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** model,
  token, cost and prompt/version metadata in traces; data minimisation.
- **Domain 2 — Implementation and Integration (26%):** OTel instrumentation, OTLP export,
  Sentry SDKs, trace propagation across three runtimes.
- **Domain 3 — AI Safety, Security and Governance (20%):** PII redaction, eval-token gating,
  no secrets in traces, sampling and retention limits.
- **Domain 4 — Operational Efficiency and Optimization (12%):** latency, cost, token and error
  signals; free-tier caps; sampling.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** no-op CI path, trace-id tests,
  span export test, alarm definitions.

## Interview questions

**Q: Why use native OpenTelemetry instead of the Langfuse SDK?**
Langfuse's ingestion is OTLP-based and the repository already needed OTel semantics. The
native SDK removes the stale `langfuse` v2 dependency, keeps the exporter swappable and lets
any OTel-instrumented library join the same trace. The trade-off is that we maintain the
attribute mapping ourselves.

**Q: How does one user error become one trace across three services?**
The browser or CMS generates a W3C `traceparent`; the agent continues that trace and returns
`x-trace-id`. Sentry gets the same id as a tag, and Langfuse gets it as trace metadata. A shared
id is more useful than three unrelated ids.

**Q: Why is the middleware pure ASGI?**
`BaseHTTPMiddleware` can buffer or close streaming responses. Chat is SSE, so a small pure ASGI
middleware adds the header without touching the stream.

**Q: What stops PII from reaching Langfuse or Sentry?**
The spans contain metadata, not message bodies. Sentry user-info collection is off, request
bodies/cookies are disabled, and `before_send` scrubs auth/cookie/agent/eval headers. The eval
debug path has its own token and is off by default.

**Q: What happens when there are no keys?**
Every provider is a no-op. The trace-id middleware still works, so local logs and response
headers have an id, but nothing leaves the process. CI uses this path.
