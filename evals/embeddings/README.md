# Embedding model comparison

This harness answers one question: **does a real embedding model improve the same 79 search
cases enough to justify its cost?**

Two providers are implemented behind `cms/src/search/embeddings/`:

| Provider | Model | Dimensions | Input type | Notes |
| --- | --- | ---: | --- | --- |
| `titan` | `amazon.titan-embed-text-v2:0` | 1024 | none | AWS-native; English-optimized, multilingual in preview |
| `cohere` | `cohere.embed-multilingual-v3` | 1024 | `search_document` / `search_query` | 100+ languages incl. Taglish |

`local` (`local-hash-v1:1024`) remains the offline/CI provider. The database vector column is
`vector(1024)`, so only 1024-dimension models fit without a migration.

## Procedure

Changing the provider requires a full reindex. The indexer deletes and re-inserts a source in
one transaction, so a failed embedding leaves the old chunks intact. Search filters every
candidate by `model_version`, so old and new vectors are never mixed.

```bash
# 1. Choose the provider and rebuild the index.
EMBEDDING_PROVIDER=titan AWS_REGION=ap-southeast-1 \
  pnpm --dir cms search:reindex

# 2. Start the CMS (or use a deployed URL) and score the 79 cases.
CMS_URL=http://localhost:3000 EMBEDDING_PROVIDER=titan \
  pnpm eval:embeddings

# 3. Repeat for cohere, then compare.
EMBEDDING_PROVIDER=cohere AWS_REGION=ap-southeast-1 \
  pnpm --dir cms search:reindex
CMS_URL=http://localhost:3000 EMBEDDING_PROVIDER=cohere \
  pnpm eval:embeddings
```

Results are written to `evals/results/embeddings-<provider>-<date>.json` and
`evals/results/latest-embeddings.json`. The script records provider, model version, date,
dataset and the same recall@5 / MRR / top-1 metrics as `eval:search`.

## Results

| Provider | Date | Recall@5 | MRR | Top-1 | Cost |
| --- | --- | ---: | ---: | ---: | --- |
| local hash | 6 Dec 2026 | 0.8987 | 0.8892 | 0.8861 | $0 |
| Titan v2 | not run | — | — | — | ~$0.02 / 1M tokens |
| Cohere multilingual v3 | not run | — | — | — | ~$0.10 / 1M tokens |

The local row is the only committed result. **No real Titan/Cohere run has been made**, because
this checkout has no AWS credentials and real calls spend money. The provisional default for
the AWS target is `titan` (native, 1024 dimensions, cheapest); Cohere is expected to help
Taglish but must earn its 5× token price on this eval. Do not claim a winner until the two
real rows exist.

Reindexing ~900 products is roughly 0.3–1M tokens, so a comparison run costs well under
$0.01 per provider at list prices; the surrounding real-model search eval is the larger cost.

## What the hard cases test

The 79-case dataset includes nine hard cases where FTS is expected to struggle:

- English paraphrase: "light for reading at night" → lamp, "keep the bed warm" → duvet/blanket,
  "soft thing for the sofa" → cushion cover, "place to put candles" → candlestick,
  "stand on after a shower" → bath mat.
- Taglish: "pampunas pagkatapos maligo" → towel, "pampaliwanag sa kwarto" → lamp.
- Typo outside the correction map: "towl" → towel.

With the local hash vector, hybrid and FTS both score 0.8987 recall@5 but miss different
cases. That is the evidence the real models need to improve on.
