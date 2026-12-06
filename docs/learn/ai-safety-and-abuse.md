# AI safety and abuse controls

**Status:** implemented in Phase 6. Provider safety calls need credentials; local/CI uses the
no-op provider plus the own checks.

## What it is

Five layers around the agent:

1. **Input/output safety** behind `SafetyProvider`:
   - AWS Bedrock Guardrails (`ApplyGuardrail`),
   - Azure AI Content Safety (`text:analyze` + `text:shieldPrompt`),
   - Google Cloud Model Armor (`sanitizeUserPrompt` / `sanitizeModelResponse`; the
     OpenAI-compatible Vertex endpoint does not expose Gemini `safetySettings`),
   - no-op for local/CI.
2. **Own checks:** card/CVV/OTP/password patterns, prompt-injection phrases, and the
   price/stock verifier from Phase 5.
3. **Postgres rate limits** per IP and per session, on `/chat` and `/chat/sync`.
4. **Daily token/cost budget** with a clear "assistant is resting" response.
5. **Kill switch and admin status**, with Turnstile on the first web request of a session.

Files: `agent/app/safety/`, `agent/app/abuse.py`, `agent/app/turnstile.py`,
`agent/app/main.py`, `agent/app/guardrail.py`, `agent/app/verifier.py`.

## Why it is used here

- The chat endpoint spends real money per turn; an unbounded loop or scripted client can burn
  the budget.
- A public assistant must not pass harmful content, prompt attacks or payment details.
- The demo needs a visible spend cap and kill switch, not a redeploy.
- The same safety interface must run on AWS, Azure and GCP.

## Provider safety mapping

| Concern | AWS | Azure | GCP |
| --- | --- | --- | --- |
| Harmful content | Bedrock Guardrails content filters | Content Safety `text:analyze` severity | Model Armor RAI filters |
| Prompt attack | Bedrock Guardrails denied topics / filters | Content Safety `text:shieldPrompt` | Model Armor PI/jailbreak filter |
| PII | Guardrails sensitive-information filters | Content Safety / Language PII | Model Armor SDP / DLP |
| Fail mode | block + safe handoff | block + safe handoff | block + safe handoff |

## Abuse controls

```text
request → kill switch → daily budget → IP/session rate limit → Turnstile (new web session)
        → input safety + own checks → model/tools → output safety + verifier → response
```

- `agent.rate_limits`: fixed-window counters; no Redis.
- `agent.ai_usage_daily`: tokens and USD/PHP per day.
- `agent.settings.chat_enabled`: kill switch.
- `/admin/status` and `/admin/kill-switch` require `ADMIN_TOKEN`.
- Turnstile is skipped for Meta channels (server-to-server) and when no secret is configured.

## Alternatives

- **Redis.** Better for high-volume rate limits and TTLs, but another bill and store.
- **WAF/API Gateway.** Useful at scale, platform-specific; document as a later addition.
- **Fail open on safety errors.** Never: a safety outage should block, not silently pass.
- **Per-user quotas only.** Guests can rotate sessions; IP + session is a lean baseline.
- **Unlimited daily spend.** Unacceptable for a public demo.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** safety
  configuration, regional model availability, data handling.
- **Domain 2 — Implementation and Integration (26%):** safety adapters, Postgres counters,
  Turnstile, admin endpoints.
- **Domain 3 — AI Safety, Security and Governance (20%):** guardrails, prompt injection,
  payment-detail blocking, fail-closed policy.
- **Domain 4 — Operational Efficiency and Optimization (12%):** per-turn budgets, rate limits,
  kill switch, cost visibility.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** fault injection for safety
  providers, rate-limit tests, fallback tests.

## Interview questions

**Q: Why not rely only on the model prompt for safety?**
A prompt is not an enforcement boundary. Provider guardrails catch harmful content; regex and
the verifier catch payment details and invented prices deterministically. Each layer has a
different failure mode.

**Q: Why Postgres for rate limits instead of Redis?**
At demo scale, one small table and an atomic upsert are enough, and it avoids another paid
service. Redis becomes worthwhile when the limits are high-volume and TTL-heavy.

**Q: What happens when the safety provider is down?**
The turn fails closed: the user gets a safe handoff message and the error is logged. Passing
content unscreened would be worse than a short outage.

**Q: How does the daily budget work?**
Each model call records input/output tokens and an estimated USD/PHP cost in
`ai_usage_daily`. Before a turn, the agent checks the day's total against
`DAILY_AI_BUDGET_USD`; if it is over, chat returns a resting message and search keeps working.

**Q: Why Turnstile only on the first web request?**
The token is single-use and the thread already has a checkpointer state. Verifying once per
session stops scripted session creation without adding a challenge to every message. Meta
traffic is server-to-server and uses signatures, not Turnstile.
