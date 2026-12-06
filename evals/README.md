# Evals

Versioned datasets and runners. Results are committed so changes are visible.

> **Read this first (6 December 2026):** every committed result is a **deterministic
> regression result**, not a real-model result. The agent uses keyword routing and template
> answers; the search vector is a local hash embedding. Do not quote these numbers as model
> quality, and always label them with the mode, model (none/local), date and dataset when
> they appear in a README, CV or interview. The target eval suite is described in
> `docs/GAP_AUDIT.md`.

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

The next eval step is to reindex with `EMBEDDING_PROVIDER=titan` and then `cohere`, run the
same 79 cases, and keep the provider that improves recall/MRR enough to justify the cost.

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

## Embeddings

The provider comparison lives in `evals/embeddings/README.md` and
`evals/embeddings/run.mjs` (`pnpm eval:embeddings`). It scores the same 79 search cases against
whatever provider built the index and records provider, model version and date. The local hash
baseline is committed; Titan and Cohere are pending a credentialed run.

## Adding a case

Use the project skill at `.claude/skills/add-eval-case/SKILL.md`. Keep cases free of answer
leakage, put the expected behaviour in the dataset, and record whether a run is mock or real.
