# Phase 1 — Cleanup, Payload, storefront wired

**Goal:** one backend, a real admin, and a storefront that reads live data, with a session
and cart that survive a refresh.

## 1. What changed

- v1 tag preserved: `v1-dual-backend`.
- Removed `server/`, `server-dotnet/`, `api/`, the root Vercel adapter, `.python-version`,
  Cognito/Amplify, the client admin, and the duplicate lockfiles.
- Added `cms/` (Payload 3 + Next 16 + Postgres 18) and a local seed of 12 products.
- Refactored `client/` to a typed CMS client, server-backed guest cart, Google session
  plumbing, variant-aware product detail, wishlist and baseline SEO.

## 2. Key code paths

### Product list: browser → Payload → view model

1. `client/src/hooks/useProductGridState.ts` calls `getProducts` whenever filters change.
2. `client/src/services/catalog.ts` builds a Payload `where` object and calls
   `GET /api/products?where=...&depth=2`. One endpoint handles category, price, stock and
   text search.
3. Payload applies the collection's access function in
   `cms/src/collections/Products.ts` (`publishedOrStaff`). A guest gets
   `{ status: { equals: "published" } }`; staff see drafts.
4. `client/src/types/product.ts` turns the Payload document into the storefront view
   model: `priceCentavos`, variant stock, media URLs, and derived badges.

**Why one endpoint?** The storefront and, later, the agent must not disagree about what is
purchasable. Phase 3 replaces the FTS part of this endpoint with hybrid search while
keeping the same contract.

### Admin edit: hooks enforce invariants

`cms/src/collections/Products.ts` registers two hooks:

- `cms/src/hooks/productTotals.ts` runs before validation. It copies the lowest variant
  price into `priceCentavos`, computes `inStock`, and stamps `publishedAt` on first
  publish. The admin cannot save a product whose card price disagrees with its variants.
- `cms/src/hooks/audit.ts` runs after create/update/delete. It writes an `audit-logs` row
  with the actor, collection, document id, and sanitized before/after JSON. Secrets are
  removed by `cms/src/lib/sanitize.ts`.

**Trade-off:** audit writes happen in the same request. That gives atomicity, but a broken
audit table fails the edit. That is intentional for an admin audit trail.

### Customer sign-in: Google credential → HttpOnly session

1. `client/src/components/AuthModal.tsx` renders Google Identity Services with
   `client/src/lib/googleIdentity.ts`. The page never sees a password.
2. The credential is POSTed to `/api/store/auth/google`
   (`cms/src/endpoints/customerAuth.ts`).
3. The endpoint verifies the ID token with `google-auth-library`, upserts a `customers`
   row, signs a JWT with `jose` (`cms/src/lib/customerSession.ts`), and returns
   `Set-Cookie: ph_customer=...; HttpOnly; SameSite=Lax`.
4. `AuthContext` stores only the safe customer profile. `GET /api/store/auth/me` restores
   it on reload.

**Why not Payload auth for customers?** Payload's auth is built around admin users and
password/session flows. Keeping customers separate avoided password reset, breach handling
and a second login UI. The cost is that every customer endpoint must check ownership
itself; there is no Payload access function to lean on.

### Guest cart: cookie → cart document → merge

1. `client/src/lib/cms.ts` always sends `credentials: "include"`.
2. `GET /api/store/cart` calls `ensureCart` (`cms/src/endpoints/cartHelpers.ts`). With no
   session it creates an opaque `ph_cart` token and a `carts` document.
3. `POST /api/store/cart/items` loads the product, picks the requested variant (or the
   default), checks `variant.stock`, and stores a **price snapshot** on the cart row.
4. On sign-in, `AuthContext` calls `/api/store/cart/merge`; `ensureCart` also handles the
   simple case by attaching a guest cart to the new customer. Items merge by variant id.
5. `client/src/contexts/CartContext.tsx` keeps only the server response; the badge and
   subtotal come from `count` and `subtotalCentavos`.

**Trade-off:** carts are server state even for guests, so an anonymous request writes a
row and sets a cookie. That is the price of making the agent's `add_to_cart` and the
storefront share one cart in Phase 4.

### Seed: idempotent demo data

`cms/src/seed/index.ts` uses Payload's local API. Every entity is upserted by a natural key
(`slug`, `code`, `question`, `email`), so `pnpm seed` can run after every deploy. Product
images are generated locally as branded placeholder PNGs (`cms/src/seed/images.ts`) and
uploaded through the media collection; they are never committed to git. That keeps the
repository small while still exercising the real upload path.

## 3. Decisions and trade-offs

| Decision | Alternative | Why this one |
| --- | --- | --- |
| Payload as the only backend | Keep Express + add CMS | One schema, one auth boundary, one audit log |
| Custom Google session | Cognito / Auth.js / Payload customer auth | Fewer vendors; only one customer login method is required |
| Integer centavos | Decimal columns | Exact, portable through JSON, simple PHP math |
| Server cart for guests | localStorage only | Agent tools and checkout need one source of truth |
| Placeholder art generated at seed | Commit v1's 2.58 GB images | Repo stays reviewable; real images can be uploaded in Phase 6 |
| Public reads through Payload REST | Custom product API | Access control stays in the collection, not in a parallel layer |

## 4. Interview questions

**Q: Why keep `client/` and rewrite the backend?**
The client contains the design system and the storefront interaction patterns that took the
most iteration. The backend was two parallel implementations with no committed schema, so
keeping either one would have preserved the wrong abstraction.

**Q: How does a guest cart become a customer cart?**
The cart is a row keyed by `guestToken` or `customer`. On sign-in, `/api/store/cart/merge`
attaches the guest cart if the customer has none, or merges items by variant id into the
existing cart, then clears the guest cookie. Prices are snapshotted per item, so a later
catalog change does not rewrite an open cart.

**Q: Where is authorization enforced?**
Two places: Payload collection access functions for admin/REST reads, and explicit
ownership checks in custom customer endpoints (cart, wishlist, me). Customer JWTs are not
Payload users, so collection access cannot protect them.

**Q: Why store centavos instead of pesos?**
Floating-point pesos accumulate rounding errors in discounts and VAT. Integers are exact,
serialize cleanly, and let the UI divide by 100 once at the boundary. VAT is derived from
the inclusive total, not added on top.

**Q: What happens when a product is edited?**
A before-change hook recomputes the card price and stock flag from variants; an
after-change hook writes an audit row. In Phase 3 the same hook will enqueue a re-embed job.

**Q: Why does the CMS use push mode locally and migrations in production?**
Push mode makes the local feedback loop fast. Production needs a reviewable, ordered
schema history, so the initial migration is committed and `payload migrate` is the deploy
step.

**Q: How is the seeded admin protected?**
Payload auth issues the admin session; role access functions limit who can read or change
users and prices. The seed password is a local default and must be overridden before any
shared deployment.

## 5. Quiz

Answer these before Phase 2 starts. Short answers are fine.

1. Which layer decides whether a guest can read a draft product, and what does it return?
2. Why is `priceCentavos` recomputed in a hook instead of being typed by the admin?
3. Walk through the cookie pair used by a signed-in customer with a guest cart.
4. What happens to a cart item's price if the product price changes after it was added?
5. Why can't the custom cart endpoint rely on the `carts` collection access function?
6. Where would an audit-log failure surface, and why is that acceptable?
7. What is the difference between `getCart` and `mergeCart` for a signed-in user with an
   existing customer cart?
8. Name one thing in Phase 1 that is deliberately not production-ready yet.

## 6. Known Phase 1 gaps

- Deployment needs Neon/Vercel credentials; the app is verified locally.
- Google sign-in is wired but needs a real OAuth client ID to test end to end.
- Coverage gates currently cover shared `lib/` and `types/` modules; page/component tests
  expand in later phases.
- Complexity thresholds are temporarily relaxed for large page components; Phase 6
  splits and tightens them.
- Guest checkout, payments, delivery and order lifecycle are Phase 2.
