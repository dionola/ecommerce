# Evals

Versioned datasets and runners. Results are committed so changes are visible.

> **Read this first (6 December 2026):** every committed result is a **deterministic
> regression result**, not a real-model result. The agent uses keyword routing and template
> answers; the search vector is a local hash embedding. Do not quote these numbers as model
> quality, and always label them with the mode, model (none/local), date and dataset when
> they appear in a README, CV or interview. The target eval suite is described in
> `docs/GAP_AUDIT.md`.

## Search

- Dataset: `search/dataset.json` — **70** English, Taglish and typo queries (the README of
  this folder used to say 50; the file is authoritative).
- Runner: `pnpm eval:search` (requires the CMS and indexed content).
- Output: `evals/results/latest-search.json` plus a timestamped copy.
- Metrics: recall@5, MRR, top-1. The runner compares hybrid RRF against an "FTS only" mode.
- Judgement: case-insensitive `expectedTitle` substring in the top-5 product titles.

Latest run (`2026-12-04T23:09:21.492Z`):

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid | 1.00 | 1.00 | 1.00 |
| FTS only | 1.00 | 1.00 | 1.00 |

**Why this does not prove hybrid search works:**

- Both modes score 1.00, so the dataset cannot separate them.
- The "FTS only" mode still runs `normalizeQuery()`, which applies the Taglish synonym map and
  typo corrections. It is not a pure Postgres FTS baseline.
- The vector is `local-hash-v1:1024`, a hashed bag of words (`cms/src/search/embedding.ts`),
  not a semantic embedding.
- The final relevance filter drops results without a literal query token, which can hide the
  benefit of a semantic match.

The v2 target adds hard paraphrase/Taglish/typo cases where FTS alone fails, real embeddings,
a reranker behind a flag, and per-step latency and cost.

## Agent

- RAG dataset: `rag/dataset.json` — **8** cases (target: ≥30, English + Taglish + injection +
  out-of-scope).
- Tool dataset: `tools/dataset.json` — **20** cases (target: ≥30, including multi-turn).
- Runner: `pnpm eval:agent` against a running agent.
- Output: `evals/results/latest-agent.json` plus a timestamped copy.

Latest run (`2026-12-04T20:49:31.260Z`):

| Metric | Result |
| --- | ---: |
| RAG citation accuracy | 1.00 |
| RAG groundedness | 1.00 |
| Tool-choice accuracy | 1.00 |

**What the metrics actually measure:**

- **Citation accuracy:** the first citation title contains the expected substring.
- **Groundedness:** a non-empty answer, at least one citation, and `confidence >= 0.15`.
  It is not an LLM judge and does not check that claims are supported.
- **Tool-choice accuracy:** the predicted intent from `POST /route` (the keyword router),
  not the tools the model actually called. There is no model call in this path.

The v2 target measures actual tool calls, argument validity, LLM-judge groundedness,
multi-turn behaviour, p95 latency and ₱ per conversation, and stores the model, prompt and
dataset versions with every result.

## Adding a case

Use the project skill at `.claude/skills/add-eval-case/SKILL.md`. Keep cases free of answer
leakage, put the expected behaviour in the dataset, and record whether a run is mock or real.
