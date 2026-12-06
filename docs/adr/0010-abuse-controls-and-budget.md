# ADR 0010 — Lean abuse controls and AI budget in Postgres

**Status:** accepted (budget amount proposed)
**Date:** 6 December 2026

## Context

The public chat endpoint is a cost and abuse surface. The current rate limit is an in-memory
dict on `/chat` only; it resets on every cold start, and `/chat/sync` (used by Meta) has no
limit. A runaway loop or a hostile client could spend real money on tokens.

## Decision

- Store fixed-window rate-limit counters in Postgres, keyed by IP, session and scope, and
  apply them on **every** chat path (`/chat`, `/chat/sync`, channel worker).
- Add a daily token/cost budget per feature in `ai_usage_daily`. When the budget is exhausted,
  chat returns a clear "assistant is resting" message; search keeps working without the
  reranker.
- Add an admin kill switch that disables chat without a deploy.
- Add Turnstile on chat session start and checkout. Turnstile is free; the account is a
  prerequisite.
- Keep the existing card/OTP checks and add the output price/stock verifier.
- No Redis and no WAF in the lean target. Document them as scale-stage additions.

**Proposed budget:** US$1/day for the demo. This needs explicit approval before it is enabled.

## Alternatives considered

- **Redis rate limits.** Faster and simpler to expire, but adds a paid dependency and a second
  state store.
- **WAF/API Gateway throttles.** Useful at scale, but platform-specific and not available on
  every target in the same shape.
- **Per-user quotas only.** Fails against unauthenticated abuse.

## Consequences

- Every chat path now touches Postgres before the model; on AWS this can wake Aurora. Keep the
  query tiny and document the cold-start cost.
- The budget must be visible in the admin dashboard so the kill switch is actionable.
- Rate-limit rows need a cleanup job; it must not run frequently on AWS.
