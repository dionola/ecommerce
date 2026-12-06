# Cross-provider evals

Runs the same 35 RAG cases and 35 tool cases against several already-running
agents and writes one comparison table. It never deploys anything and never
creates cloud resources.

Real runs spend money. The runner requires `EVAL_BUDGET_USD`, stops when the
shared budget is reached, and records the provider, model, prompt version,
dataset version and date with every result. A typical full run of four agents is
roughly **US$2–4** at the provisional model prices in `.env.example`.

## Usage

Start each agent with its own provider credentials and a distinct port. Each
agent should expose `GET /health`; the runner reads the provider and model from
it. Set high rate limits (or a dedicated eval deployment) because the suite sends
70 conversations quickly:

```bash
# in each agent checkout / deployment
USE_MOCK_LLM=false
LLM_PROVIDER=bedrock
BEDROCK_MODEL_ID=global.anthropic.claude-haiku-5-5
RATE_LIMIT_IP_PER_MINUTE=1000
RATE_LIMIT_SESSION_PER_MINUTE=1000
DAILY_AI_BUDGET_USD=10
# optional: same value on every agent and in the runner, for judge tool context
EVAL_DEBUG_TOKEN=
```

Then:

```bash
AGENTS='[
  {"label":"bedrock-haiku","url":"http://localhost:8002"},
  {"label":"azure-gpt5-mini","url":"http://localhost:8003"},
  {"label":"vertex-gemini-flash","url":"http://localhost:8004"}
]' \
EVAL_BUDGET_USD=4 \
pnpm eval:cross-provider
```

`AGENTS_FILE=evals/cross-provider/agents.example.json` is also accepted. Each
entry may override the label shown in the table:

```json
[
  { "label": "bedrock-haiku", "url": "http://localhost:8002", "provider": "bedrock", "model": "haiku" }
]
```

Use `EVAL_MAX_CASES=5` for a cheap smoke test. Set `EVAL_ALLOW_MOCK=1` only when
you deliberately want to prove the harness against mock agents; real comparisons
should leave it unset.

## What the table means

| Column | Meaning |
| --- | --- |
| `rag` | Share of all RAG cases that met their expected behaviour (citation or safe handoff). |
| `citations` | Share of answerable cases whose citation contained an expected keyword. |
| `tools` | Share of cases where the model called every required tool, with valid arguments; no-tool and handoff cases must also behave. |
| `p95ms` | 95th percentile latency of a single `/chat/sync` turn. |
| `phpPerChat` | Average estimated ₱ cost per conversation, from the agent's token counts and configured prices. |

The result is written to `evals/results/cross-provider-<timestamp>.json` and
`evals/results/latest-cross-provider.json`. Do not quote these numbers without
the label, model, date and dataset version stored in the file.
