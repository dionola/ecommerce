# Optional patterns

These are the Phase 15 🟡 patterns. They are admin/API additions, not changes to the catalog,
product content, images, brand or customer UI copy.

| Pattern | Status | Where |
| --- | --- | --- |
| Admin AI status helper | implemented | `cms/src/components/AgentStatus.tsx`, admin dashboard |
| Natural-language filters | implemented API | `cms/src/search/nlFilters.ts`, `GET /api/store/search/nl` |
| Similar items | implemented API | `cms/src/search/discovery.ts`, `GET /api/store/products/:slug/similar` |
| Cheapest-first ladder | documented policy | `docs/patterns/cheapest-first-ladder.md`; provider fallback already exists |

The APIs are additive. The storefront does not call them yet, so no customer-facing copy or
layout changed. An admin dashboard card was added; it is staff-only.

## Why these are safe

- No product title, description, image, price, category or brand is modified.
- No `/api/store/image` behavior changed.
- The NL parser is deterministic and testable; it does not call a model.
- Similar items are ranked from the existing search index, excluding the current product.
- The admin card is read-only and never exposes the agent token.
- Cheapest-first escalation is documented, not silently enabled; the current fallback is
  failure-based, not quality-based.

## What would make them customer-facing

A storefront change would be a separate, approved UI phase: a filter chip row, a "you may also
like" rail and a model-ladder setting. Do not add those without approval, because the brief
freezes customer UI copy and titles.
