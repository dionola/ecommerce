# Similar items

## What is implemented

`GET /api/store/products/:slug/similar?limit=4`

`cms/src/search/discovery.ts`:

1. loads the product by slug,
2. builds a seed from title, description, category and tags,
3. runs the existing hybrid search,
4. removes the current product and duplicate titles, then returns up to `limit` (max 8)
   published, in-stock results.

The endpoint is additive; the storefront does not render a "you may also like" rail yet.

## Why this shape

- It reuses the indexed search path instead of adding a second similarity database.
- It works with the current local hash embedding and with a real Titan/Cohere embedding
  provider once the index is rebuilt.
- It excludes the current slug and unpublished/out-of-stock products.

## Limits

- With the local hash vector, similarity is lexical; it is not a semantic recommendation.
- The seed includes the description, which can dominate for long copy.
- There is no collaborative signal (views, purchases, wishlists).
- A real embedding provider and a reranker are the next quality step; run the 79-case search
  eval before claiming an improvement.

## Tests

`cms/tests/discovery.test.ts` covers the seed builder. The endpoint itself depends on the
search index and database, so it is exercised in local/e2e runs rather than a unit test.
