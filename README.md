# PH Commerce Platform

A Philippine e-commerce platform: React storefront, Payload CMS, PayMongo/COD/Stripe checkout, Lalamove delivery, hybrid Taglish search, and a LangGraph shopping assistant for web, Messenger and Instagram.

![Guest checkout demo](docs/assets/demo.gif)

![Storefront](docs/assets/storefront.jpg)

![Admin dashboard](docs/assets/admin-dashboard.jpg)

> **Status: Phases 1–6 implemented locally; live deployments and real provider keys are pending.** Catalog, checkout, stock reservations, mock PayMongo, COD, Lalamove mock/webhook, email outbox, PDF receipts, saved addresses, reorder, admin dashboard, hybrid search, and the LangGraph chat assistant all run against local Postgres. Reviews/moderation, sitemap, AWS CDK + Amplify specs, ADRs and deployment docs are included. Real PayMongo/Lalamove/Meta keys and the two live deployments are the remaining external steps.

## Definition of done status

| Item | Status |
| --- | --- |
| Taglish search finds the right product | ✅ local (hybrid eval 1.00 recall@5, 70 queries) |
| Chat answers shipping with a citation | ✅ local (RAG citation accuracy 1.00) |
| Chat can return a checkout link | ✅ local |
| Messenger receives a reply | ✅ local signed webhook |
| GCash test payment | 🟡 mock flow; live PayMongo keys pending |
| Order appears in Payload | ✅ local |
| CI green | ✅ GitHub Actions |
| Evals published | ✅ `evals/results/` + README |
| Both deployments live | ❌ blocked on Neon/Vercel/AWS credentials |

## Stack

| App | Stack |
| --- | --- |
| `client/` | React 19, Vite 7, TypeScript strict, Tailwind 4, Radix UI |
| `cms/` | Payload 3, Next.js 16, PostgreSQL 18, Vercel Blob or S3 media adapter |
| `agent/` | Python 3.12, FastAPI, LangGraph (Phase 4) |
| `infra/` | AWS CDK v2 (Phase 4) |
| `evals/` | Versioned datasets and pytest runners (Phases 3–4) |

## What works now

- Payload admin with owner / staff / support roles, audit log, orders and stock reservations.
- Catalog: the real v1 import — 897 products, 2,623 working H&M image URLs, 57 categories, variants with stock. A 12-product demo seed remains for empty databases. Legacy H&M images are served through a CMS proxy so browser cross-origin blocking cannot break product cards.
- Orders: 20 historical v1 orders imported with anonymized customers and addresses for the admin dashboard.
- Storefront: home hero, catalog filters, product detail with variant picker, guest cart, wishlist, checkout, order status.
- Server-side guest cart keyed by an HttpOnly cookie; cart merges when a customer signs in.
- Customer auth: Google Identity Services endpoint plus a **local-only mock sign-in** while no OAuth client is configured.
- Checkout: PSGC region/province/city/barangay picker, PH mobile field, promo validation, VAT-inclusive totals, flat-rate delivery, mock PayMongo, COD.
- Orders: idempotent checkout, 30-minute stock reservation, mock payment confirmation, order history, cancel/refund, timeline and state machine.
- PHP formatting in centavos, product JSON-LD and baseline SEO.
- Product reviews with admin moderation.
- Hybrid search with FTS + trigram + pgvector RRF, a 70-query eval, and a local embedding adapter.
- FastAPI + LangGraph shopping assistant with product search, policy RAG citations, order status, handoff, and a streaming web widget.
- Import the v1 catalog with `V1_DATABASE_URL=... pnpm --dir cms import:v1`.
- Import anonymized v1 order history with `V1_DATABASE_URL=... pnpm --dir cms import:v1-orders`.
- Check catalog images with `pnpm --dir cms images:check`; `--prune --fixture` removes expired URLs from the database and committed fixture.
- Unit tests and coverage gates on shared logic; production builds for both apps.

## Evals

### Agent

| Metric | Result |
| --- | ---: |
| RAG citation accuracy | 1.00 |
| RAG groundedness | 1.00 |
| Tool-choice accuracy | 1.00 |

Run: `pnpm eval:agent` (agent on `:8002`).

## Search evals

Versioned dataset: [`evals/search/dataset.json`](evals/search/dataset.json). Run with `pnpm eval:search`.

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid (FTS + trigram + vector, RRF) | **1.00** | **1.00** | **1.00** |
| FTS only | 1.00 | 1.00 | 1.00 |

70 English/Taglish/typo/material queries against the imported 897-product catalog. The
runner stores a timestamped JSON result under `evals/results/`.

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
pnpm test:e2e               # 9 Playwright flows; starts the CMS and storefront
pnpm --dir cms stock:reset  # restore fixture stock after an interrupted e2e run
pnpm audit --prod           # dependency vulnerabilities
pnpm demo:reset
```

## Documentation

- [v2 plan and acceptance criteria](PLAN.md)
- [v1 audit](docs/audit-v1.md)
- [Local setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Deployment profiles](docs/deploy.md)
- [Phase 1 learning notes](docs/learn/phase-1.md)
- [Phase 2 learning notes](docs/learn/phase-2.md)
- [Phase 3 learning notes](docs/learn/phase-3.md)
- [Phase 4 learning notes](docs/learn/phase-4.md)
- [Phase 5 learning notes](docs/learn/phase-5.md)
- [Facebook Page setup guide](docs/facebook-page-guide.md)

## History

The v1 dual-backend implementation (Express + ASP.NET Core + Cognito) is preserved at tag **`v1-dual-backend`**.
