# dionola — PH Commerce Platform

[![CI](https://github.com/dionola/ecommerce/actions/workflows/ci.yml/badge.svg)](https://github.com/dionola/ecommerce/actions/workflows/ci.yml)

A Philippine home-goods commerce platform: a React storefront, Payload CMS, guest checkout,
promo codes, COD and mock/live payment adapters, Lalamove/flat-rate delivery, hybrid
English/Taglish search, product reviews, PDF receipts, and a LangGraph shopping assistant for
the web, Messenger and Instagram.

The catalog is the recovered **v1 dionola catalog**: 897 products, 57 categories and 2,623
working legacy image URLs. The admin dashboard also has 20 historical orders imported with
anonymized customer data.

![Guest checkout demo](docs/assets/demo.gif)

> **Status:** Phases 1–6 are implemented and tested locally. The two live deployments and
> live payment/delivery/Meta credentials are pending external accounts.

## Contents

- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Feature overview](#feature-overview)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Data model and catalog imports](#data-model-and-catalog-imports)
- [Store API](#store-api)
- [Checkout, payments, delivery and stock](#checkout-payments-delivery-and-stock)
- [Search](#search)
- [Shopping assistant](#shopping-assistant)
- [Testing and evals](#testing-and-evals)
- [Maintenance commands](#maintenance-commands)
- [Deployment](#deployment)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Screenshots](#screenshots)
- [Further documentation](#further-documentation)

## Screenshots

| Storefront | Catalog and filters |
| --- | --- |
| ![Storefront home](docs/assets/storefront.jpg) | ![Catalog with filters](docs/assets/catalog.jpg) |

| Taglish search | Product detail |
| --- | --- |
| ![Taglish search results](docs/assets/search.jpg) | ![Product detail](docs/assets/product.jpg) |

| Cart drawer | Checkout with promo preview |
| --- | --- |
| ![Cart drawer](docs/assets/cart.jpg) | ![Checkout](docs/assets/checkout.jpg) |

| Order confirmation | Wishlist |
| --- | --- |
| ![Order confirmation](docs/assets/order-confirmation.jpg) | ![Wishlist](docs/assets/wishlist.jpg) |

| Shopping assistant | Mobile storefront |
| --- | --- |
| ![Assistant with citation](docs/assets/chat.jpg) | ![Mobile storefront](docs/assets/mobile-home.jpg) |

| Admin dashboard | Admin orders | Admin reviews |
| --- | --- | --- |
| ![Admin dashboard](docs/assets/admin-dashboard.jpg) | ![Admin orders](docs/assets/admin-orders.jpg) | ![Admin reviews](docs/assets/admin-reviews.jpg) |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    S[Storefront<br/>React + Vite]
    A[Payload Admin<br/>/admin]
    W[Chat widget]
  end

  S -->|REST + HttpOnly cookies| C[Payload CMS<br/>Next.js]
  A --> C
  W -->|SSE| F[Agent<br/>FastAPI + LangGraph]
  C --> DB[(PostgreSQL<br/>+ pgvector)]
  C --> M[Media<br/>Blob or S3]
  C --> P[PayMongo / Stripe / COD]
  C --> L[Lalamove / flat rate]
  C --> E[Email<br/>Resend or console]
  F -->|tools| C
  F -->|RAG read| DB
  META[Messenger / Instagram] -->|signed webhook| C
  C -->|job trigger| F
```

The CMS owns every write. The storefront uses Payload's REST API for public content and
custom `/api/store/*` endpoints for carts, wishlists, checkout, orders and customer sessions.
Admin users authenticate with Payload. Customers use a separate signed, HttpOnly cookie
issued after a Google Identity credential is verified (or, locally, a mock sign-in).

Key boundaries:

| Boundary | Rule | Why |
| --- | --- | --- |
| Storefront → CMS | REST only, no direct database access | Validation, hooks, access control and audit stay in one place. |
| Agent → CMS | Tools call CMS APIs; retrieval reads `search.content_chunks` | Writes preserve CMS invariants; retrieval stays fast. |
| Payments | `PaymentProvider` interface | PayMongo, Stripe and COD share one order flow. |
| Delivery | `ShippingProvider` interface | Lalamove quotes with a flat-rate fallback. |
| Money | Integer centavos, VAT-inclusive | No floating-point drift; PHP uses two decimals. |
| Media | Storage adapter | Local files, Vercel Blob or S3 without changing collections. |

## Repository layout

```text
client/                 React 19 + Vite storefront
  src/pages/            Home, product, checkout, orders, wishlist, content pages
  src/components/       Catalog, cart, checkout, product and UI components
  src/services/         Typed CMS/agent clients
  src/contexts/         Auth and cart state
cms/                    Payload 3 + Next.js admin and API
  src/collections/      Products, orders, carts, customers, reviews, content
  src/endpoints/        Store API and webhooks
  src/commerce/         Checkout, payments, delivery, receipts, refunds, reorder
  src/search/           FTS/trigram/vector index and ranking
  src/seed/             Demo seed, v1 import, fixture import, maintenance scripts
  src/migrations/       Committed Postgres migrations
agent/                  Python 3.12 FastAPI + LangGraph assistant
infra/                  AWS CDK: agent Lambda, S3, SQS, alarms
evals/                  Search and agent datasets/results
e2e/                    Playwright end-to-end flows
docs/                   Setup, deploy, architecture, ADRs and learning notes
PLAN.md                 Product plan, phases and acceptance criteria
```

## Feature overview

### Storefront

- Home hero driven by Payload banners, with an external-image proxy and local fallback.
- Catalog with search, category, price, in-stock filters, grid/list views, sorting and
  infinite scroll.
- Product detail with image carousel, variant picker, stock/quantity limits, wishlist and
  approved reviews.
- Guest cart in an HttpOnly cookie; the guest cart merges into the customer cart on sign-in.
- Checkout with PSGC region/province/city/barangay selection, PH mobile number, consent,
  saved addresses, promo preview, flat-rate delivery and order summary.
- Order confirmation with secure token access, mock payment, cancellation, reorder, PDF
  receipt and order history.
- Mock Google sign-in locally; real Google Identity Services when a client ID is configured.
- SEO title/meta/JSON-LD, dynamic sitemap, 404 page and responsive layouts.

### Catalog and search

- 897 imported products across 57 categories with variants, prices and stock.
- FTS (`tsvector`), trigram and 1024-dimensional vector candidates fused with Reciprocal Rank
  Fusion, then reranked with exact/whole-word title boosts.
- Taglish synonyms (`kandila`, `kumot`, `baso`, `plato`, `ilaw`, etc.), typo corrections and
  material queries.
- Prefix-aware relevance filtering so nonsense queries return an empty state instead of
  unrelated products.
- 70-query regression eval scored against product titles.

### Cart, checkout and orders

- Idempotent checkout keyed by a generated idempotency key.
- 30-minute stock reservations for online payments; COD decrements stock at order creation.
- Promo validation and preview (`WELCOME10` is seeded; imported environments may also have
  `TESTCODE`).
- VAT-inclusive totals, optional promo discount, delivery quote and COD maximum.
- Guarded order status transitions, timeline events, cancellation, refund state and stock
  restoration.
- Email notification outbox (console locally, Resend when configured).
- PDF receipt generation and secure guest/customer order access.

### Admin and content

- Payload collections for products, categories, brands, media, orders, customers, carts,
  wishlists, reviews, promos, banners, pages, FAQs, policies, notifications, refunds, stock
  reservations, webhook events, conversations and audit logs.
- Role-aware admin access (`owner`, `staff`, `support`) and an audit log.
- Dashboard with revenue, order counts, status breakdown, top products and low-stock variants.
- Review moderation: submitted reviews stay pending until a staff user approves them.

### Shopping assistant and channels

- FastAPI + LangGraph assistant with product search, policy RAG citations, order status,
  checkout links, handoff and a streaming web widget.
- Deterministic local routing/templates when Bedrock is not configured; Bedrock + Titan
  adapters when credentials are present.
- Optional Langfuse tracing.
- Signed Meta webhook handling for Messenger/Instagram, with the CDK queue/worker path for
  production bursts.

## Tech stack

| Area | Technology |
| --- | --- |
| Storefront | React 19, Vite 7, TypeScript, Tailwind 4, Radix UI |
| CMS/API | Payload 3, Next.js 16, PostgreSQL 18, pgvector |
| Media | Local files, Vercel Blob or S3 |
| Search | PostgreSQL FTS + `pg_trgm` + pgvector, local hash embeddings (Titan-ready) |
| Payments | PayMongo primary, Stripe secondary, COD, mock mode locally |
| Delivery | Lalamove adapter with flat-rate fallback |
| Agent | Python 3.12, FastAPI, LangGraph, optional Bedrock/Langfuse |
| Infrastructure | AWS CDK v2, Lambda container, API Gateway, SQS, S3, CloudWatch |
| Testing | Vitest, Playwright, pytest, ruff, mypy, `pnpm audit` |

## Quick start

### Prerequisites

- Node 22 (`nvm use`)
- pnpm 10 (`corepack enable && corepack prepare pnpm@10.27.0 --activate`)
- PostgreSQL 18 with pgvector
- Python 3.12 for the assistant (optional for storefront/admin work)
- A Google OAuth web client if you want real sign-in (optional locally)

### 1. Database

```bash
brew services start postgresql@18
createdb phcommerce_dev
psql -d phcommerce_dev -c 'CREATE EXTENSION IF NOT EXISTS vector;'
```

### 2. Install

```bash
nvm use
pnpm install
```

For the assistant, create its Python environment:

```bash
cd agent
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env
cd ..
```

### 3. Environment

```bash
cp cms/.env.example cms/.env
cp client/.env.example client/.env
cp agent/.env.example agent/.env
```

Generate independent secrets:

```bash
openssl rand -hex 32   # PAYLOAD_SECRET
openssl rand -hex 32   # CUSTOMER_SESSION_SECRET
```

Set `DATABASE_URL` in `cms/.env`. Set `GOOGLE_CLIENT_ID` in both the CMS and client if you
want real sign-in; add your client origin to Google Cloud Console. Without it, local mock
sign-in is available when `ALLOW_MOCK_AUTH=true`.

### 4. Schema and data

For a quick demo database:

```bash
pnpm --dir cms dev          # first boot creates the schema in push mode
pnpm seed                   # idempotent demo seed
pnpm --dir cms search:index
```

For the real imported catalog (the fixture used by CI and the search eval):

```bash
pnpm --dir cms migrate
pnpm --dir cms import:fixture
pnpm seed
pnpm --dir cms search:index
```

To import from the original production Neon database instead:

```bash
V1_DATABASE_URL="postgresql://..." pnpm --dir cms import:v1
pnpm --dir cms search:reindex
```

To add the anonymized historical orders:

```bash
V1_DATABASE_URL="postgresql://..." pnpm --dir cms import:v1-orders
```

The CMS owner comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `cms/.env`. This local checkout
currently uses `owner@tindahan.ph` / `ChangeMe123!`; change it before sharing or deploying.

### 5. Run

```bash
pnpm dev:cms       # CMS/admin: http://localhost:3000
pnpm dev:client    # storefront: http://localhost:5173
pnpm dev:agent     # assistant: http://localhost:8002
```

If Vite chooses another client port, update `CLIENT_URL` in `cms/.env` and `agent/.env`, and
`VITE_CMS_URL` in `client/.env`, then restart. The CMS allows the configured client origin
for CORS/CSRF.

Open `http://localhost:3000/admin` for Payload.

## Environment variables

### CMS (`cms/.env`)

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL with pgvector |
| `PAYLOAD_SECRET` | yes | Payload signing secret |
| `NEXT_PUBLIC_SERVER_URL` | yes | Public CMS URL |
| `CLIENT_URL` | yes | Storefront origin for CORS/CSRF |
| `GOOGLE_CLIENT_ID` | for real sign-in | Google Identity client ID |
| `CUSTOMER_SESSION_SECRET` | yes | Customer session cookie signing |
| `MEDIA_STORAGE` | no | `local`, `vercel-blob` or `s3` |
| `BLOB_READ_WRITE_TOKEN` | standard deploy | Vercel Blob |
| `S3_BUCKET`, `AWS_REGION` | AWS deploy | S3 media bucket |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT` | optional | Custom S3 credentials/endpoint |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first seed | Initial owner account |
| `ALLOW_MOCK_AUTH` | local only | Enables mock customer sign-in |
| `ALLOW_MOCK_PAYMENTS` | local only | Enables mock payment confirmation |
| `ORDER_TOKEN_SECRET` | optional | Falls back to `CUSTOMER_SESSION_SECRET` |
| `JOBS_SECRET` | scheduler | Protects internal reservation-release jobs |
| `PAYMENTS_MODE` | no | `mock` or live provider mode |
| `PAYMONGO_*`, `STRIPE_*` | live payments | Provider credentials/webhook secrets |
| `LALAMOVE_*`, `STORE_*` | live delivery | Lalamove and pickup coordinates |
| `RESEND_API_KEY`, `EMAIL_FROM` | email | Resend; console fallback when unset |
| `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | channels | Meta webhooks/pages |
| `AGENT_URL` | assistant | Agent base URL for CMS/Meta handoff |

### Storefront (`client/.env`)

| Variable | Purpose |
| --- | --- |
| `VITE_CMS_URL` | CMS base URL |
| `VITE_GOOGLE_CLIENT_ID` | Google Identity client ID |
| `VITE_AGENT_URL` | Assistant base URL (`http://localhost:8002` locally) |

### Agent (`agent/.env`)

| Variable | Purpose |
| --- | --- |
| `CMS_URL` | CMS base URL |
| `CLIENT_URL` | Storefront URL used in checkout links |
| `USE_MOCK_LLM` | `true` for deterministic local responses |
| `BEDROCK_MODEL_ID` | Bedrock model when mock mode is off |
| `AWS_REGION` | Bedrock/SES region |
| `LANGFUSE_*` | Optional tracing |

Do not commit `.env` files. Use the hosting platform's secret manager for production.

## Data model and catalog imports

Payload owns these collections:

| Group | Collections |
| --- | --- |
| Catalog | `products`, `categories`, `brands`, `media`, `reviews`, `promos` |
| Commerce | `orders`, `refunds`, `carts`, `wishlists`, `stock-reservations`, `notifications` |
| Customers | `customers`, `conversations` |
| Content | `banners`, `pages`, `faqs`, `policies` |
| System | `users`, `audit-logs`, `webhook-events`, `embedding-jobs`, settings global |

Search chunks live outside Payload in the `search` schema, managed by committed SQL
migrations.

### Import and maintenance scripts

| Command | What it does |
| --- | --- |
| `pnpm --dir cms seed` | Idempotent demo seed; skips demo catalog when imported products exist |
| `pnpm --dir cms import:fixture` | Imports the committed 897-product catalog fixture |
| `pnpm --dir cms import:v1` | Imports the live v1 catalog from `V1_DATABASE_URL` |
| `pnpm --dir cms import:v1-orders` | Imports anonymized v1 order/customer history |
| `pnpm --dir cms images:check` | Head-checks catalog image URLs |
| `pnpm --dir cms images:check --prune --fixture` | Removes expired URLs from DB + fixture |
| `pnpm --dir cms storefront:apply` | Reapplies dionola storefront copy/banner |
| `pnpm --dir cms stock:reset` | Restores fixture stock after interrupted e2e runs |
| `pnpm --dir cms search:index` | Processes queued embedding jobs |
| `pnpm --dir cms search:reindex` | Rebuilds all search content chunks |
| `pnpm demo:reset` | Clears transient demo data, reseeds, reindexes |

The catalog fixture contains no customer PII. Orders/users are imported only in anonymized
form. Legacy images are hotlinked to `image.hm.com`; the storefront proxies them through
`/api/store/image` to avoid browser opaque-response blocking. Moving them to Blob/S3 is the
durable fix for production.

## Store API

Public read access uses Payload's REST API (`/api/products`, `/api/categories`, `/api/banners`,
etc.). Custom endpoints:

| Area | Endpoint |
| --- | --- |
| Health | `GET /api/health` |
| Auth | `POST /api/store/auth/google`, `POST /api/store/auth/mock`, `GET /api/store/auth/me`, `POST /api/store/auth/logout` |
| Cart | `GET/DELETE /api/store/cart`, `POST /api/store/cart/items`, `PATCH/DELETE /api/store/cart/items/:itemId`, `POST /api/store/cart/merge` |
| Wishlist | `GET/DELETE /api/store/wishlist`, `POST /api/store/wishlist/items`, `DELETE /api/store/wishlist/items/:productId` |
| Search/content | `GET /api/store/search`, `GET /api/store/image`, `GET /api/store/sitemap.xml`, `POST /api/store/reviews`, `POST /api/store/rag` |
| Checkout | `POST /api/store/checkout`, `GET /api/store/orders`, `GET /api/store/orders/:orderNumber`, `POST .../mock-pay`, `POST .../cancel`, `POST .../reorder`, `GET /api/store/receipts/:orderNumber`, `POST /api/store/promo`, `POST /api/store/shipping/quote` |
| Account | `GET/POST /api/store/addresses`, `DELETE /api/store/addresses/:addressId` |
| Jobs/webhooks | `POST /api/store/jobs/release-reservations`, `GET/POST /api/webhooks/meta`, `POST /api/webhooks/paymongo`, `POST /api/webhooks/stripe`, `POST /api/webhooks/lalamove` |

Customer order access accepts the signed order token from checkout or the authenticated
customer session. Guest orders cannot be read without the token.

## Checkout, payments, delivery and stock

1. The cart is server-side, keyed by an HttpOnly cookie; signing in merges it into the
   customer's active cart.
2. Checkout validates contact/address/consent, loads current variant prices, checks available
   stock minus active reservations, validates the promo, quotes delivery and calculates
   VAT-inclusive totals.
3. Online payments create an order in `pending_payment` and reserve stock for 30 minutes.
   Mock mode confirms payment from the confirmation page; production uses webhooks.
4. COD creates a `confirmed` order, decrements stock immediately and books the delivery
   adapter.
5. Paid/confirmed orders can be cancelled before preparation. Paid orders are refunded and
   stock is restored; COD orders become cancelled and stock is restored without a refund.
6. Orders carry a status timeline. `preparing → shipped → delivered` is guarded by the order
   state machine.

Provider behavior is selected behind adapters; local development uses mock payments and the
flat-rate delivery fallback unless provider credentials are present.

## Search

`cms/src/search/search.ts` runs three candidate queries:

- PostgreSQL FTS over title/body chunks,
- trigram similarity over titles,
- pgvector cosine KNN over 1024-dimensional embeddings.

Reciprocal Rank Fusion combines the lists, the two-list rule removes single-method noise,
and a final rerank boosts exact and whole-word title matches. Query normalization applies
Taglish synonyms and a small typo-correction map. Results without a real query-token match
are discarded so nonsense queries return the empty state.

Embedding generation is deterministic and local by default. Set a Bedrock/Titan model version
and provider to swap in hosted embeddings without changing the search contract.

## Shopping assistant

The FastAPI/LangGraph service exposes:

- `GET /health`
- `POST /chat/sync`
- `POST /chat` (SSE streaming)
- `POST /route`

It uses CMS search and policy retrieval, returns citations, can look up order status, can
produce checkout links, and hands off to a human when requested. Local mode uses deterministic
routing and template answers. Bedrock and Langfuse are optional.

Meta webhooks are signature-verified and recorded. The CDK stack provides the SQS queue,
DLQ, worker path, S3 bucket and alarms needed for production Messenger/Instagram traffic.

## Testing and evals

### Unit and integration tests

```bash
pnpm test                     # client + CMS Vitest suites
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm lint:agent
pnpm test:agent
```

Current local suite: 28 client tests, 22 CMS tests and 4 agent tests. Coverage thresholds are
enforced for shared money, order-token, shipping and client utility logic.

### End-to-end tests

```bash
pnpm test:e2e
```

Playwright starts the CMS and storefront itself. The 9 flows cover:

1. Guest checkout with mock payment, order-token authorization and refund cancellation.
2. Taglish/typo search, proxied images and the empty search state.
3. Category, in-stock, price filters and sorting.
4. Promo preview + COD checkout + cancellation.
5. Mock sign-in, cart merge and wishlist add/remove.
6. Signed-in checkout, saved address and order history.
7. Reorder and PDF receipt download.
8. Review submission, pending moderation and admin approval.
9. Admin login redirect and dashboard.

Use `pnpm --dir cms stock:reset` if a run is interrupted mid-order.

### Search eval

```bash
pnpm eval:search
```

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid (FTS + trigram + vector, RRF) | 1.00 | 1.00 | 1.00 |
| FTS only | 1.00 | 1.00 | 1.00 |

The dataset is `evals/search/dataset.json`; results are written under `evals/results/`.

### Agent eval

```bash
pnpm dev:agent     # in another terminal
pnpm eval:agent
```

| Metric | Result |
| --- | ---: |
| RAG citation accuracy | 1.00 |
| RAG groundedness | 1.00 |
| Tool-choice accuracy | 1.00 |

### CI

GitHub Actions runs three jobs:

- `agent`: ruff, mypy, pytest.
- `search-evals`: Postgres + migrations + fixture import + seed + search/agent evals + the
  Playwright suite.
- `verify`: `pnpm audit --prod`, lint, typecheck, coverage, client and CMS builds.

## Maintenance commands

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm audit --prod
pnpm build:client
pnpm build:cms
pnpm --dir cms migrate
pnpm --dir cms migrate:create <name>
pnpm --dir cms generate:types
```

Production uses committed migrations; local development uses Payload push mode. After any
schema change, generate and commit both the migration `.ts` and `.json` files.

## Deployment

Two profiles share one codebase; see [docs/deploy.md](docs/deploy.md) for the full matrix.

### Standard: Vercel + Neon + AWS Lambda agent

- Client and CMS as separate Vercel projects.
- Neon Postgres with pgvector.
- Vercel Blob for media (`MEDIA_STORAGE=vercel-blob`).
- Agent on Lambda behind a streaming Function URL.
- Resend for email.

### AWS serverless: Amplify + S3 + Lambda

- Amplify Hosting for the client and CMS.
- Amplify Postgres spike, falling back to Neon if direct connections/pgvector fail.
- S3 media adapter (`MEDIA_STORAGE=s3`).
- CDK stack for the agent Lambda, S3, SQS/DLQ and alarms.
- SES can replace Resend behind the notification interface.

Release checklist:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm lint:agent
pnpm test:agent
pnpm build:client
pnpm build:cms
pnpm test:e2e
pnpm eval:search
pnpm eval:agent
pnpm audit --prod
```

## Security notes

- Money is stored as integer centavos and prices are VAT-inclusive.
- Customer sessions and guest order access use signed HttpOnly cookies/tokens.
- Webhooks verify provider signatures and record events for replay inspection.
- Checkout is idempotent and revalidates prices, stock and promos server-side.
- The legacy image proxy is allowlisted to `image.hm.com`, times out after 12 seconds and
  rejects responses over 10 MB.
- Admin access is role-gated; customer records are admin-only and public reviews expose only a display name.
- Mock auth and mock payments are disabled by environment in production.
- `pnpm audit --prod` is part of CI and currently reports no known vulnerabilities.
- Never commit `.env` files or provider secrets. Rotate any credential that has been shared
  outside the deployment secret store before going live.

## Troubleshooting

| Problem | Check |
| --- | --- |
| Storefront says “Failed to fetch” | CMS may be down; check `http://localhost:3000/api/health` |
| Cart cookie is not stored | CMS and client origins must match `CLIENT_URL`; requests use `credentials: "include"` |
| Sign-in button says Google is not configured | `VITE_GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_ID`; or enable mock auth locally |
| Images return 404 | URL may have expired; run `images:check` and rely on the placeholder fallback |
| Client runs on a different port | Update `CLIENT_URL`, `VITE_CMS_URL` and `agent/.env` |
| Turbopack cannot find Next | Re-run `pnpm install`; `cms/next.config.ts` points Turbopack at the repo root |
| E2E starts with empty/odd stock | Run `pnpm --dir cms stock:reset` |
| Search eval finds no products | Import the fixture and run `search:index` before evaluating |

## Known limitations

- Live deployments are pending Vercel/AWS credentials.
- The catalog images still depend on H&M’s CDN through the proxy; production should copy
  them to Blob/S3. A few products with no surviving URL use the local placeholder.
- Live PayMongo, Lalamove, Meta and Resend credentials have not been exercised; local flows
  use mocks/signed test webhooks.
- SES email is not implemented yet; Resend or console output is used.
- Accessibility/Lighthouse gates, Sentry alerting and `gitleaks`/`pip-audit` CI steps remain
  open from the Phase 6 checklist.
- Real customer PII was deliberately not imported; only anonymized order/customer records
  exist in v2.
- The `v2.0.0` tag and final deployed recording are pending.
- The AWS Amplify Postgres spike still needs to be run in the target account.

## Further documentation

- [Product plan and acceptance criteria](PLAN.md)
- [Local setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Deployment profiles](docs/deploy.md)
- [v1 audit](docs/audit-v1.md)
- [ADRs](docs/adr/)
- [Facebook Page guide](docs/facebook-page-guide.md)
- [Phase 1](docs/learn/phase-1.md) · [Phase 2](docs/learn/phase-2.md) ·
  [Phase 3](docs/learn/phase-3.md) · [Phase 4](docs/learn/phase-4.md) ·
  [Phase 5](docs/learn/phase-5.md)

## History

The v1 dual-backend implementation (Express + ASP.NET Core + Cognito) is preserved at tag
**`v1-dual-backend`**. The v2 codebase keeps the storefront design and ports the business
rules to Payload, PostgreSQL and the AWS/Vercel deployment profiles.
