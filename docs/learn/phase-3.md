# Phase 3 — Hybrid search and embeddings

> **Status (6 Dec 2026):** the plumbing exists, but the default vector is still a local hash
> (`local-hash-v1:1024`). The 79-case eval now separates hybrid and FTS (both 0.8987 recall@5;
> FTS MRR 0.9000 vs hybrid 0.8892). Titan/Cohere adapters and the hard cases were added in
> Phase 4; the real comparison needs credentials. See `docs/GAP_AUDIT.md`.

## What was built

- `search.content_chunks` in a dedicated Postgres schema, with `vector(1024)`, HNSW cosine
  index, GIN full-text index, and `pg_trgm` index.
- A local deterministic embedding adapter (`cms/src/search/embedding.ts`) so development
  works without Bedrock; the interface is the same one Titan will use.
- Chunking, rich-text flattening, content hashes, and an `embedding_jobs` outbox.
- Payload hooks on products, FAQs, pages and policies enqueue index/delete jobs.
- `pnpm --dir cms search:index` processes queued jobs; `search:reindex` rebuilds everything.
- One `/api/store/search` API used by the storefront (and later the agent), with FTS,
  trigram, vector KNN and Reciprocal Rank Fusion.
- Taglish synonym expansion (`baso → mug`, `kumot → blanket`, `regalo → gift`, etc.).
- A 79-query evaluation dataset, runner and committed results (hard cases added in Phase 4).

## Key code paths

### Indexing

`cms/src/search/indexer.ts` loads the source document from Payload, builds chunks from the
title, description, tags, category and brand, embeds each chunk, and upserts rows in
`search.content_chunks`. It deletes old chunks for the source first, so stale text cannot
survive an edit. The job row records `pending → processing → done/failed` plus attempts and
the error.

### Query

`cms/src/search/search.ts` runs three candidate queries in parallel:

1. `ts_rank_cd` over a `simple` tsvector (no English stemming, better for Taglish names);
2. trigram similarity on product titles (typo tolerance);
3. cosine distance over the embedding column.

It fuses ranks with `1 / (60 + rank)` and keeps candidates that appear in at least two
lists. Title overlap and exact-title matches break ties. The product IDs are then fetched
through Payload with the published-status filter, so search never leaks drafts.

### Why these choices

- **`simple` FTS config** avoids turning Filipino words into unrelated English stems.
- **Trigram on titles** catches `baskett` without relying on the embedding model.
- **Two-list rule** removes the noise a vector-only match introduces for short queries.
- **Local hashed embeddings** keep the repo runnable without AWS; the index schema and
  search code do not change when Titan is enabled.
- **Search API returns product docs**, not just IDs, so the storefront and agent use one
  contract.

## Results

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid | 1.00 | 1.00 | 1.00 |
| FTS-only | 1.00 | 1.00 | 1.00 |

The 70-query set is built from the real 897-product catalog, with English, Taglish, typo
and material queries. It is a regression guard for the synonym map, typo corrections and
ranking; add fresh phrasings when the catalog changes rather than tuning only to this set.

## Interview questions

**Q: What does RRF do?**
It combines ranked lists without needing comparable scores. Each document gets
`1/(k+rank)` from each list it appears in; `k=60` softens the top of the list. It is robust
when cosine similarity, ts_rank and trigram scores have different scales.

**Q: Why not just use pgvector?**
Embeddings miss exact model numbers, SKUs, and short typo queries; FTS is better at exact
terms and trigram is better at spelling mistakes. Hybrid search covers each other’s
failure modes.

**Q: How do you keep the index fresh?**
Payload hooks enqueue jobs; the worker processes them asynchronously. Production replaces
the local worker trigger with SQS. Every source has a content hash and model version, so a
model upgrade can re-embed without mixing vectors from two models.

**Q: What is the trade-off of 1024 dimensions?**
Higher fidelity but more storage and memory in the HNSW index. Titan’s 1024-dimension model
is the target; the local adapter matches that shape so switching is not a schema change.
