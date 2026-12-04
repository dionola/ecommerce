# PH Commerce Platform

A Philippine e-commerce platform: React storefront, Payload CMS, PayMongo/COD/Stripe checkout, Lalamove delivery, hybrid Taglish search, and a LangGraph shopping assistant for web, Messenger and Instagram.

> **Status: Phase 2 in progress locally.** Catalog, variants, guest cart, mock Google/customer session, wishlist, admin, audit log, checkout, stock reservations, mock PayMongo, COD, cancellation/refund, and PSGC address selection work against a local Postgres. Delivery is flat-rate/mock for now; Lalamove, real emails, receipts and the sales dashboard are next.

## Stack

| App | Stack |
| --- | --- |
| `client/` | React 19, Vite 7, TypeScript strict, Tailwind 4, Radix UI |
| `cms/` | Payload 3, Next.js 16, PostgreSQL 18, Vercel Blob adapter |
| `agent/` | Python 3.12, FastAPI, LangGraph (Phase 4) |
| `infra/` | AWS CDK v2 (Phase 4) |
| `evals/` | Versioned datasets and pytest runners (Phases 3–4) |

## What works now

- Payload admin with owner / staff / support roles, audit log, orders and stock reservations.
- Catalog: 12 seeded products, 3 categories, 3 brands, variants with per-variant stock.
- Storefront: home hero, catalog filters, product detail with variant picker, guest cart, wishlist, checkout, order status.
- Server-side guest cart keyed by an HttpOnly cookie; cart merges when a customer signs in.
- Customer auth: Google Identity Services endpoint plus a **local-only mock sign-in** while no OAuth client is configured.
- Checkout: PSGC region/province/city/barangay picker, PH mobile field, promo validation, VAT-inclusive totals, flat-rate delivery, mock PayMongo, COD.
- Orders: idempotent checkout, 30-minute stock reservation, mock payment confirmation, order history, cancel/refund, timeline and state machine.
- PHP formatting in centavos, product JSON-LD and baseline SEO.
- Unit tests and coverage gates on shared logic; production builds for both apps.

## Local setup

Prerequisites: Node 22 (`nvm use`), pnpm 10, PostgreSQL with pgvector.

```bash
# 1. database
brew services start postgresql@18
createdb phcommerce_dev
psql -d phcommerce_dev -c 'CREATE EXTENSION IF NOT EXISTS vector;'

# 2. dependencies
nvm use
pnpm install

# 3. env (copy and fill, especially Google OAuth if you want sign-in)
cp cms/.env.example cms/.env
cp client/.env.example client/.env

# 4. schema + demo data
pnpm --dir cms dev          # first boot creates the schema (push mode)
pnpm seed                   # idempotent

# 5. run
pnpm dev:cms                # http://localhost:3000/admin
pnpm dev:client             # http://localhost:5173
```

If port 3000 is occupied, Next picks another port; update `NEXT_PUBLIC_SERVER_URL` and `VITE_CMS_URL` together.

Seeded owner: `owner@tindahan.ph` / `ChangeMe123!` (override with `ADMIN_EMAIL` / `ADMIN_PASSWORD` before seeding). Change this before deploying.

## Commands

```bash
pnpm lint
pnpm typecheck
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm build:client
pnpm build:cms
pnpm demo:reset
```

## Documentation

- [v2 plan and acceptance criteria](PLAN.md)
- [v1 audit](docs/audit-v1.md)
- [Local setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Phase 1 learning notes](docs/learn/phase-1.md)
- [Phase 2 learning notes](docs/learn/phase-2.md)

## History

The v1 dual-backend implementation (Express + ASP.NET Core + Cognito) is preserved at tag **`v1-dual-backend`**.
