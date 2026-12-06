# Agent evals

**Status:** implemented in Phase 7. The committed results are mock harness checks; a real-model
run needs provider credentials and an explicit budget.

## What it is

A versioned evaluation suite for the shopping assistant:

- **35 RAG cases** (`evals/rag/dataset.json`) — shipping, returns, payment, privacy, Taglish,
  multi-turn, unsupported policies that should hand off, out-of-scope requests and injection.
- **35 tool cases** (`evals/tools/dataset.json`) — one or more required tools per case,
  multi-turn tool use, no-tool replies and handoff.
- **Shared harness** (`evals/lib/agent.mjs`) — dataset validation, conversations, metrics,
  budget, result writing.
- **Agent runner** (`evals/agent/run.mjs`) — `pnpm eval:agent`.
- **LLM judge** (`evals/judge/run.py`) — `pnpm eval:judge`, groundedness and correctness.
- **Cross-provider runner** (`evals/cross-provider/run.mjs`) — one table for several agents.
- **Manual workflow** (`.github/workflows/real-evals.yml`) — paid runs, explicit confirmation.

## Why it is used here

- The mock provider deliberately does not choose tools, so a mock RAG score would be false
  evidence. The harness records it as skipped, not 0.
- A support assistant must be judged on the tools it actually called, not on a keyword router.
- Groundedness needs the retrieved citations and tool results, not just the answer text.
- Latency and peso cost are product requirements: the assistant runs on a small daily budget.
- Interviewers and readers need to know whether a number came from a mock, a local hash
  embedding or a named model on a named date.

## Metrics

| Metric | Definition |
| --- | --- |
| RAG accuracy | Cases that either cited an expected policy page/FAQ or handed off/blocked when the question was unsupported, out of scope or an injection. |
| Citation accuracy | Answerable cases whose citation title or URL contains an expected keyword. |
| Handoff accuracy | Unsupported/out-of-scope/injection cases that handed off or were blocked. |
| Tool accuracy | Every required tool was called, every call had a known name and a JSON object of arguments, and no-tool/handoff cases behaved. Extra tools are allowed. |
| Argument validity | Tool calls whose arguments parsed as a JSON object. The agent's Pydantic schemas still validate the real values at execution, including empty-argument tools such as `get_cart`. |
| p50 / p95 latency | Percentiles of one `/chat/sync` turn, in milliseconds. |
| ₱ per conversation | Mean `cost_php` per case, from the agent's token counts and configured prices. |
| Judge groundedness / correctness | Share of answerable answers whose claims are supported by the captured context and that answer the question without inventing policy, price or stock. |

Multi-turn cases reuse one session, so the agent's Postgres checkpointer supplies context.
When the agent and runner share `EVAL_DEBUG_TOKEN`, the runner asks for `debug: true` with an
`x-eval-token` header and captures tool results for the judge. Without the token, debug is
rejected with 403, so cart and order data never leak to a normal public request.

## Mock vs real

```bash
pnpm eval:validate      # dataset gate, no agent needed
pnpm eval:test          # node:test for the metrics
pnpm eval:agent         # mock agent: records real metrics as skipped
pnpm eval:agent:real    # requires EVAL_REQUIRE_REAL=1 and a real agent
```

A real run requires `USE_MOCK_LLM=false`, a provider in `agent/.env`, and an explicit
`EVAL_BUDGET_USD`. The runner stops when the cap is reached and records the cap, spend and
whether it hit. Keep `DAILY_AI_BUDGET_USD` and the rate limits high enough for the eval
deployment; 70 conversations arrive quickly.

## Cost model

```text
cost_usd = input_tokens  / 1,000,000 * LLM_INPUT_USD_PER_MILLION
         + output_tokens / 1,000,000 * LLM_OUTPUT_USD_PER_MILLION
cost_php = cost_usd * USD_TO_PHP
```

The agent records tokens per turn; the harness sums them per conversation. The prices are
estimates from the provisional provider table, not a bill. A full cross-provider run of four
agents is roughly **US$2–4**.

## The judge

`evals/judge/run.py` reads a real agent result, sends each answerable row to the configured
provider with only the question, answer, citations and tool results, and expects:

```json
{"grounded": true, "correct": true, "score": 1.0, "reason": "..."}
```

The prompt is versioned (`judge-v1`), the judge provider/model and USD spend are stored, and
the run stops at `JUDGE_BUDGET_USD`. Handoff cases are skipped because the harness already
scores them deterministically. A non-JSON reply is recorded as an error, not a pass.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** model
  selection, prompt/version control, evaluation datasets, cost and latency trade-offs.
- **Domain 2 — Implementation and Integration (26%):** a provider-agnostic harness, tool-call
  capture, multi-turn sessions, result versioning.
- **Domain 3 — AI Safety, Security and Governance (20%):** injection and unsupported-policy
  cases, handoff behaviour, budget caps, no secret leakage in results.
- **Domain 4 — Operational Efficiency and Optimization (12%):** p95 latency, tokens and
  ₱/conversation, stopping at a budget.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** dataset validation, mock gate,
  real-vs-mock labelling, judge error handling.

## Interview questions

**Q: Why not report a RAG score from the mock provider?**
Because the mock never chooses a tool and returns `mock: <message>`. A score would measure the
test double, not the model. The harness records the run as skipped and fails a real-only run
if it sees the mock.

**Q: What exactly is "tool accuracy"?**
For each case, the model must call every required tool, use known tool names and pass non-empty
argument objects. Extra tools are allowed. No-tool cases must call nothing; handoff cases must
hand off or block. The real Pydantic schemas validate the arguments when the tool executes.

**Q: Why a custom harness instead of Promptfoo or LangSmith?**
The suite is small and the provider layer, datasets and results already live in this repository.
A hosted tool would add an account, a dependency and a second source of truth. The trade-off is
that the harness must be maintained and tested, which `evals/lib/agent.test.mjs` covers.

**Q: How do you keep a paid eval from overspending?**
The runner takes a hard USD cap, adds the cost returned by each turn, and stops before the next
case when the cap is reached. The manual workflow requires a typed confirmation and refuses a
budget over US$10. It has no automatic trigger.

**Q: Why judge against tool results instead of the whole catalog?**
The judge should grade what the agent actually saw. Giving it the full catalog would let it
excuse an answer that the retrieval step did not support, which hides the failure the eval is
meant to find.
