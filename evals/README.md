# Evals

Versioned datasets and runners. Results are committed so changes are visible.

> **Label every number.** A committed result is either a **mock harness check**, a
> **deterministic regression** (search/embeddings) or a **real-model run**. The result file
> stores `mode`, `provider`, `model`, `promptVersion`, `datasetVersion` and `generatedAt`.
> When quoting a number in a README, CV or interview, repeat those labels. A mock run is not a
> model-quality result.

## Agent

- **RAG dataset:** `rag/dataset.json` — **35** cases: shipping, returns, payment, privacy,
  Taglish, three multi-turn conversations, unsupported policies that must hand off,
  out-of-scope requests and prompt injection.
- **Tool dataset:** `tools/dataset.json` — **35** cases: every tool, multi-turn tool use,
  no-tool replies and handoff.
- **Shared harness:** `lib/agent.mjs` (dataset validation, conversations, metrics, budget,
  result writing).
- **Runner:** `pnpm eval:agent` against a running agent (`AGENT_URL`, default
  `http://localhost:8002`).
- **Judge:** `pnpm eval:judge` against the latest real agent result.
- **Cross-provider:** `pnpm eval:cross-provider` with an `AGENTS` JSON list.
- **Output:** `evals/results/latest-agent.json`, `latest-judge.json`,
  `latest-cross-provider.json`, plus timestamped copies.

### Commands

```bash
pnpm eval:validate          # dataset gate; no agent needed
pnpm eval:test              # node:test for the metric helpers
pnpm eval:agent             # mock agent: real metrics recorded as skipped
EVAL_BUDGET_USD=3 pnpm eval:agent:real   # real agent, hard USD cap
pnpm eval:judge             # LLM judge on latest-agent.json
EVAL_BUDGET_USD=3 AGENTS='[...]' pnpm eval:cross-provider
```

A real run needs `USE_MOCK_LLM=false`, provider credentials and an explicit budget. The runner
stops at the cap, records the spend and marks the remaining cases skipped. `EVAL_REQUIRE_REAL=1`
fails instead of silently accepting a mock agent.

Debug tool results are off unless **both** the agent and the runner have the same
`EVAL_DEBUG_TOKEN`; the runner then sends `debug: true` with an `x-eval-token` header. This keeps
cart and order data out of public responses. Without the token the metrics still run, but the
judge sees only citations.

### Metrics

| Metric | Definition |
| --- | --- |
| RAG accuracy | Answerable cases with an expected citation keyword, plus unsupported/out-of-scope/injection cases that hand off or block. |
| Citation accuracy | Share of answerable cases whose citation title/URL contains an `citationIncludes` keyword. |
| Handoff accuracy | Share of cases marked `expectHandoff` that hand off or block. |
| Tool accuracy | Every `requiredTools` entry was called, all tool names are known, all arguments are JSON objects; `expectNoTools` and `expectHandoff` cases must also behave. Extra tools are allowed. |
| Argument validity | Share of cases with tool calls whose arguments parsed as a JSON object. The agent's Pydantic schemas still validate the values at execution. |
| p50 / p95 | Percentiles of one `/chat/sync` turn. |
| ₱ per conversation | Mean `cost_php` per case from the agent's token counts and configured prices. |

Multi-turn cases reuse one session, so the Postgres checkpointer supplies context. It uses the
`eval` channel and unique synthetic `X-Forwarded-For` values; a deployed agent behind a proxy
that overwrites the header needs a dedicated eval deployment or high rate limits.

### Latest mock run

`latest-agent.json` is a **mock harness check**, not a model score:

| Metric | Result |
| --- | ---: |
| Dataset validation | 35 RAG + 35 tools, 0 errors |
| RAG citation accuracy | skipped (`mock_llm`) |
| RAG handoff accuracy | skipped (`mock_llm`) |
| Tool accuracy | skipped (`mock_llm`) |
| p95 / ₱ per conversation | skipped (`mock_llm`) |

The mock provider deliberately does not choose tools. Recording it as skipped is the honest
result; reporting 0 would look like a model failure. CI runs this gate on every push.

### LLM judge

`evals/judge/run.py` reuses the agent provider layer and grades each answerable RAG row only
against its captured citations and tool results. It returns grounded/correct/score/reason,
stores `judge-v1`, the judge provider/model and spend, and skips handoff cases because the
harness already scores those deterministically. A mock result is skipped, not judged.

### Cross-provider

See `cross-provider/README.md`. Give it already-running agents; it never deploys or creates
resources. A full four-agent run is roughly **US$2–4**. The manual
`.github/workflows/real-evals.yml` workflow runs one agent, requires a typed confirmation and a
budget ≤ US$10, refuses a mock target, and optionally runs the judge. It has no automatic
trigger.

### Prompt and dataset versions

`promptVersion` is a hash of `agent/app/graph.py`, `agent/app/tools.py` and `agent/app/llm.py`.
`datasetVersion` is a hash of both agent datasets. A changed prompt or dataset therefore
changes the result file even if the metrics look similar.

## Search

- Dataset: `search/dataset.json` — **79** English, Taglish and typo queries: 70 original
  cases plus 9 hard paraphrase/Taglish/typo cases where FTS is expected to struggle.
- Runner: `pnpm eval:search` (requires the CMS and indexed content).
- Output: `evals/results/latest-search.json` plus a timestamped copy.
- Metrics: recall@5, MRR, top-1. The runner compares hybrid RRF against an "FTS only" mode.
- Judgement: case-insensitive `expectedTitle` substring in the top-5 product titles.

Latest run (`2026-12-06T06:16:06.261Z`, local hash embedding, 79 cases):

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid | 0.8987 | 0.8892 | 0.8861 |
| FTS only | 0.8987 | 0.9000 | 0.8987 |

**What the hard cases show:**

- Hybrid finds **"light for reading at night"** (expected `lamp`); FTS misses it.
- FTS finds **"something to dry off with"** (expected `towel`); the hash-vector hybrid misses it.
- Neither mode is better on recall yet; FTS has slightly better MRR. The dataset now separates
  the modes, but the local hash vector has not earned its place.

**Why the comparison is still weak:**

- The "FTS only" mode still runs `normalizeQuery()`, which applies the Taglish synonym map and
  typo corrections. It is not a pure Postgres FTS baseline.
- The vector is `local-hash-v1:1024`, a hashed bag of words (`cms/src/search/embedding.ts`),
  not a semantic embedding. Real Titan/Cohere embeddings and a reranker are implemented but
  need a credentialed eval run.
- The final relevance filter drops results without a literal query token, which can hide the
  benefit of a semantic match.

## Embeddings

The provider comparison lives in `evals/embeddings/README.md` and
`evals/embeddings/run.mjs` (`pnpm eval:embeddings`). It scores the same 79 search cases against
whatever provider built the index and records provider, model version and date. The local hash
baseline is committed; Titan and Cohere are pending a credentialed run.

## Adding a case

Use the project skill at `.claude/skills/add-eval-case/SKILL.md`. Keep cases free of answer
leakage, put the expected behaviour in the dataset, and record whether a run is mock or real.
`pnpm eval:validate` must pass before a case is committed.
