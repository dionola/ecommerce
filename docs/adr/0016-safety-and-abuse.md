# ADR 0016 — Safety and abuse controls

**Status:** accepted; implemented in Phase 6
**Date:** 6 December 2026

## Context

The agent is a public, paid endpoint. It needs provider safety, payment-detail blocking, rate
limits on every chat path, a daily spend cap, a kill switch and a bot check. The lean target
has no Redis and no WAF.

## Decision

- **One safety interface** (`agent/app/safety/`) with `check(text, source) -> SafetyResult`
  for `input` and `output`.
  - `BedrockGuardrailsSafety` uses `ApplyGuardrail`.
  - `AzureContentSafety` uses `text:analyze` plus `text:shieldPrompt` for input.
  - `VertexModelArmorSafety` uses Model Armor `sanitizeUserPrompt` /
    `sanitizeModelResponse`; this is the Vertex-side safety layer. The OpenAI-compatible
    Vertex endpoint used by the provider layer does not expose Gemini `safetySettings`, so
    Model Armor is the enforceable layer; Gemini's built-in filters remain the baseline.
  - `NoopSafety` is the local/CI fallback.
- **Fail closed.** A safety-provider error blocks the turn with a safe handoff message; it is
  logged, not silently ignored.
- **Existing checks remain:** card/CVV/OTP/password regex, prompt-injection phrases, and the
  price/stock verifier.
- **Postgres abuse store** (`agent/app/abuse.py`): fixed-window `rate_limits`, daily
  `ai_usage_daily`, and a `settings` row for the kill switch. Every chat path checks IP and
  session limits; `/chat/sync` is not exempt.
- **Daily budget:** `DAILY_AI_BUDGET_USD` (default $1) with per-million token prices and
  `USD_TO_PHP`. When exceeded, chat returns a clear "assistant is resting" message; search
  keeps working without the reranker.
- **Kill switch:** admin endpoint toggles `chat_enabled` in Postgres; no deploy required.
- **Turnstile:** verify on the first web request of a session; empty secret disables it
  locally/CI. Meta channels are server-to-server and are not Turnstile-gated.
- **Admin status:** `/admin/status` (bearer `ADMIN_TOKEN`) shows today's tokens, USD/PHP,
  budget, kill switch, safety, checkpoint and provider.

## Alternatives

- **Redis rate limits.** Faster expiry, another paid store; Postgres is enough at this scale.
- **WAF / API Gateway throttles.** Platform-specific; documented as a scale-stage addition.
- **Fail open on safety errors.** Would silently pass unsafe content; rejected.
- **No Turnstile.** Simpler, but invites scripted abuse of a paid endpoint.
- **Kill switch as an env var.** Requires a redeploy; a DB setting is faster and demonstrable.

## Consequences

- The agent needs the CMS Postgres database (or the memory fallback locally).
- Postgres checks happen before the model, so they can wake Aurora on AWS; keep the queries
  small and the pool tiny.
- A safety provider outage blocks chat until it recovers; the kill switch and status endpoint
  make that visible.
- The daily budget is a hard cap, so a busy day can stop chat before the month's budget does.
- Turnstile needs a free Cloudflare account and `VITE_TURNSTILE_SITE_KEY` in the client.
- The admin status API exists; a richer admin dashboard widget is a follow-up.
