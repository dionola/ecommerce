# v1 Audit — `dionola/ecommerce`

Audit date: 2026-12-04
Audited commit: `958b961` (`main`), preserved as tag **`v1-dual-backend`**.

## What the repository actually contains

| Area | Size | Verdict |
| --- | ---: | --- |
| `client/` | 786 KB, 94 files, ~8.6k LOC | **Keep and refactor.** This is the real asset. |
| `server/` | 2.71 GB on disk, 4,962 files | **Remove.** ~12.2k LOC Express API plus a 2.58 GB image dump. |
| `server-dotnet/` | 598 KB, 49 files, ~4.1k LOC | **Remove.** Parallel ASP.NET Core port, explicitly a learning exercise. |
| `api/` + root `vercel.json` | 1 file + config | **Remove.** Vercel adapter for the Express app; obsolete without `server/`. |
| `.python-version` | 8 bytes (`3.12.0`) | **Remove.** Unreferenced by anything in v1. |
| Root `pnpm-lock.yaml` | 242 KB | Regenerate after the workspace changes. |

The v1 repository is a **pnpm monorepo with two alternative backends** (Express and ASP.NET Core) serving the same React client. The README calls them "two independent backend implementations". `server-dotnet/PARITY.md` is a 50+ endpoint parity matrix — useful evidence of API design, but not a product asset.

## The unexplained files

### `api/[...path].ts`

This is a **Vercel serverless adapter, not a second API**. It imports the Express app directly:

```ts
import app from "../server/src/app";
export default function handler(req, res) { /* rewrite /api/* -> app */ return app(req, res); }
```

The root `vercel.json` rewrites `/api/(.*)` to this function (`maxDuration: 30`, region `sin1`) and serves `client/dist` for everything else. In other words: v1 deployed the Vite frontend and the Express API as **one Vercel project**, with the Express app running as a serverless function. That explains why there is no separate backend deployment and why the repo root has a Vercel config.

**Decision:** remove it. v2 puts `client/` and `cms/` on separate Vercel projects and the agent on AWS; an Express-in-Vercel adapter has no role.

### `.python-version`

A bare `3.12.0` pin. No Python source, dependency file, or tool in v1 reads it. It is almost certainly a leftover from an earlier experiment or from Vercel's Python runtime detection. It does not belong at the repo root.

**Decision:** remove it. The v2 agent gets its own `agent/.python-version` (3.12) next to its `pyproject.toml`.

## What is worth keeping from `server/` and `server-dotnet/`

The code is deleted, but these ideas are ported to Payload/TypeScript:

1. **Business rules inventory.** The endpoint surface (products, images, carts, orders, promos, manufacturers, wishlists, users, banner, payments) is a ready-made checklist for Payload collections and custom endpoints.
2. **Service-layer split.** `services/<domain>/<action>Service.ts` keeps functions small and readable. The same "one action per module, thin controller" style is a good fit for Payload custom endpoints.
3. **Zod DTO validation + centralized error handler.** v2 uses Zod at every public boundary and Payload's error hooks.
4. **Role model.** `customer` / `admin` / `superadmin` maps cleanly to v2 `customer` plus admin `owner` / `staff` / `support`.
5. **Stripe Checkout shape.** The `createCheckoutSession` / `verifyCheckoutSession` flow is a useful reference, but the provider abstraction was nominal (`IPaymentProcessor` was empty), so v2 replaces it with a real interface.
6. **Test style.** Supertest-style API tests with mocked DB calls are fast, but v2 adds real Postgres integration tests for money, stock and webhooks.
7. **Admin feature map.** v1 admin screens cover products, orders, promos, manufacturers, users and banner. Payload covers all of it; the custom pieces are the dashboard, refunds, audit log and conversation inbox.

## What is worth keeping from `client/`

Keep the whole visual layer and refactor the wiring:

- React 19 + Vite 7 + TypeScript strict + Tailwind 4.
- A coherent monochrome design system (`index.css` tokens, zero radius), Radix/shadcn primitives, responsive product grid, filters, cart sheet, skeletons, toasts.
- Storefront pages: home, product detail, wishlist, orders, about/shipping/returns/contact, 404.
- PHP currency formatting (`Intl.NumberFormat("en-PH")`) — v1 was already PHP, despite a `STRIPE_CURRENCY=usd` example.
- Guest cart in `localStorage` and the cart-merge-on-login idea.
- Loading/empty/skeleton patterns worth preserving.
- Admin screens are **not** reused as UI: Payload becomes the admin. Their field lists remain a requirements reference.

Remove/replace in `client/`:

- AWS Amplify/Cognito config and auth services, `AuthModal`, Google callback page.
- `services/*` that speak to the Express API; replace with a typed CMS client.
- `/admin/*` pages and the `AdminDashboard` route.
- `vite` proxy/API base assumptions and the dual lockfiles (`package-lock.json` + `pnpm-lock.yaml`).
- The hard-coded "Stephen's dionola test storefront" copy.

## Critical v1 problems to fix in v2 (not carried over)

1. **Order authorization bug.** `PATCH /orders/:id` passes the caller's `userId` only to the response fetch. `checkOrderExists` then updates by ID alone, so any authenticated customer can update **any** order — including setting `status: "paid"` or replacing `payment_intent_id`. See `server/src/controllers/orderController.ts` and `server/src/services/orders/orderUpdateService.ts` (v1 tag).
2. **Stock is decremented at order creation, not reserved.** Abandoning Stripe Checkout leaves stock reduced forever; there is no expiry or release job. See `orderCreateService.ts`.
3. **Order creation is not transactional.** Order row, order items and stock updates are separate queries; a failure mid-way leaves partial data.
4. **Payment confirmation depends on the browser returning.** There is no Stripe webhook. `CheckoutReturn` calls a verify endpoint; closing the tab leaves a paid order as `pending`.
5. **No database schema or migrations in the repo.** Raw SQL is used throughout, but no `CREATE TABLE`, migration or seed script exists. A fresh clone cannot run the backend. Payload migrations fix this.
6. **Checkout requires login and has no shipping address.** `Checkout.tsx` redirects guests to `/`, sends `shipping_address: {}`, and has no PSGC/phone/consent/VAT/shipping logic. Guest checkout is a v2 requirement.
7. **No webhooks, idempotency, or signature verification** for any provider.
8. **No SEO, sitemap, structured data, or image optimization** in the client; no accessibility or Core Web Vitals gates.
9. **Tests are mock-heavy and there is no coverage threshold.** There is no vitest config and no CI workflow in the repo. `sum.spec.ts` is a placeholder. The coverage script exists but enforces nothing.
10. **Client admin routes are not guarded**; admin actions rely only on API checks, and the admin UI ships in the public bundle.
11. **2.58 GB of product images with 47% duplicate blobs** (4,838 files, 2,560 unique), ignored by `.vercelignore`, and not referenced by any code path. They were manual seed assets. v2 seeds a curated catalog into Payload/Vercel Blob instead.

## Keep / port / drop summary

| Item | Action |
| --- | --- |
| `client/src` UI, pages, design tokens | Keep, refactor data + auth wiring |
| `client/src/contexts/CartContext.tsx` | Refactor into guest + CMS cart |
| `client/src/lib/currency.ts` | Keep; move to centavos |
| `client/src/services/*` | Replace with typed CMS client |
| `client/src/pages/admin/*` | Delete; Payload admin replaces |
| `client/src/config/amplify.ts`, Cognito auth | Delete; Google + CMS session |
| `server/` business rules and tests style | Port ideas, delete code |
| `server/images/*` | Do not import; seed curated images to Blob |
| `server-dotnet/` | Delete (preserved in v1 tag) |
| `api/`, root `vercel.json` | Delete (preserved in v1 tag) |
| `.python-version` | Delete; recreate under `agent/` |
| Root lockfile | Regenerate for `client` + `cms` |

## Repo-size note

The v1 tag and history still contain the 2.58 GB image dump and the full `server/` history, so a **full clone remains ~1.5 GB** even after cleanup. A shallow clone is fine for day-to-day work. Rewriting history would shrink clones but would change the tagged commit; that is a separate decision (see PLAN.md, Open decisions).
