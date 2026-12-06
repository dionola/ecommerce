# Embeddings and reranking — Titan, Cohere and pgvector

**Status:** implemented in Phase 4. The local hash provider is the default; the Titan/Cohere
comparison has not been run with real credentials yet.

## What it is

An embedding turns text into a vector whose distance approximates meaning. The store uses it
for two jobs:

1. **Product search:** fuse full-text, trigram and vector candidates with Reciprocal Rank
   Fusion, then optionally rerank the top 20.
2. **Policy RAG:** retrieve FAQ/policy/page chunks for the assistant.

```text
query ──> normalize (Taglish/typo map) ──> embed(query)
                                              │
chunks ──> embed(document) ──> pgvector HNSW ──┴──> KNN ──> RRF ──> optional Cohere rerank
```

Files: `cms/src/search/embeddings/`, `cms/src/search/indexer.ts`,
`cms/src/search/search.ts`, `cms/src/search/reranker.ts`.

## Providers

| Provider | Model ID | Dimensions | Notes |
| --- | --- | ---: | --- |
| `local` | `local-hash-v1:1024` | 1024 | Hashed bag of words; offline/CI only; not semantic |
| `titan` | `amazon.titan-embed-text-v2:0` | 1024 | AWS-native; `normalize=true`; English-optimized, multilingual in preview |
| `cohere` | `cohere.embed-multilingual-v3` | 1024 | 100+ languages; `search_document` / `search_query`; 512-token input limit |

`EMBEDDING_PROVIDER` selects the adapter. Changing it requires a full
`pnpm --dir cms search:reindex`; search filters by `model_version` so old and new vectors are
never mixed. The indexer embeds first and then commits the delete/insert in one transaction,
so a failed embedding leaves the old index intact.

**Not yet implemented:** Azure OpenAI and Vertex embedding adapters. The `EmbeddingProvider`
interface is ready for them, but the Azure/GCP test runs will use the local hash provider until
those adapters land in their deploy phases.

## Reranker

`cohere.rerank-v3-5:0` on Bedrock is a cross-encoder: it scores each candidate against the
query, which a vector cannot do as precisely. It is **off by default** (`RERANKER_ENABLED`)
because it costs ~$2 per 1,000 queries and adds latency. If it fails, search keeps the RRF
order.

**AWS region constraint:** Cohere Rerank 3.5 is not listed in `ap-southeast-1`. Use a
supported region (`ap-northeast-1`, `us-east-1`, `us-west-2`, `ca-central-1`,
`eu-central-1`) in `RERANKER_REGION`, or leave the reranker off on the Singapore live target.

## Why it is used here

- The search demo must show a real semantic step, not a hash that makes FTS look good.
- Taglish and paraphrases need cross-lingual meaning; FTS is exact-token.
- The same pgvector index runs on every target; no external search service.
- The reranker is a measured ladder step, not a default cost.

## Alternatives

- **FTS + trigram only.** Free and strong on exact names; fails on paraphrase and Taglish.
- **External vector database (Pinecone, Qdrant, Weaviate).** More scale and features, another
  service and bill; pgvector is enough at this catalog size.
- **Different dimensions (768/1536/3072).** Would need a migration and a new HNSW index. 1024
  keeps Titan and Cohere interchangeable.
- **Rerank every result.** Expensive; rerank only the top 20 candidates.
- **Batch inference for the initial index.** Cheaper for large reindexes; the interactive
  `InvokeModel` path is simpler for 900 products.

## AWS ↔ Azure ↔ GCP equivalents

| Concern | AWS | Azure | GCP |
| --- | --- | --- | --- |
| Embeddings | Titan Text Embeddings v2 | Azure OpenAI embeddings | Vertex text embeddings |
| Vector store | Aurora/Postgres + pgvector | Postgres Flexible + pgvector | Cloud SQL/AlloyDB + pgvector |
| Reranker | Cohere Rerank 3.5 on Bedrock | Azure AI Search semantic ranker | Vertex Ranking API |
| Index job | SQS + worker | Storage Queue + worker | Pub/Sub + worker |
| Secrets | SSM Parameter Store | Key Vault | Secret Manager |

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** model
  selection, dimensions, token limits, regional availability, data residency.
- **Domain 2 — Implementation and Integration (26%):** async embedding/indexing, pgvector,
  idempotent reindex, model-version migration.
- **Domain 3 — AI Safety, Security and Governance (20%):** document/query separation, no PII in
  traces, IAM for Bedrock.
- **Domain 4 — Operational Efficiency and Optimization (12%):** batching, concurrency, cost per
  1,000 searches, reranker off by default.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** recall@5/MRR, hard cases,
  dimension checks, failure fallback.

## Interview questions

**Q: Why keep FTS and trigram if you have embeddings?**
Exact SKUs, product names and short queries are still best served by lexical search; embeddings
add recall for paraphrase and Taglish. RRF combines them, and the eval decides whether the
vector step earns its cost.

**Q: How do you change embedding models without corrupting the index?**
Store `model_version` on every chunk, filter every search query by the active version, and
reindex before switching. The indexer embeds all chunks first, then deletes and inserts in one
transaction. A failed embedding leaves the old version intact.

**Q: Why 1024 dimensions?**
Both Titan v2 and Cohere multilingual v3 support 1024, so they share the `vector(1024)` column
and HNSW index without a migration. Other dimensions are possible but need a schema change.

**Q: Why is the reranker off by default?**
It costs about $2 per 1,000 queries and adds latency. It ships only if the eval shows a recall
or MRR gain that justifies that. It also is not available in `ap-southeast-1`, which matters
for the live Singapore target.

**Q: How do you test an embedding change without spending money?**
Use the local provider for deterministic tests and the 79-case eval harness with mocks/fakes.
Real Titan/Cohere runs are manual, budget-capped, and recorded with provider, model version,
date and dataset.
