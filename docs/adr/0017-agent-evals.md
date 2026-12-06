# ADR 0017 — Agent evaluation harness

**Status:** accepted; implemented in Phase 7
**Date:** 6 December 2026

## Context

The existing agent eval used `POST /route`, the keyword router, as a stand-in for tool choice.
That measured the router, not the model, and the RAG half was skipped in mock mode. The project
needs defensible numbers for a public support assistant: did the model call the right tools,
was the answer grounded in retrieved content, how slow is a turn, and what does a conversation
cost in pesos? The committed results must also state the model, provider, prompt version,
dataset version and date, because a mock run and a real run are not the same evidence.

## Decision

- **Two versioned datasets, 35 cases each** (`evals/rag/dataset.json`,
  `evals/tools/dataset.json`). They cover English and Taglish, single- and multi-turn cases,
  answerable policy questions, unsupported policies that must hand off, out-of-scope requests,
  prompt injection, no-tool replies and each agent tool.
- **One shared harness** (`evals/lib/agent.mjs`) for the agent runner, the cross-provider
  runner and the CI validation gate. It:
  - validates dataset shape, ids, tool names and size before any model call;
  - runs multi-turn cases in one `channel:session` thread;
  - asks for `debug: true` only when the agent and runner share `EVAL_DEBUG_TOKEN`, so tool
    results are available to the judge without exposing cart/order data publicly;
  - records actual tool calls, argument validity, handoff/block, citations, tokens, USD/PHP
    cost and per-turn latency;
  - computes p50/p95 latency and ₱ per conversation;
  - enforces a hard USD budget and marks remaining cases skipped.
- **Mock runs are a harness gate, not a model score.** They validate the datasets, record the
  real-model metrics as `skipped`, and never write a zero. `EVAL_REQUIRE_REAL=1` turns a mock
  run into an error, so the manual workflow cannot accidentally report a mock result.
- **LLM judge** (`evals/judge/run.py`) reuses the agent provider layer and grades captured
  answers only against their citations and tool results. Handoff cases are judged
  deterministically by the harness, not by the model. Judge results are versioned separately
  (`judge-v1`).
- **Cross-provider comparison** (`evals/cross-provider/run.mjs`) accepts a JSON list of
  already-running agent URLs and a shared budget, then writes one table. It never deploys or
  creates resources.
- **Manual paid workflow** (`.github/workflows/real-evals.yml`) uses `workflow_dispatch` only,
  requires a typed confirmation and a budget up to US$10, refuses a mock target, and uploads
  the results as an artifact. It has no push, schedule or pull-request trigger.
- **Labels are mandatory in prose.** A result file carries `mode`, `provider`, `model`,
  `promptVersion`, `datasetVersion` and `generatedAt`; README text must repeat the relevant
  ones.

## Alternatives

- **Keep the keyword-router eval.** Cheap, but it measures the wrong component and would
  overstate model quality. Rejected.
- **Promptfoo / LangSmith / a hosted eval service.** Good tooling, but another dependency,
  another account and another source of truth for the same 70 cases. The custom harness keeps
  the provider layer and the committed results in one repository.
- **Automatic real-model runs in CI.** Would spend money on every push and needs provider
  secrets in CI. Rejected; the workflow is manual.
- **A model judge for handoff cases.** The expected behaviour is deterministic (handoff or
  block), so asking a model adds cost and variance without information.
- **Judging from the answer alone.** Without citations/tool results the judge cannot detect
  invented policy. Rejected.

## Consequences

- A full real run costs roughly US$2–4 for four agents at the provisional prices; the exact
  amount depends on model, tokens and retries. The runner stops at the configured cap.
- The agent must allow the eval traffic: the runner uses the `eval` channel and unique
  synthetic `X-Forwarded-For` values, so a dedicated eval deployment (or high rate limits) is
  required behind a proxy that overwrites the header.
- Dataset quality is now part of the product. Changing a policy page or a tool description
  should trigger a dataset review.
- The judge is only as good as its prompt and the captured context. Its prompt version and
  provider are stored with every score, and it is not a substitute for human review.
- Mock CI still does not exercise `/chat/sync`; it checks the harness and the datasets. The
  existing agent pytest suite covers the graph and tools.
