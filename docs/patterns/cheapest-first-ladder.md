# Cheapest-first model ladder

## What exists today

The provider layer already has a **failure ladder**:

- `LLM_PROVIDER` is the primary model,
- `LLM_FALLBACK_PROVIDER` is used when the primary fails or is unavailable,
- retries/timeouts live in `agent/app/providers/`,
- the fallback is visible in `/health` and provider metrics.

Set a cheap model first and a stronger model as fallback, for example:

```bash
LLM_PROVIDER=bedrock
BEDROCK_MODEL_ID=global.anthropic.claude-haiku-5-5
LLM_FALLBACK_PROVIDER=openai
OPENAI_MODEL=gpt-5-mini
```

This is cheapest-first only for **availability**: the fallback does not run because the answer
was weak, only because the provider failed.

## Why not quality-based escalation yet

A quality ladder needs a reliable signal before spending the stronger model. Candidates:

1. **Verifier failure** — the price/stock verifier or the safety check rejects the answer.
2. **Low confidence / no citations** — the agent reports low confidence or no tool result.
3. **Judge score** — an online/offline LLM judge marks the answer incorrect.

The first is deterministic and already in the graph; the second is a proxy; the third adds
another paid call. None of them is wired to a second generation today, and doing so without an
eval would be a guess.

## A safe ladder design

```text
cheap model
  ├─ verifier passes + citations present → return
  ├─ verifier fails / low confidence → one stronger-model retry (same tools/context)
  └─ stronger model still fails → safe handoff
```

Requirements before enabling:

- a hard per-turn/ daily budget check before the retry,
- record the model/provider used for each attempt,
- an eval that compares cheap-only vs cheap→strong on the 35 RAG + 35 tool cases,
- a feature flag (`LLM_LADDER_ENABLED`) so the single-provider path stays the default.

## Cost intuition

At the checked prices, Haiku 5.5 is $0.10/$0.50 per 1M input/output and Sonnet 5.5 is $2/$10.
Escalating every weak answer can multiply cost quickly. Only escalate on a measured failure
signal, and cap the number of escalations per day.

## Status

Documented, not enabled. The current fallback remains failure-based; a quality ladder is a
follow-up with an eval and a budget guard.
