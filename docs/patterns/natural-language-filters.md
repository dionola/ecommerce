# Natural-language product filters

## What is implemented

`GET /api/store/search/nl?q=cheapest%20lamp%20under%20500%20in%20stock&limit=20`

`cms/src/search/nlFilters.ts` deterministically extracts:

- maximum price: `under`, `below`, `less than`, `max`, `hanggang` (+ optional `PHP`/`₱`),
- minimum price: `over`, `above`, `more than`, `min`, `from`,
- stock: `in stock`, `available`, `on hand`,
- sort: `cheapest`, `lowest price`, `pinakamura`, `budget` → price ascending;
  `newest`, `latest`, `bago` → newest.

The remaining words go through the existing hybrid search. The endpoint returns
`{ filters, docs, totalDocs }`; it does not alter the existing `/api/store/search` response.

## Why deterministic

- It is fast, free and testable; no model call is needed to turn a phrase into a filter.
- It cannot invent a category or price that the request did not contain.
- The model is still available for the conversational path; this endpoint is a structured
  helper, not a replacement.

## Limits

- It understands a small English/Taglish vocabulary, not arbitrary language.
- It does not parse ranges (`500–1000`) or percentages yet.
- It keeps the original query out of the filters if the phrase is only a filter (for example,
  `in stock` alone returns no docs because there is no search text).
- It is not wired into the storefront UI; adding chips or a natural-language box would be a
  separate UI change.

## Tests

`cms/tests/discovery.test.ts` covers the parser for price, stock, sort, Taglish and a normal
query.
