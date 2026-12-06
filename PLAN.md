# PH Commerce Platform — v2 Plan

Status: **commerce core implemented locally. Phase 4 is a deterministic prototype, not complete; live deployments and provider keys are pending external accounts.** Verified gaps and the v2 phase plan: [`docs/GAP_AUDIT.md`](docs/GAP_AUDIT.md).
Owner: Stephen (`dionola`)
Starting point: `v1-dual-backend` (tagged 2026-12-04)
Audit: [`docs/audit-v1.md`](docs/audit-v1.md)

This plan is deliberately explicit about **acceptance criteria** and about **what I will explain at the end of each phase**. We do not start a phase until the previous phase's learning quiz has been answered and corrected.

---

## 1. Product in one sentence

A Philippine storefront with Payload CMS, PayMongo/COD/Stripe checkout, Lalamove delivery, hybrid Taglish search, and a LangGraph shopping assistant that works on the web, Messenger, and Instagram — deployed on Vercel + AWS, with published evals.

## 2. Target architecture

```mermaid
flowchart LR
  subgraph Browser
    S[Storefront<br/>React + Vite]
    A[Payload Admin<br/>Next.js]
    W[Chat widget]
  end

  subgraph Vercel
    S -->|REST /api/store| C[Payload CMS<br/>Next.js + REST]
    A --> C
  end

  subgraph AWS
    W -->|SSE| F[Agent Lambda<br/>FastAPI + LangGraph<br/>Lambda Web Adapter]
    M[Messenger / Instagram] --> API[API Gateway]
    API --> Q[SQS]
    Q --> H[Webhook worker]
    H --> F
    F --> B[Bedrock<br/>Claude + Titan]
    F --> L[Langfuse]
    E[SQS embed jobs] --> EW[Embed worker]
    EW --> B
    SCH[EventBridge] --> JOB[Reservation / low-stock jobs]
  end

  C -->|embedding hooks| E
  C --> DB[(Neon Postgres<br/>+ pgvector)]
  F -->|retrieval read| DB
  F -->|tools via internal API| C
  M --> H
  S -->|PayMongo / Stripe webhooks| C
  C --> PM[PayMongo]
  C --> ST[Stripe]
  C --> LL[Lalamove]
  C --> R[Resend email]
  C --> V[Vercel Blob media]
```

**Boundaries**

- `client/` and `cms/` are separate Vercel projects. The CMS owns all writes.
- `agent/` never writes business tables directly. It reads `content_chunks` for retrieval and calls the CMS internal API for carts, orders and checkout links.
- `infra/` is the only place AWS resources are created.
- One Postgres database (Neon) with pgvector, shared by Payload and retrieval. Payload migrations own the schema; the vector table is added by a reviewed SQL migration.

## 3. Repo layout

```text
client/                 React 19 + Vite 7 storefront
cms/                    Payload 3 (Next.js) admin + REST API
agent/                  Python 3.12, FastAPI, LangGraph
infra/                  AWS CDK v2 (TypeScript)
evals/                  Versioned datasets + pytest runners + published results
docs/                   Architecture, ADRs, setup, deploy, learn, Facebook guide
scripts/                Seed, demo reset, backfill, release checks
.github/workflows/      CI/CD
PLAN.md                 This file
```

## 3a. Two deployment profiles, one codebase

The product is implemented once. Infrastructure and provider adapters are selected per
profile; features, schema, tests and evals are shared.

| | `standard` (documented) | `aws-serverless` |
| --- | --- | --- |
| Storefront | Vercel | AWS Amplify Hosting |
| CMS | Vercel | AWS Amplify Hosting (Next SSR) |
| Database | Neon Postgres + pgvector | Amplify Postgres if direct connection + pgvector pass the spike; otherwise Neon (fallback: Aurora Serverless at 0 ACU) |
| Media | Vercel Blob | S3 via Payload S3 adapter |
| Agent | Lambda container + Web Adapter | Lambda container + Web Adapter (AgentCore optional later) |
| Webhooks / jobs | API Gateway + SQS + EventBridge | API Gateway + SQS + EventBridge |
| Email | Resend | SES |
| Secrets | Vercel env | AWS Secrets Manager |

**Amplify caveat:** the new Amplify bundles Postgres/auth/data API into a flat monthly
plan, not metered pay-per-use. The AWS profile will spike Payload against Amplify Postgres
(including pgvector and migrations). If that fails, it falls back to Neon so idle cost stays
near zero. A small monthly Amplify plan is acceptable if it materially simplifies hosting.

**Auth:** Amplify Auth/Cognito is not added. Customers keep the Google → CMS session; admin
keeps Payload auth. This avoids two customer identity systems.

## 4. Decisions taken in this plan

These are defaults; change them at approval time if you disagree.

| Decision | Choice | Why |
| --- | --- | --- |
| Money | Integer **centavos**, never floats | Avoids rounding bugs; PHP has 2 decimals. |
| VAT | Prices are VAT-inclusive; store `vat_centavos` breakdown (12%) | Required by PH pricing norms; receipts must show it. |
| Customer auth | Google Identity Services → CMS-issued httpOnly session JWT; guests allowed | Payload auth is kept for admin only; avoids Cognito and password support. |
| Admin auth | Payload `users` collection | Payload gives sessions, RBAC hooks, audit hooks. |
| Carts | Server-side carts keyed by customer or anonymous session; merge on login | Works for guest checkout and agent tools. |
| Stock | Reserve at checkout (30 min TTL), convert on payment, release on expiry | Fixes v1's permanent stock leak. |
| Orders | Explicit state machine + event timeline | Makes webhooks, refunds and admin actions auditable. |
| Search | Postgres FTS + `pg_trgm` + pgvector, fused with RRF (k=60) | One SQL-backed API for storefront and agent. |
| Embeddings | Bedrock Titan Text Embeddings V2, 1024 dims, model version stored | Cheap, AWS-native, versionable. |
| Agent | LangGraph with router, tool, guardrail and answer nodes; Postgres checkpointer | Explicit graph is explainable in interviews. |
| Chat transport | SSE from a Lambda Function URL via Lambda Web Adapter | Real streaming without API Gateway buffering. |
| Messaging | Meta webhooks → API Gateway → SQS → Lambda → agent | Buffers bursts, retries, DLQ. |
| Email | Resend + outbox table with retries | Simple templates; SES sandbox is a demo risk. |
| Media | Vercel Blob via Payload storage adapter | Same platform as CMS, image sizes generated on upload. |
| Observability | Langfuse (agent), Sentry (all three runtimes), CloudWatch alarms | Traces, cost, errors, infra signals. |
| AWS region | `ap-southeast-1` (Singapore), Bedrock cross-region profile if needed | Lowest latency to PH. |

## 5. Non-negotiable engineering rules

- TypeScript `strict`; Python `mypy` (strict on app code) and Ruff; PEP 8.
- Cyclomatic complexity ≤ 5 and ≤ 100 lines per function, enforced by ESLint and Ruff (`C901`, `PLR0915`).
- ≥ 90% line coverage per package, enforced in CI.
- Every webhook: signature verification + idempotency key + replay-safe handler.
- Every public API and chat endpoint: rate limit; checkout and chat session start also get Turnstile.
- No secret in git. `.env.example` in every app; real secrets in Vercel/AWS Secrets Manager.
- No provider price or stock value may come from an LLM. Tools are the only source.
- Every PR: lint → typecheck → tests → build; evals run when `agent/`, prompts, `evals/`, or search code changes.
- Small functions and boring code over clever abstractions.

---

## 6. Phase 1 — Cleanup, Payload CMS, storefront wired, deployed

**Goal:** a deployed storefront reading real products from Payload, with Google sign-in, guest carts, and a usable admin. No payments yet.

### Steps and acceptance criteria

1. **Repository cleanup** (partly done before approval)
   - Remove `server/`, `server-dotnet/`, `api/`, root `vercel.json`, `.vercelignore`, root `.python-version`.
   - Delete Cognito/Amplify auth, `/admin/*` pages, and Express service clients from `client/`.
   - Remove duplicate lockfiles; regenerate the workspace lock.
   - **Acceptance:** `rg "server/|cognito|amplify|/admin" client` returns only intentional references; `pnpm install && pnpm build` passes; repo checkout is < 20 MB; `v1-dual-backend` tag still resolves.
2. **Workspace foundations**
   - `pnpm-workspace.yaml` = `client`, `cms`, `infra`; shared ESLint/Prettier/tsconfig; env examples.
   - ESLint rules for `complexity` and `max-lines-per-function`; Ruff/mypy config prepared.
   - CI skeleton: install, lint, typecheck, test, build.
   - **Acceptance:** CI green on a no-op PR; complexity rule fails a deliberately complex fixture; `.env.example` documents every variable.
3. **Neon + Payload scaffold**
   - `cms/` Next.js + Payload 3, `@payloadcms/db-postgres`, Vercel Blob storage, migrations enabled, `payload.config.ts` validated at boot.
   - Collections: `users`, `customers`, `media`, `categories`, `brands`, `products`, `variants` (array or collection), `banners`, `promos`, `pages`, `faqs`, `policies`, `settings`.
   - Admin roles `owner` / `staff` / `support` with access functions; audit-log collection fed by `afterChange`/`afterDelete` hooks.
   - **Acceptance:** fresh DB migrates from zero; create/edit/delete product and media in admin; role matrix tests pass (support cannot change prices, staff cannot manage users, owner can); audit rows contain actor, action, collection, document id, before/after diff.
4. **Seed catalog**
   - `scripts/seed.ts` uses Payload local API; 30–40 products with variants, stock, categories, 2–4 images each, banners, promos, FAQ and policy documents.
   - Images: curated set fetched once from the v1 tag and uploaded to Blob; not committed to git.
   - **Acceptance:** `pnpm seed` is idempotent; demo catalog renders; total repo size stays small; `pnpm demo:reset` restores it.
5. **Storefront data layer**
   - Typed CMS client (`client/src/lib/cms.ts`), TanStack Query, Zod-parsed responses, error normalization.
   - Replace `client/src/services/*`; remove API_BASE/Cognito assumptions.
   - **Acceptance:** list/detail/category pages use CMS data; no direct `fetch` outside the client module; network errors show retry states.
6. **Storefront UI refactor**
   - Home, catalog with filters/sort/pagination, product detail with variant picker and stock, cart sheet, wishlist, account shell, 404/error pages.
   - Keep the existing monochrome design language; mobile-first.
   - **Acceptance:** all v1 storefront routes exist (except admin); variant selection changes price/stock; keyboard navigation works; loading/empty/error states covered by tests.
7. **Customer auth + guest carts**
   - Google Identity Services button; CMS endpoint verifies the Google credential, upserts `customers`, sets an httpOnly session cookie.
   - Anonymous cart cookie + server cart; merge on login; wishlist requires login.
   - Data Privacy Act consent stored with timestamp and policy version.
   - **Acceptance:** guest can add to cart and reach checkout shell; login merges cart without duplicates; logout preserves guest cart; session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`; CSRF token required on mutations.
8. **Baseline quality**
   - Meta tags/OG, sitemap, JSON-LD, image `srcset` via Payload sizes, 404/error boundaries.
   - axe checks and Lighthouse mobile budgets in CI.
   - **Acceptance:** Lighthouse mobile performance ≥ 85 on home/PDP; no serious axe violations; sitemap includes all published products; structured data validates.
9. **Deploy**
   - Vercel projects `client` and `cms`, Neon production branch, custom domains, health endpoints, Sentry projects.
   - **Acceptance:** production URL serves seeded catalog and admin login; `/api/health` checks DB; deploy is reproducible from `main`.
10. **Learning gate**
    - `docs/learn/phase-1.md`: Payload request lifecycle, collection/access/hook model, cookie auth, data layer, deploy topology.
    - 5–10 interview questions + 10-question quiz.
    - **Acceptance:** you answer the quiz; I correct it before Phase 2.

**Phase 1 demo:** open the deployed store, browse a product, sign in with Google, add to cart as a guest, log in, see the cart merge, edit the product in Payload, refresh the store.

---

## 7. Phase 2 — Payments, delivery, orders

**Goal:** a real order lifecycle: reserve stock, pay with PayMongo (GCash/Maya/card), COD, Stripe secondary, Lalamove delivery, refunds, emails, receipts.

### Steps and acceptance criteria

1. **Money and tax module**
   - `money.ts`: centavos arithmetic, VAT-inclusive breakdown, discount allocation, rounding tests.
   - **Acceptance:** property tests for totals; receipt shows subtotal, discount, shipping, VAT (included), total; no float arithmetic in order code.
2. **PH checkout data**
   - PSGC dataset pinned with attribution; region → province → city → barangay picker; PH mobile validation (`+63` / `09`); address book.
   - **Acceptance:** every PSGC level filters the next; invalid numbers rejected client and server; address snapshots are stored on the order.
3. **Server carts + stock reservations**
   - Cart endpoints; `stock_reservations` table; available stock = on-hand − active reservations; 30-minute TTL; expiry job.
   - **Acceptance:** two concurrent checkouts cannot oversell; abandoned checkout releases stock after TTL; paid order converts reservation to a stock movement; tests cover race conditions.
4. **Checkout**
   - Guest and logged-in checkout; idempotency key per attempt; Turnstile; COD toggle; consent checkbox; promo validation server-side.
   - **Acceptance:** double-click creates one order; tampered totals are rejected; consent is required; COD orders skip payment and enter `confirmed`.
5. **Payment providers**
   - `PaymentProvider` interface: `createCheckout`, `verifyWebhook`, `refund`, `expire`.
   - PayMongo (GCash, Maya, cards), Stripe Checkout, COD. Webhooks with signature verification and `webhook_events` idempotency.
   - **Acceptance:** PayMongo test GCash payment marks the order paid exactly once; replayed webhook is a no-op; Stripe still works; COD never calls a provider; refund creates a provider refund and an audit event.
6. **Order state machine**
   - `pending_payment → paid → preparing → shipped → delivered`, plus `cancelled`, `refunded`, `payment_failed`; guarded transitions; timeline events.
   - **Acceptance:** illegal transitions rejected; customer can cancel only before paid/prepared; every transition is auditable; admin UI cannot bypass the machine.
7. **Delivery**
   - `ShippingProvider`: Lalamove quote/booking + flat-rate fallback; webhook signature/idempotency; tracking number and status mapping.
   - **Acceptance:** quote appears at checkout; booking creates a Lalamove order; webhook moves the order to shipped/delivered; failed booking falls back to flat rate and alerts.
8. **Notifications + receipt**
   - Resend templates for placed/paid/shipped/delivered; outbox with retry; PDF receipt generated server-side and downloadable by the owner.
   - **Acceptance:** emails send once per event; retries capped; receipt totals match the order; unauthorized download returns 404/403.
9. **Admin operations**
   - Orders list/detail, refunds with reason, low-stock alerts, sales dashboard (revenue, top products, orders by status).
   - **Acceptance:** dashboard numbers match SQL fixtures; low-stock threshold configurable; refund requires a reason and permission.
10. **E2E + learning gate**
    - Playwright: browse → search → cart → PayMongo test checkout → order visible in Payload.
    - **Acceptance:** e2e passes against staging; `docs/learn/phase-2.md` + quiz.

**Phase 2 demo:** guest checkout with GCash test mode, order paid and visible in Payload, stock reserved then converted, receipt PDF, Lalamove sandbox quote.

---

## 8. Phase 3 — Hybrid search, embeddings, search evals

**Goal:** Taglish- and typo-tolerant product search that the storefront and agent share, with published relevance numbers.

### Steps and acceptance criteria

1. **Vector schema**
   - `CREATE EXTENSION vector`; `content_chunks` (source type/id, chunk index, text, metadata, embedding `vector(1024)`, model version, content hash, timestamps); HNSW cosine index; unique constraint.
   - **Acceptance:** migration is reversible; re-running is safe; `EXPLAIN` shows the vector index for top-k queries.
2. **Embedding pipeline**
   - Payload `afterChange`/`afterDelete` hooks enqueue SQS jobs; worker chunks, embeds with Titan, upserts, skips unchanged hashes; backfill command.
   - **Acceptance:** editing a product re-indexes within 2 minutes locally/within 5 in AWS; deleting removes chunks; model-version bump re-embeds without mixing versions; duplicate jobs are idempotent.
3. **Search API**
   - `GET /api/store/search?q=&filters=`: FTS (`simple` config) + `pg_trgm` similarity + vector KNN; RRF merge; Taglish normalization/synonym map; in-stock/category/price filters; pagination.
   - **Acceptance:** one endpoint serves both storefront and agent; typo and Taglish fixtures return expected products; empty/whitespace queries return a stable default; p95 < 300 ms at demo scale.
4. **Storefront search**
   - Debounced search bar, suggestions, filter chips, result counts, empty/error states, analytics event.
   - **Acceptance:** URL reflects query/filters; back/forward restores state; screen-reader labels; no layout shift.
5. **Search eval**
   - `evals/search/`: ≥ 50 queries (English, Taglish, typos), judgments, runner computing recall@5/@10 and MRR; baseline FTS-only vs hybrid.
   - **Acceptance:** results committed to `evals/results/`; README table generated; CI runs on search/embedding changes and fails on regression beyond agreed threshold.
6. **Learning gate**
   - `docs/learn/phase-3.md`: RRF, tsvector/trigram, HNSW, chunking, model-version strategy.
   - **Acceptance:** quiz corrected before Phase 4.

**Phase 3 demo:** search "may pang gift ba kayo" / "sandalyas" with a typo and get relevant products; show eval table comparing FTS vs hybrid.

---

## 9. Phase 4 — Agent, web chat, RAG, Langfuse, agent evals

**Goal:** a grounded LangGraph assistant with tools, citations, memory, streaming, traces and published evals.

### Steps and acceptance criteria

1. **Agent service scaffold**
   - FastAPI, Pydantic settings, `/health`, structured logging, Dockerfile, Lambda Web Adapter config, local run instructions.
   - **Acceptance:** boots with env example; health returns model/DB/index status; container runs locally and in Lambda.
2. **LangGraph**
   - Nodes: `guardrail → router → (browse | faq | order_status | handoff) → tools → answer → guardrail`.
   - Postgres checkpointer; thread id = channel + user; per-channel memory retention.
   - **Acceptance:** graph diagram matches code; invalid intent routes to handoff; memory survives process restart; max-turn and token budgets enforced.
3. **Tools**
   - `search_products`, `get_product`, `check_stock`, `add_to_cart`, `get_cart`, `create_checkout_link`, `get_delivery_quote`, `get_order_status`, `answer_faq`, `handoff_to_human`.
   - Pydantic input/output; CMS internal service token; customer/channel identity injected server-side, never taken from the model.
   - **Acceptance:** tool schemas reject extra fields; no tool returns fabricated values; checkout link opens a prefilled storefront cart; add-to-cart respects stock.
4. **RAG + guardrails**
   - Chunk FAQ/policy docs; top-k with metadata filters; citations; confidence threshold → “I’m not sure” + handoff; price/stock output verifier; prompt-injection checks; no payment details.
   - **Acceptance:** shipping question returns a policy citation and link; low-confidence query offers a human; numbers in answers appear in tool/RAG context; injection fixtures are refused.
5. **Web chat widget**
   - Accessible widget in the storefront, SSE streaming, session start + rate limit + Turnstile, transcript persistence, handoff CTA.
   - **Acceptance:** first token < 2 s at demo scale; reconnect resumes; keyboard/screen-reader usable; rate limit returns a friendly message.
6. **Observability**
   - Langfuse traces per turn (tokens, cost, latency, tools, retrieval); Sentry for errors; CloudWatch alarms.
   - **Acceptance:** one trace per conversation turn; cost visible in dashboard; failures include trace id.
7. **Agent evals**
   - `evals/rag/` (groundedness, correctness, citation accuracy) and `evals/tools/` (tool-choice accuracy) with ≥ 30 cases each, English + Taglish.
   - **Acceptance:** results stored with model/prompt/dataset versions; README table; CI runs on agent/prompt/eval changes.
8. **Deploy**
   - CDK stack: agent Lambda container, Function URL streaming, CloudFront domain, secrets, alarms.
   - **Acceptance:** deployed widget answers and streams; cold start < 8 s; rollback documented.
9. **Learning gate**
   - `docs/learn/phase-4.md`: graph/router, tool contracts, RAG, guardrails, checkpointer, eval runner.
   - **Acceptance:** quiz corrected before Phase 5.

**Phase 4 demo:** ask “Magkano shipping sa Cebu?” → cited answer; ask for a product → search + checkout link; show Langfuse trace and eval table.

---

## 10. Phase 5 — Messenger and Instagram

**Goal:** the same agent answers DMs, with human takeover and per-channel controls.

### Steps and acceptance criteria

1. **Meta connection**
   - App/webhook verify token; `X-Hub-Signature-256` verification; page/IG account link stored in Payload settings; tokens in Secrets Manager.
   - **Acceptance:** invalid signature rejected; verification handshake works; tokens never returned by the API.
2. **Ingress pipeline**
   - API Gateway → SQS → webhook worker; dedupe by message id; retries + DLQ; fast 200 to Meta.
   - **Acceptance:** duplicate delivery is a no-op; burst of 1,000 events drains without loss; DLQ alarm.
3. **Messenger + Instagram send/receive**
   - Text, quick replies, links; typing indicator; per-channel on/off; tone English/Taglish/Tagalog.
   - **Acceptance:** message from a test page gets a grounded reply; checkout link opens the store; channel off returns silence.
4. **Identity + memory**
   - Map PSID/IGSID to conversation; optional account linking; memory per user per channel; PII retention policy.
   - **Acceptance:** same user on web and Messenger gets separate memory unless linked; deletion request removes transcripts.
5. **Human takeover + inbox**
   - Conversation inbox in Payload; assign to staff; bot pauses; resume bot; canned replies; audit.
   - **Acceptance:** takeover stops automated replies within one message; resume works; support role can reply but not change settings.
6. **Learning gate**
   - `docs/learn/phase-5.md` + non-technical `docs/facebook-page-guide.md`.
   - **Acceptance:** guide lets a non-engineer connect a Page; quiz corrected before Phase 6.

**Phase 5 demo:** send a Messenger DM, get a cited shipping answer, receive a checkout link, take over in Payload, reply manually.

---

## 11. Phase 6 — Polish and proof

**Goal:** the repo and demo are reviewer-ready: README with GIF, architecture, eval results, ADRs, accessibility/performance, security.

### Steps and acceptance criteria

1. **Admin extras**
   - Product reviews with moderation; staff role matrix finalized; audit log viewer; dashboard polish.
   - **Acceptance:** only approved reviews render; role tests pass; audit log filterable.
2. **Quality pass**
   - SEO/OG/sitemap/structured data; image srcset; WCAG AA fixes; Core Web Vitals; 404/error pages.
   - **Acceptance:** Lighthouse mobile ≥ 90 performance/accessibility on home/PDP; zero serious axe issues; all images have dimensions/alt.
3. **Demo reliability**
   - Seed + demo reset; synthetic orders; demo script; health checks; Sentry alerts.
   - **Acceptance:** one command restores a good-looking demo; reset is idempotent; demo script runs start to finish.
4. **Documentation**
   - README with demo GIF, architecture diagram, eval table, quickstart, deploy links.
   - ADRs for Payload, Neon/pgvector, money, auth, payments, search/RRF, agent/Lambda, email, observability.
   - `docs/setup.md`, `docs/deploy.md`, `docs/architecture.md`, Facebook guide.
   - **Acceptance:** a new developer can run client+cms+agent locally from docs; every major decision has an ADR with alternatives/trade-offs.
5. **Security and CI**
   - Secret scan, dependency audit, headers/CSP, webhook replay tests, rate-limit tests, bot protection, least-privilege IAM.
   - **Acceptance:** no high/critical vulns; gitleaks clean; all webhook tests include invalid signature and replay cases.
6. **Final proof**
   - Playwright: browse → Taglish search → cart → PayMongo test checkout; chat → checkout link.
   - CI green; eval results published; tag `v2.0.0`.
   - **Acceptance:** definition of done below is demonstrated end to end in a recording.

**Definition of done:** a customer finds a product with a Taglish search, asks the chatbot about shipping (answer has a citation), gets a checkout link in Messenger, pays with GCash in PayMongo test mode, and the order appears in Payload. CI is green and eval results are in the README.

---

## 12. CI/CD shape

```text
PR:
  changes ─┬─ lint (ts, py)
           ├─ typecheck (tsc, mypy)
           ├─ unit tests + coverage gate (client, cms, agent) ≥ 90%
           ├─ build (client, cms, agent image)
           ├─ security (gitleaks, pnpm audit, pip-audit)
           ├─ e2e smoke (mocked payment) + axe
           └─ evals (only if agent/prompts/search/evals changed)

main:
  deploy preview/prod (Vercel + CDK) after CI
  nightly: full Playwright against staging + Lighthouse

release:
  tag v2.x, publish eval results
```

Coverage is measured per package. Generated shadcn primitives and Payload-generated files are excluded explicitly, not silently. Complexity and function-length rules run as lint errors.

## 13. Environments and secrets

| Secret | Where |
| --- | --- |
| `DATABASE_URL`, `PAYLOAD_SECRET` | Vercel env (CMS) |
| Google client ID/secret | Vercel env |
| PayMongo secret + webhook secret | Vercel env / AWS Secrets Manager |
| Stripe secret + webhook secret | Vercel env |
| Lalamove key/secret | Vercel env |
| Resend key | Vercel env |
| AWS account via OIDC | GitHub Environment |
| Bedrock/Langfuse/Sentry keys | AWS Secrets Manager / Vercel env |
| Meta app secret + page tokens | AWS Secrets Manager |

Every app ships `.env.example`; CI fails on committed secrets.

## 14. What I need from you (can arrive per phase)

- **Now:** approve this plan (or list changes).
- **Phase 1:** Vercel + Neon + Google OAuth accounts; desired domain; demo brand/niche (default: Filipino home & lifestyle goods); confirmation that the existing catalog images may be replaced with a curated demo set.
- **Phase 2:** PayMongo test keys, Stripe test keys, Lalamove sandbox keys, Resend key.
- **Phase 4:** AWS account + Bedrock model access, Langfuse keys.
- **Phase 5:** Meta developer app + test Page/IG account.
- **Budget:** a monthly cap for Bedrock/Langfuse/Neon (default target: under US$30 while demoing).

## 15. Open decisions (defaults chosen, tell me if you want otherwise)

1. **Repo history size.** History still contains the 2.58 GB image dump, so full clones remain slow. Default: keep history and the v1 tag; use shallow clones. Alternative: rewrite history to drop `server/images` (rewrites the tag and requires a force-push).
2. **Email provider.** Default Resend. Alternative: SES.
3. **AWS region.** Default `ap-southeast-1`. Alternative: `us-east-1` if Bedrock model access is easier.
4. **Customer auth.** Default custom Google session (httpOnly cookie), Payload auth admin-only. Alternative: Auth.js or full Payload customer auth.
5. **Catalog niche.** Default Filipino home & lifestyle. Alternative: keep the v1 catalog category if you tell me what it was.
6. **Visual direction.** Default keep the v1 monochrome, zero-radius look; add a PH commerce accent color only for status/urgency.

## 16. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Payload + custom pgvector SQL conflicts | One reviewed migration; disable schema push in production; integration test from zero. |
| Vercel function limits (body/time) | Webhooks stay thin; heavy jobs to SQS/Lambda; no long PDF generation in request path. |
| PayMongo/Lalamove sandbox access delays | Build against interfaces + recorded fixtures; e2e runs when keys exist. |
| Meta app review / Page permissions | Test with app admins first; document production review steps. |
| Bedrock quota/cost | Small eval sets, caching, token caps, alarms, configurable model. |
| 90% coverage on UI | Test behavior through RTL, exclude generated primitives explicitly, keep components small. |
| Large v1 history | Shallow clone locally; optional history rewrite decision above. |

## 17. Learning contract

At the end of every phase I write `docs/learn/phase-N.md` with:

1. a walkthrough of the key code paths, with file references;
2. design decisions, alternatives, trade-offs;
3. 5–10 likely interview questions with strong answers;
4. a short quiz.

You answer the quiz. I correct it and fill gaps. **No next phase starts before that.**
