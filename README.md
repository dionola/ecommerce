# PH Commerce Platform

A Philippine e-commerce platform: React storefront, Payload CMS, PayMongo/COD/Stripe checkout, Lalamove delivery, hybrid Taglish search, and a LangGraph shopping assistant for web, Messenger and Instagram.

> **Status: Phase 1 complete locally.** Catalog, variants, guest cart, Google/customer session plumbing, wishlist, admin, audit log, seed data, tests and production builds work against a local Postgres. Deployment and later phases are tracked in [`PLAN.md`](PLAN.md).

## Stack

| App | Stack |
| --- | --- |
| `client/` | React 19, Vite 7, TypeScript strict, Tailwind 4, Radix UI |
| `cms/` | Payload 3, Next.js 16, PostgreSQL 18, Vercel Blob adapter |
| `agent/` | Python 3.12, FastAPI, LangGraph (Phase 4) |
| `infra/` | AWS CDK v2 (Phase 4) |
| `evals/` | Versioned datasets and pytest runners (Phases 3–4) |

## What works now

- Payload admin with owner / staff / support roles and an audit log.
- Catalog: 12 seeded products, 3 categories, 3 brands, variants with per-variant stock.
- Storefront: home hero, catalog filters, product detail with variant picker, guest cart, wishlist, static content pages.
- Server-side guest cart keyed by an HttpOnly cookie; cart merges when a customer signs in.
- Google Identity Services button wired to a CMS endpoint that verifies the credential and sets a signed customer session.
- PHP formatting in centavos, VAT-inclusive settings, mobile-first layout, product JSON-LD and baseline SEO.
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

## History

The v1 dual-backend implementation (Express + ASP.NET Core + Cognito) is preserved at tag **`v1-dual-backend`**.
