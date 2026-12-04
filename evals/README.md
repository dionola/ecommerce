# Evals

Versioned datasets and runners. Results are committed so improvements are visible.

## Search

- Dataset: `search/dataset.json` (50 English, Taglish, and typo queries).
- Runner: `pnpm eval:search` (requires the CMS and indexed content).
- Output: `evals/results/latest-search.json` plus a timestamped copy.
- Metrics: recall@5, MRR, top-1. The runner compares hybrid RRF against FTS-only.

Latest run:

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid | 0.99 | 1.00 | 1.00 |
| FTS | 0.91 | 0.91 | 0.90 |

The current embedding adapter is a deterministic local hashed bag-of-words model so the
repo runs without Bedrock. The interface is isolated in `cms/src/search/embedding.ts`; the
AWS profile swaps in Titan embeddings without changing the index or search code.
