# ADR 0008 — Real embeddings, per-chunk model versions, eval-driven reranker

**Status:** accepted; implemented in Phase 4; real Titan/Cohere comparison pending credentials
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

## Implementation (Phase 4)

- `cms/src/search/embeddings/` provides `local`, `titan` (`amazon.titan-embed-text-v2:0`) and
  `cohere` (`cohere.embed-multilingual-v3`), all 1024 dimensions.
- `EMBEDDING_PROVIDER` selects the adapter; `EMBEDDING_MODEL_VERSION` can override the version
  string. Search and indexing filter on `model_version`, so an index must be rebuilt when the
  provider changes.
- `indexSource` embeds all chunks first, then deletes/inserts in one transaction. A failed
  embedding leaves the previous chunks in place.
- `RERANKER_ENABLED` is off by default. When on, `cohere.rerank-v3-5:0` reranks the top 20
  product candidates; a failure keeps the RRF order.
- **Region constraint:** Cohere Rerank 3.5 is not listed for `ap-southeast-1`. The reranker
  therefore has its own `RERANKER_REGION` and stays off in the AWS Singapore target unless a
  supported region (for example `ap-northeast-1`) is configured.
- The default remains `local` for CI/offline. Titan is the provisional AWS choice; the
  79-case comparison must be run with real credentials before claiming a winner.
