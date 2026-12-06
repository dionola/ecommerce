# ADR 0008 — Real embeddings, per-chunk model versions, eval-driven reranker

**Status:** accepted (target; amends ADR 0004)
**Date:** 6 December 2026

## Context

The search "vector" is `local-hash-v1:1024`, a hashed bag of words
(`cms/src/search/embedding.ts`). It is deterministic and offline, but it is not semantic. The
70-case search eval scores hybrid and FTS-only identically at 1.00, so it cannot justify the
vector half. Policy RAG (`ragSearch`) uses vector KNN only, so its quality is bounded by the
same hash.

## Decision

- Put embeddings behind the provider interface and support at least:
  - Amazon Titan Text Embeddings v2 (1024 dimensions, $0.02 per 1M tokens), and
  - one multilingual embedding model suitable for English + Taglish.
- Choose the default by eval on the same hard cases: paraphrase, Taglish, typos and
  out-of-vocabulary product terms.
- Store `model_version`, dimensions and a content hash per chunk. Reindex when the model or
  chunking changes; never mix vectors from two models in one index.
- Keep the local hash adapter for tests and offline development only.
- Add a reranker behind a flag. It is off by default; it ships only if the eval shows a
  quality gain that justifies its cost.
- Fix the final literal-token `signal` filter so a correct semantic-only match is not
  discarded.
- The storefront and the agent use the same `/api/store/search` contract.

## Alternatives considered

- **Keep the hash adapter.** Free, but it cannot answer "pang regalo sa nanay" or a typo that
  the synonym map does not cover.
- **External vector database.** Adds an operating dependency; pgvector is sufficient at this
  catalog size.
- **Reranker on by default.** Roughly $2 per 1,000 queries (Cohere Rerank 3.5 on Bedrock); it
  must earn that.

## Consequences

- Reindexing all ~900 products is cheap (~$0.01), but model changes need a migration plan and
  a reindex run.
- Search quality becomes a ladder with measured steps, not a single "hybrid" claim.
- ADR 0004's two-list fusion remains, but its default vector adapter changes.
