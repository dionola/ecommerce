# dionola — PH Commerce Platform

[![CI](https://github.com/dionola/ecommerce/actions/workflows/ci.yml/badge.svg)](https://github.com/dionola/ecommerce/actions/workflows/ci.yml)

A Philippine home-goods commerce platform: a React storefront, Payload CMS, guest checkout,
promo codes, COD and mock/live payment adapters, Lalamove/flat-rate delivery, English/Taglish
search, product reviews, PDF receipts, and a LangGraph assistant service (Strands on the AWS
track) used by the web widget and the Meta webhook prototype.

The catalog is the recovered **v1 dionola catalog**: 897 products, 57 categories and 2,623
working legacy image URLs. The admin dashboard also has 20 historical orders imported with
anonymized customer data.

![Guest checkout demo](docs/assets/demo.gif)

> **Status (12 December 2026, `v2` branch):** the commerce core and agent run locally and are
> covered by unit, integration and Playwright tests. **v2 is not deployed.** `ecommerce.dionola.com`
> still serves the v1 static store (S3 + CloudFront). The assistant has the 10-tool
> model-chosen loop, a Postgres checkpointer, real token streaming, citations and a price/stock
> verifier. The default is the deterministic mock provider; **no real-model run has been made**
> because this checkout has no provider credentials. Safety adapters (Bedrock Guardrails, Azure
> Content Safety, Vertex Model Armor), Postgres rate limits, a $1/day budget, a kill switch and
> Turnstile are implemented; their real cloud calls have not run. Per ADR 0024/0025 the supported
> self-hosting tracks are the Startup Stack (OpenTofu + Fly + Neon + Cloudflare), AWS (CDK;
> Strands agent on Lambda), and self-hosted (Docker Compose + Cloudflare Tunnel), all generated
> by the creation portal in `portal/` with the chatbot off by default; Azure/GCP scaffolds are
> parked. The self-hosted stack was boot-tested locally on 12 Dec 2026 (build, migrations-on-boot,
> seed + search index, guest COD checkout, chatbot profile, quick tunnel, reboot persistence);
> `cdk synth` passes in both chatbot modes and OpenTofu validates, but no cloud resource was
> created. Every eval number in this README is labelled with its mode. See
> [deploy/comparison.md](deploy/comparison.md), [docs/self-host/](docs/self-host/README.md),
> [docs/GAP_AUDIT.md](docs/GAP_AUDIT.md) and the [demo script](docs/demo-script.md).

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

This is the **local architecture today**. The model-driven agent, queue worker, Postgres
checkpointer and four deploy targets are the v2 target; they are not built yet. Real embedding
adapters and the optional reranker exist; the default is still the local hash provider until
the credentialed comparison runs. The agent's tools call the CMS, but the current router decides which tool runs.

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
  src/search/           FTS/trigram/pgvector index; local, Titan and Cohere embedding adapters
  src/seed/             Demo seed, v1 import, fixture import, maintenance scripts
  src/migrations/       Committed Postgres migrations
agent/                  Python 3.12 FastAPI + LangGraph; 10 tools, checkpointer, provider layer
infra/                  AWS CDK: agent Lambda, Aurora, Amplify, S3, SQS, alarms, budget (scaffolded)
deploy/                 AWS and startup deploy runbooks and platform config (scaffolded)
evals/                  Search, embeddings and agent datasets, runners, judge, results
e2e/                    Playwright end-to-end flows
docs/                   Setup, deploy, architecture, ADRs, gap audit and learning notes
scripts/                Repository checks (function length, future audit helpers)
.claude/skills/         Project skills: add-tool, add-eval-case, add-endpoint, add-deploy-target
CLAUDE.md               Working agreement and project skills for AI-assisted changes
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
- FTS (`tsvector`), trigram and a 1024-dimensional **local hash vector** fused with Reciprocal
  Rank Fusion, then reranked with exact/whole-word title boosts. The default vector is a
  hashed bag of words; Titan and Cohere adapters are implemented but await the comparison run.
- Taglish synonyms (`kandila`, `kumot`, `baso`, `plato`, `ilaw`, etc.), typo corrections and
  material queries.
- Prefix-aware relevance filtering so nonsense queries return an empty state instead of
  unrelated products.
- A 79-query deterministic regression eval scored against product titles, including nine
  hard paraphrase/Taglish/typo cases. Hybrid and FTS now differ, but neither beats the other
  yet (see [Testing and evals](#testing-and-evals)).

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

- FastAPI + LangGraph service with `/health`, `/chat` (SSE), `/chat/sync` and `/route`.
- The model chooses from 10 Pydantic tools (`search_products`, `get_product`, `check_stock`,
  `add_to_cart`, `get_cart`, `create_checkout_link`, `get_delivery_quote`,
  `get_order_status`, `answer_faq`, `handoff_to_human`). The keyword router is only the
  `/route` test double.
- The provider layer supports Bedrock Converse, Azure OpenAI/Foundry, Vertex AI (Gemini via
  the OpenAI-compatible endpoint) and OpenAI, with timeouts, retries, fallback and failure
  counters. The default `USE_MOCK_LLM=true` is deterministic and does **not** call tools.
- `/chat` streams real provider tokens over SSE; citations are sent before the answer text.
  The verifier checks prices and stock against tool results and replaces an unsafe answer.
- Memory is a LangGraph Postgres checkpointer keyed by `channel:user`, with turn and token
  budgets. A signed agent identity token lets a signed-in shopper check their own orders; the
  model never chooses the customer id.
- A configured provider failure returns a clear "assistant temporarily unavailable" message,
  not a silent template.
- Safety: Bedrock Guardrails, Azure Content Safety and Vertex Model Armor sit behind one
  interface; the own card/OTP and prompt-injection checks and the price/stock verifier remain.
  Input/output safety errors fail closed.
- Abuse: Postgres rate limits per IP and session on both chat paths, a $1/day token budget,
  a Postgres kill switch and Turnstile on the first web request. `/admin/status` shows spend
  and state; search keeps working when chat rests.
- Observability: OpenTelemetry exports agent spans to Langfuse when keys are set; Sentry is
  wired for the agent, CMS and storefront; `traceparent`/`x-trace-id` correlate a request.
  Empty keys make all of it a no-op.
- The Meta webhook is signature-verified and idempotent. When `WEBHOOK_QUEUE_URL` is set it
  enqueues to SQS and a worker replies asynchronously; without a queue it processes inline.
  Page-inbox echoes support human takeover, and the Send API uses Graph `v27.0` with a Bearer
  token.
- Messenger, Instagram, PayMongo, Lalamove and Resend have not been exercised against real
  sandbox accounts.

## Tech stack

| Area | Technology |
| --- | --- |
| Storefront | React 19, Vite 7, TypeScript, Tailwind 4, Radix UI |
| CMS/API | Payload 3, Next.js 16, PostgreSQL with pgvector (CI uses 17) |
| Media | Local files, Vercel Blob or S3 |
| Search | PostgreSQL FTS + `pg_trgm` + pgvector; local hash default, Titan v2 and Cohere multilingual adapters, optional Cohere rerank |
| Payments | PayMongo primary, Stripe secondary, COD, mock mode locally |
| Delivery | Lalamove adapter with flat-rate fallback |
| Agent | Python 3.12, FastAPI, LangGraph; 10 Pydantic tools, Postgres checkpointer, streaming, verifier, portable provider layer |
| Observability | Native OpenTelemetry → Langfuse; Sentry in the agent, CMS and storefront; `traceparent`/`x-trace-id` correlation |
| Infrastructure | AWS CDK v2 for the agent Lambda, Function URL, SQS, S3, CloudWatch, Aurora Serverless v2 and Amplify; synthesized but not deployed |
| Testing | Vitest, Playwright, pytest, ruff, mypy; agent coverage ≥90%, axe/Lighthouse, Semgrep, ZAP, gitleaks, pip-audit |

## Quick start

### Prerequisites

- Node 22 (`nvm use`)
- pnpm 10 (`corepack enable && corepack prepare pnpm@10.27.0 --activate`)
- PostgreSQL 17 or 18 with pgvector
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
| `MEDIA_STORAGE` | no | `local`, `vercel-blob`, `s3`, `azure` or `gcs` |
| `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_ACCOUNT`, `AZURE_STORAGE_BASE_URL` | Azure media | Blob storage; container defaults to `media` |
| `AZURE_STORAGE_CONTAINER`, `AZURE_STORAGE_QUEUE_NAME` | Azure media/queue | Blob container and Storage Queue name |
| `GCS_BUCKET`, `GOOGLE_CLOUD_PROJECT` | GCP media | GCS bucket and project |
| `PUBSUB_TOPIC`, `PUBSUB_SUBSCRIPTION` | GCP queue | Meta webhook topic/subscription names |
| `EMBEDDING_PROVIDER` | no | `local` (default), `titan` or `cohere`; reindex after changing |
| `EMBEDDING_REGION` | for Bedrock | Region for Titan/Cohere embeddings |
| `EMBEDDING_MODEL_VERSION` | no | Override the stored model version |
| `RERANKER_ENABLED` | no | `true` enables Cohere Rerank 3.5; default `false` |
| `RERANKER_REGION`, `RERANKER_MODEL_ID`, `RERANKER_TOP_N` | no | Reranker region/model/top-N; `ap-southeast-1` is not supported |
| `BLOB_READ_WRITE_TOKEN` | standard deploy | Vercel Blob |
| `S3_BUCKET`, `AWS_REGION` | AWS deploy | S3 media bucket |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT` | optional | Custom S3 credentials/endpoint |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first seed | Initial owner account |
| `ALLOW_MOCK_AUTH` | local only | Enables mock customer sign-in |
| `ALLOW_MOCK_PAYMENTS` | local only | Enables mock payment confirmation |
| `ORDER_TOKEN_SECRET` | optional | Falls back to `CUSTOMER_SESSION_SECRET` |
| `JOBS_SECRET` | scheduler | Protects internal reservation-release jobs |
| `AGENT_SERVICE_TOKEN` | assistant | Shared secret for the agent's `/api/store/agent/*` calls |
| `AGENT_IDENTITY_SECRET` | assistant | Signs the short-lived customer identity token |
| `PAYMENTS_MODE` | no | `mock` or live provider mode; use `live` with PayMongo `sk_test_` for sandbox |
| `PAYMONGO_*`, `STRIPE_*` | live payments | Provider credentials/webhook secrets |
| `LALAMOVE_*`, `STORE_*` | live delivery | Lalamove v3 key/secret, market, sender phone and coordinates |
| `LALAMOVE_DESTINATION_LAT`, `LALAMOVE_DESTINATION_LNG` | sandbox delivery | Fallback destination when an order has no lat/lng; production should geocode |
| `RESEND_API_KEY`, `EMAIL_FROM` | email | Resend; console fallback when unset |
| `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | channels | Meta webhooks/pages |
| `META_GRAPH_VERSION` | channels | Graph version; default `v27.0` |
| `WEBHOOK_QUEUE_URL` | channels | SQS queue for async Meta processing; empty processes inline |
| `AGENT_URL` | assistant | Agent base URL for CMS/Meta handoff |
| `ADMIN_TOKEN` | admin card | Must match the agent token; powers the read-only assistant status card |
| `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | no | Server/edge and browser Sentry projects; empty disables reporting |
| `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` | no | Sentry release context and sampling |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | no | Optional source-map upload; never commit the token |

### Storefront (`client/.env`)

| Variable | Purpose |
| --- | --- |
| `VITE_CMS_URL` | CMS base URL |
| `VITE_GOOGLE_CLIENT_ID` | Google Identity client ID |
| `VITE_AGENT_URL` | Assistant base URL (`http://localhost:8002` locally) |
| `VITE_TURNSTILE_SITE_KEY` | Optional Cloudflare Turnstile site key; empty hides the widget |
| `VITE_SENTRY_DSN` | Optional browser Sentry project; empty disables reporting |
| `VITE_SENTRY_ENVIRONMENT`, `VITE_SENTRY_TRACES_SAMPLE_RATE` | Sentry environment and sampling |

### Agent (`agent/.env`)

| Variable | Purpose |
| --- | --- |
| `CMS_URL` | CMS base URL |
| `CLIENT_URL` | Storefront URL used in checkout links |
| `USE_MOCK_LLM` | `true` (default) forces the deterministic mock provider |
| `LLM_PROVIDER` | `bedrock`, `azure`, `vertex` or `openai` when mock mode is off |
| `LLM_FALLBACK_PROVIDER` | Optional second provider; streams only fall back before the first token |
| `LLM_TIMEOUT_SECONDS`, `LLM_MAX_ATTEMPTS`, `LLM_RETRY_BASE_SECONDS` | Timeout and retry policy |
| `BEDROCK_MODEL_ID` | Bedrock model or inference profile |
| `AWS_REGION` | Bedrock region |
| `AZURE_OPENAI_*` | Azure endpoint, key and deployment name |
| `VERTEX_PROJECT`, `VERTEX_LOCATION`, `VERTEX_MODEL` | Vertex project, region and model; ADC by default |
| `VERTEX_ACCESS_TOKEN` | Optional local token; do not commit |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI key and model |
| `AGENT_SERVICE_TOKEN` | Shared secret for CMS internal `/api/store/agent/*` calls |
| `AGENT_IDENTITY_SECRET` | Verifies the CMS-signed customer identity token |
| `CHECKPOINT_DATABASE_URL` | LangGraph Postgres checkpointer; empty uses in-memory memory |
| `MAX_TURNS`, `MAX_TOKENS_PER_THREAD` | Conversation budgets |
| `ADMIN_TOKEN` | Protects `/admin/status` and the kill switch |
| `EVAL_DEBUG_TOKEN` | Enables `debug` tool results on `/chat/sync` for paid evals; empty disables it |
| `TURNSTILE_SECRET` | Cloudflare Turnstile server secret; empty disables the check locally |
| `RATE_LIMIT_IP_PER_MINUTE`, `RATE_LIMIT_SESSION_PER_MINUTE` | Postgres rate limits |
| `DAILY_AI_BUDGET_USD`, `LLM_INPUT_USD_PER_MILLION`, `LLM_OUTPUT_USD_PER_MILLION`, `USD_TO_PHP` | Daily spend budget and cost estimates |
| `SAFETY_PROVIDER` | `none`, `bedrock`, `azure` or `vertex` (Model Armor) |
| `BEDROCK_GUARDRAIL_*`, `AZURE_CONTENT_SAFETY_*`, `MODEL_ARMOR_*` | Provider safety configuration |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_HOST` | Langfuse OTLP tracing; empty keys disable it |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_SAMPLE_RATE` | Optional OTLP override and sampling |
| `SENTRY_DSN`, `SENTRY_TRACES_SAMPLE_RATE` | Agent Sentry project; empty disables it |
| `APP_ENV`, `APP_VERSION` | Environment/release shown in Langfuse and Sentry |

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
| Search/content | `GET /api/store/search`, `GET /api/store/search/nl`, `GET /api/store/products/:slug/similar`, `GET /api/store/image`, `GET /api/store/sitemap.xml`, `POST /api/store/reviews`, `POST /api/store/rag` |
| Checkout | `POST /api/store/checkout`, `GET /api/store/orders`, `GET /api/store/orders/:orderNumber`, `POST .../mock-pay`, `POST .../cancel`, `POST .../reorder`, `GET /api/store/receipts/:orderNumber`, `POST /api/store/promo`, `POST /api/store/shipping/quote` |
| Account | `GET/POST /api/store/addresses`, `DELETE /api/store/addresses/:addressId` |
| Agent internal | `GET /api/store/agent/identity` (customer cookie), `GET /api/store/agent/products/:slug`, `POST /api/store/agent/stock`, `GET/POST /api/store/agent/cart*`, `POST /api/store/agent/checkout-link`, `POST /api/store/agent/shipping-quote`, `GET /api/store/agent/orders/:orderNumber`, `POST /api/store/agent/handoff` |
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

Embedding generation defaults to a 1024-dimensional hashed bag of words
(`local-hash-v1:1024`). It is cheap and offline, but it is **not semantic**. The adapters in
`cms/src/search/embeddings/` also support Titan Text Embeddings v2 and Cohere multilingual v3,
both 1024 dimensions. `EMBEDDING_PROVIDER` selects one; changing it requires a full reindex,
and every query filters on `model_version` so old and new vectors never mix. The indexer
embeds first and commits the delete/insert in one transaction.

Policy RAG uses vector KNN with an FTS fallback (`ragSearch`). A Cohere Rerank 3.5 reranker is
implemented behind `RERANKER_ENABLED=false`; it is off by default because it costs ~$2 per
1,000 queries and is not available in `ap-southeast-1`. The Titan-vs-Cohere comparison is
documented in `evals/embeddings/` but has not run with real credentials.

## Shopping assistant

The FastAPI/LangGraph service exposes:

- `GET /health`
- `POST /chat/sync`
- `POST /chat` (SSE, real provider tokens in real mode)
- `POST /route` (keyword intent, kept only as the offline test double)

**How it works today:** `graph.py` runs `guardrail → agent ⇄ tools → verifier`. The provider
chooses the tools; each tool has a Pydantic schema with `extra=forbid` and a server-injected
`channel/customer_id/user_id` context. A Postgres checkpointer stores memory per
`channel:user`, with turn and token budgets. Citations are emitted before text. The verifier
rejects prices or stock claims that are not in tool results and replaces the answer with a
safe handoff message.

The default `USE_MOCK_LLM=true` deliberately exercises the graph without tools; it is not a
model evaluation. The Phase 7 harness (`evals/lib/agent.mjs`) now measures actual tool calls,
citations, handoff, p95 latency and ₱ cost against 35 RAG and 35 tool cases, but **no
real-model run has been made** because this checkout has no provider credentials. Safety
adapters, Turnstile, Postgres rate limits, the daily budget and the kill switch are implemented;
their real cloud calls still need credentials/accounts. Observability is wired: OTel spans go to
Langfuse when keys are set, Sentry covers the agent/CMS/storefront, and `traceparent`/`x-trace-id`
correlate a request; empty keys make both providers no-ops. The verified gap list is in
[docs/GAP_AUDIT.md](docs/GAP_AUDIT.md).

Meta webhooks are signature-verified and recorded. With `WEBHOOK_QUEUE_URL` set, the CMS
enqueues a small JSON event to SQS and `pnpm --dir cms channels:worker` processes it; without
a queue it processes inline. The worker calls the agent and sends through Graph `v27.0` with a
Bearer token. A new Page-inbox echo moves the conversation to human takeover. The CDK stack
provides the queue, DLQ, S3 bucket and alarms.

## Testing and evals

### Unit and integration tests

```bash
pnpm test                     # client + CMS Vitest suites
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm lint:agent
pnpm test:agent
```

The client and CMS suites are broad (32 and 71 tests); the agent has **148 pytest tests** and
**92.6% line coverage**, enforced at ≥90% (`agent/pyproject.toml`). Ruff enforces complexity ≤5 and
`scripts/check_function_length.py` enforces ≤100 lines per function. Client/CMS coverage
thresholds still cover narrow globs, not the whole app.

### Accessibility and performance

```bash
pnpm test:a11y        # axe on home, product, checkout, about, 404
pnpm test:lighthouse  # Lighthouse against the built static client
```

The axe spec fails on any **serious or critical** WCAG 2.1 A/AA violation and excludes
`aria-hidden` decorative text. Local run on 6 Dec 2026 (headless Chrome, built client):
accessibility **0.95**, best practices **0.96**, SEO **1.00**, performance **1.00**. CI gates
accessibility at ≥0.90; the other categories are warnings. These are local numbers, not a
claim about every device or network.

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

### Search eval (deterministic regression)

```bash
pnpm eval:search
```

**Label: deterministic regression, 79 cases, local hash embedding, no model calls.**

| Mode | Recall@5 | MRR | Top-1 |
| --- | ---: | ---: | ---: |
| Hybrid (FTS + trigram + hash vector, RRF) | 0.8987 | 0.8892 | 0.8861 |
| FTS only | 0.8987 | 0.9000 | 0.8987 |

The dataset is `evals/search/dataset.json`; results are written under `evals/results/`.
The hard cases now separate the modes: hybrid finds "light for reading at night" while FTS
misses it; FTS finds "something to dry off with" while the hash-vector hybrid misses it.
Neither mode wins on recall yet, and FTS has slightly better MRR. The "FTS only" baseline also
receives the Taglish synonym and typo normalisation, so the comparison is still weak. Real
Titan/Cohere embeddings and the reranker are implemented but need a credentialed eval run.

### Embedding comparison

```bash
pnpm eval:embeddings
```

The harness scores the same 79 cases against whatever provider built the index and records
provider, model version, date and metrics in `evals/results/latest-embeddings.json`. Local hash
baseline: recall@5 0.8987, MRR 0.8892, top-1 0.8861. Titan and Cohere are implemented but
**not yet run**; see `evals/embeddings/README.md` for the reindex and comparison procedure.

### Agent eval

```bash
pnpm eval:validate          # dataset gate, no agent needed
pnpm eval:test              # metric-helper tests
pnpm dev:agent              # in another terminal
pnpm eval:agent             # mock agent: real metrics recorded as skipped
EVAL_BUDGET_USD=3 pnpm eval:agent:real   # real agent with a hard USD cap
pnpm eval:judge             # LLM judge on the latest real result
```

**Label: the committed run is a mock harness check, not a model score.**

| Metric | Mock result |
| --- | ---: |
| Dataset validation | 35 RAG + 35 tools, 0 errors |
| RAG citation / handoff accuracy | skipped (`mock_llm`) |
| Tool-call accuracy | skipped (`mock_llm`) |
| p95 / ₱ per conversation | skipped (`mock_llm`) |

The suite now has **35 RAG cases and 35 tool cases** (English, Taglish, three multi-turn
conversations, unsupported policies that must hand off, out-of-scope requests, injection and
every tool). The runner calls `/chat/sync`, records the model's **actual tool calls**, argument
validity, citations, handoff/block, tokens, p50/p95 latency and ₱ cost, enforces a USD budget,
and stores the provider, model, prompt version, dataset version and date with every result.
The mock provider deliberately does not choose tools, so those metrics are recorded as
skipped, not 0.

`pnpm eval:judge` grades captured answers against their citations and tool results with a
versioned prompt (`judge-v1`). `pnpm eval:cross-provider` compares already-running agents from
an `AGENTS` JSON list. A full four-agent run costs roughly **US$2–4**; the manual
`.github/workflows/real-evals.yml` workflow requires a typed confirmation, a budget ≤ US$10
and a non-mock target, and has no automatic trigger.

### CI

GitHub Actions runs these jobs:

- `agent`: ruff (complexity ≤5), mypy, function-length ≤100, pytest with a 90% coverage gate,
  and `pip-audit`.
- `secrets`: gitleaks on the current tree (build output and test fixtures allowlisted).
- `semgrep`: `p/default`, severity ERROR.
- `search-evals`: Postgres + migrations + fixture import + seed + search/agent evals + the
  Playwright suite (including the axe spec). It uploads the latest eval JSON as an artifact.
- `lighthouse`: builds the client and gates accessibility at ≥0.90.
- `zap-baseline`: builds the static client, serves it locally, and runs an OWASP ZAP baseline.
- `verify`: frozen-lockfile install, `pnpm audit --prod`, lint, typecheck, eval dataset
  validation and metric tests, coverage, builds.

**Still not in CI:** real-model evals (manual and paid by design), a CMS/API ZAP scan (the
baseline scans the static storefront only), and project-wide coverage for the client/CMS.

## Maintenance commands

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm test:a11y
pnpm test:lighthouse
pnpm check:functions
pnpm eval:search
pnpm eval:embeddings
pnpm eval:validate
pnpm eval:test
pnpm eval:agent
pnpm eval:judge
pnpm eval:cross-provider
pnpm audit --prod
pnpm audit:agent
pnpm build:client
pnpm build:cms
pnpm --dir cms migrate
pnpm --dir cms migrate:create <name>
pnpm --dir cms generate:types
pnpm --dir cms channels:worker   # SQS Meta consumer (needs WEBHOOK_QUEUE_URL)
CDK_ACCOUNT=... CDK_REGION=ap-southeast-1 pnpm --dir infra synth
```

Production uses committed migrations; local development uses Payload push mode. After any
schema change, generate and commit both the migration `.ts` and `.json` files.

## Deployment

**Status (v3 self-hosting): three IaC profiles implemented and locally validated, none
deployed to a real account yet.** A static creation portal (`portal/`) collects shop
features — chatbot optional and off by default — into one manifest that drives every
track. Decisions: ADR 0024 (two profiles) + ADR 0025 (self-hosted); Azure/GCP scaffolds
are parked, not maintained.

See [docs/self-host/README.md](docs/self-host/README.md) for the owner-facing guide
(portal walkthrough with screenshots), [deploy/comparison.md](deploy/comparison.md) for
the profile table, and [docs/GAP_AUDIT.md](docs/GAP_AUDIT.md) for the historical audit.

| Profile | Storefront | CMS + chatbot | Database | Media / queue | LLM |
| --- | --- | --- | --- | --- | --- |
| Startup Stack | Cloudflare Pages | Payload + LangGraph agent on Fly.io (agent only if enabled) | Neon Postgres + pgvector | R2 / inline | BYOK OpenAI-compatible |
| AWS (own account) | Amplify Hosting | Payload on Amplify SSR; **Strands agent on Lambda** via CMS edge (only if enabled), SQS Meta consumer | Neon by default; Aurora Serverless v2 optional | S3 / SQS | Bedrock via IAM |
| Self-hosted | Caddy container | Docker Compose on your machine; LangGraph agent via Compose profile | Postgres + pgvector container | Local volume / S3 | BYOK OpenAI-compatible |

All infrastructure is code: OpenTofu + GitHub Actions workflows (Startup), CDK →
CloudFormation (AWS), Docker Compose + Cloudflare Tunnel (self-hosted, boot-smoked
locally 2026-12-12).

AWS specifics that the build must prove, not assume:

- Payload on Amplify SSR needs a spike (bundle size, Node runtime, cold start). The fallback
  is a Lambda container running the CMS standalone build, the pattern the Strands agent uses.
- Aurora only pauses with no connections. Use a tiny pool, lazy reservation expiry, no
  DB-touching health checks, and SQS for webhooks/embedding jobs.
- Amplify compute is outside a VPC. ADR 0019 chooses a TLS public endpoint with a restricted
  security group and a generated secret (no NAT Gateway, no RDS Proxy). Set a real
  `databaseAllowedCidr`; the synthesis default is TEST-NET.
- The Lambda Web Adapter streaming mode is configured in the stack; a real deploy is still
  needed to prove it.

The release checklist is the target gate; not every command exists yet:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm lint:agent
pnpm test:agent
pnpm check:functions
pnpm build:client
pnpm build:cms
pnpm test:e2e
pnpm test:a11y
pnpm test:lighthouse
pnpm eval:search
pnpm eval:agent
pnpm audit --prod
pnpm audit:agent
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
- `pnpm audit --prod` runs in CI; treat the result as a snapshot, not a guarantee.
- **Implemented:** Postgres rate limits per IP/session on both chat paths, a daily token/cost
  budget, a Postgres kill switch, Turnstile (when configured), the price/stock verifier, and
  Bedrock Guardrails / Azure Content Safety / Vertex Model Armor adapters.
- **Not yet:** WAF/Redis scale-stage controls, real provider-safety/Turnstile runs, and a
  spend/kill-switch widget inside the Payload dashboard (the `/admin/status` API exists).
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

These are verified gaps, not a wish list. The detailed evidence is in
[docs/GAP_AUDIT.md](docs/GAP_AUDIT.md).

**Deployment and honesty (v3 self-hosting)**

- Nothing is deployed. `ecommerce.dionola.com` still serves the v1 static store; this
  checkout has no cloud credentials for any profile.
- Startup Stack (Cloudflare Pages + Fly + Neon via OpenTofu/Actions), AWS (CDK:
  Amplify + Strands Lambda + SQS consumer + scoped CMS runtime role) and Self-hosted
  (Docker Compose + Cloudflare Tunnel templates) are implemented and locally validated
  (`tofu validate`, `cdk synth` both modes, unit suites; self-hosted boot-smoked on
  Docker). No real account has run a deploy/apply/teardown cycle yet.
- AWS blockers before turnkey: Launch Stack template/image publishing
  (`infra/scripts/publish-template.sh` covers synth+upload only), Payload-on-Amplify
  SSR spike, Strands response-streaming verification on the real runtime, Bedrock model
  access in-region, and the Aurora-vs-Neon database decision (Aurora's cheap variant
  needs a restricted `databaseAllowedCidr`; the synth default is a TEST-NET placeholder).
- The Azure and GCP Terraform scaffolds are parked (ADR 0024/0025): kept for reference,
  not maintained, absent from the portal. The `v2.0.0` tag/final recording are pending.

**Assistant**

- The default mock provider does not choose tools, so the agent eval records real-model
  metrics as skipped. The Phase 7 harness, judge, cross-provider runner and manual workflow
  exist, but **no real-model run has been made**; that needs provider credentials and a small
  budget.
- Provider safety adapters are implemented but their real cloud calls have not run. Local/CI
  uses the no-op safety provider plus the own checks.
- Turnstile is disabled when `TURNSTILE_SECRET` is empty; a real deployment needs a Cloudflare
  account and `VITE_TURNSTILE_SITE_KEY`.
- The admin status API exists; a richer spend/kill-switch widget in the Payload dashboard is a
  follow-up.
- Langfuse and Sentry are wired, but no cloud project or DSN was connected in this checkout.
  The free-tier caps, sampling and source-map upload are untested. Empty keys are a no-op.
- The Meta queue worker is a long-running process in the reference setup; on AWS the
  Strands Lambda consumes the same queue via an event-source mapping
  (`agent-strands/app/meta_consumer.py`), which is unit-tested but not yet deployed.
- The checkout link for a signed-in customer assumes the same browser session; Messenger
  signed-in checkout is not handled yet.

**Search and evals**

- The default vector is a hashed bag of words, not a semantic embedding. Titan/Cohere adapters
  are implemented, but the real comparison has not run.
- The 79-case search eval now separates hybrid and FTS, but neither wins on recall; FTS has
  slightly better MRR. The reranker is off by default.
- The agent eval now has 35 RAG and 35 tool cases, actual tool-call capture, p95 latency, ₱
  cost, an LLM judge and a cross-provider runner. The committed result is still a mock harness
  check; the real run is pending credentials and a budget.
- Client/CMS coverage thresholds cover narrow globs; the agent has a 90% gate.
- Azure/GCP targets are parked (ADR 0024); embedding providers in the supported profiles
  are the local hash default, Titan (AWS) and Cohere adapters.

**Channels, commerce and content**

- Meta uses Graph `v27.0`, a Bearer token, an SQS queue/worker and human-takeover echoes.
  Worker targets exist (long-running process; AWS Lambda consumer) but neither has run
  against a real Meta sandbox.
- PayMongo uses Checkout Session v2 and accepts both v1/v2 webhook envelopes. Lalamove uses the
  v3 quotation → order flow with `Market`, `Request-ID` and the double-CRLF signature.
- Messenger, Instagram, PayMongo, Lalamove and Resend have not run against real sandbox
  accounts. The sandbox checklist is in `docs/learn/channels-and-commerce.md`.
- Catalog images still depend on H&M's CDN through the proxy; copying them to Blob/S3 remains
  the durable fix. A few products use the local placeholder.
- Real customer PII was deliberately not imported; only anonymized order/customer records
  exist.
- CI's ZAP baseline scans the static storefront only, not the CMS API or authenticated flows.
- Gitleaks scans the current tree. The old v1 history contains findings in deleted `server/`
  files; rotating any real credential and rewriting history both need explicit approval.
- Client/CMS coverage gates still cover narrow globs; only the agent has a full 90% gate.
- The AWS Amplify SSR and Aurora connectivity spikes still need to be run in the target
  account.

## Further documentation

- [Gap audit and phase plan](docs/GAP_AUDIT.md)
- [Product plan and acceptance criteria](PLAN.md)
- [Working agreement for AI-assisted changes](CLAUDE.md)
- [Local setup](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Deployment profiles (target)](docs/deploy.md)
- [v3 self-hosting guide — portal walkthrough, Startup Stack (Fly/OpenTofu) and AWS setup](docs/self-host/README.md)
- [v3 portal technical reference](docs/v3-portal.md)
- [v1 audit](docs/audit-v1.md)
- [ADRs](docs/adr/)
- [Facebook Page guide](docs/facebook-page-guide.md)
- [LLM provider layer](docs/learn/llm-providers.md)
- [Embeddings and reranking](docs/learn/embeddings.md)
- [LangGraph agent](docs/learn/langgraph-agent.md)
- [AI safety and abuse controls](docs/learn/ai-safety-and-abuse.md)
- [Agent evals](docs/learn/agent-evals.md)
- [Observability](docs/learn/observability.md)
- [Channels and commerce](docs/learn/channels-and-commerce.md)
- [AWS deployment target](docs/learn/aws-deploy.md)
- [Startup deployment target](docs/learn/startup-deploy.md)
- [Azure deployment target](docs/learn/azure-deploy.md)
- [GCP deployment target](docs/learn/gcp-deploy.md)
- [Interview guide](docs/learn/interview-guide.md)
- [Demo script](docs/demo-script.md)
- [CV entry](docs/cv-entry.md)
- [Four-target comparison](deploy/comparison.md)
- [Optional patterns](docs/patterns/README.md)
- [Phase 1](docs/learn/phase-1.md) · [Phase 2](docs/learn/phase-2.md) ·
  [Phase 3](docs/learn/phase-3.md) · [Phase 4](docs/learn/phase-4.md) ·
  [Phase 5](docs/learn/phase-5.md)

## History

The v1 dual-backend implementation (Express + ASP.NET Core + Cognito) is preserved at tag
**`v1-dual-backend`**. The v2 codebase keeps the storefront design and ports the business
rules to Payload, PostgreSQL and the AWS/Vercel deployment profiles.
