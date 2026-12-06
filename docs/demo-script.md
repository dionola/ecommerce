# Demo script

A ~12-minute local walkthrough. Everything here runs against the checkout; there is no live v2
deployment. Say that up front. The assistant uses the deterministic mock provider by default;
a real-model demo needs provider credentials and a budget.

## Before the call

```bash
cd /Users/stephen/ecommerce

# Database
# cms/.env: DATABASE_URL=postgresql://stephen@localhost:5432/phcommerce_dev

pnpm --dir cms migrate
pnpm seed
pnpm --dir cms search:index

# Terminal 1
pnpm dev:cms

# Terminal 2
pnpm dev:agent

# Terminal 3
pnpm dev:client
```

Open `http://localhost:5173`. Test mode is documented, not announced on the storefront.

## 1. Storefront and catalog — 2 minutes

- Home page, catalog and a product detail.
- Point out the recovered catalog: 897 products, 57 categories, 2,623 legacy image URLs.
- A filter/sort and the cart drawer.
- If asked about images: some still use the H&M CDN through the allowlisted proxy; copying them
  to Blob/S3 is the durable fix.

## 2. Search — 1 minute

Search **“sandalyas”** or **“light for reading at night”**.

- Show the result and the typo/Taglish handling.
- Be honest: the vector is a local hash baseline. The 79-case eval has FTS slightly ahead on
  MRR (0.9000 vs 0.8892); real Titan/Cohere embeddings are implemented but not evaluated.

## 3. Checkout — 2 minutes

- Add an item, apply `WELCOME10`, choose COD, place the order.
- Show the order confirmation, order history and PDF receipt.
- Mention the server-side revalidation of price, stock and promo, and the 30-minute reservation
  TTL with a release job.
- Online payment is mock by default; PayMongo v2 is wired but no real sandbox call has run.

## 4. Assistant — 3 minutes

Open the chat widget and ask:

1. **“How long is shipping to Cebu?”** — cited policy answer.
2. **“Show me abacus baskets”** or **“Show me abaca baskets”** — product search.
3. **“Add the first one to my cart”** — multi-turn tool use.
4. **“I want a human”** — handoff.

Point out:

- The model chooses tools; there are 10 strict Pydantic tools.
- Citations are emitted before the answer; the verifier blocks invented prices/stock.
- The mock provider does not choose tools, so this local demo shows the graph and safe
  behaviour, not model quality. A real run needs credentials.
- `/health` shows provider, checkpoint, safety and observability.

```bash
curl -s http://localhost:8002/health | python3 -m json.tool
```

## 5. Safety and abuse — 1 minute

- Ask for a card number or an injection prompt; show the block/handoff.
- Explain the layers: provider guardrails, own injection/card checks, verifier, Postgres rate
  limits, daily budget, kill switch, Turnstile.
- `SAFETY_PROVIDER=none` locally; Bedrock Guardrails, Azure Content Safety and Model Armor are
  implemented but their cloud calls have not run.

## 6. Admin and observability — 1 minute

- `http://localhost:3000/admin`: dashboard, orders, reviews, conversations.
- `/admin/status` (bearer `ADMIN_TOKEN`) shows tokens, USD/PHP, budget, kill switch, safety,
  checkpoint, provider and observability.
- OpenTelemetry → Langfuse and Sentry are wired, but no project/DSN is connected here. Empty keys
  are a no-op; the trace id is still returned.

## 7. Tests and evals — 1 minute

```bash
pnpm test
pnpm test:agent
pnpm eval:search
pnpm eval:validate
pnpm eval:agent
```

- Agent: **148 tests, 92.58% coverage**.
- CMS **67**, client **32**.
- Search: 79 cases, hybrid/FTS recall@5 **0.8987**; FTS MRR **0.9000** vs hybrid **0.8892**.
- Agent eval: 35 RAG + 35 tool cases; the committed run is **mock** and real metrics are
  skipped, not zero.

## 8. Deployment story — 1 minute

Show `deploy/comparison.md`:

- AWS is the live target (Aurora, Amplify, Lambda, Bedrock); `cdk synth` passes.
- Startup is Cloudflare Pages + Vercel + Neon.
- Azure is Container Apps + PostgreSQL + Blob/Queue + Content Safety; `terraform validate`
  passes.
- GCP is Cloud Run + Cloud SQL socket + GCS/Pub/Sub + Vertex + Model Armor; `terraform validate`
  passes.

Then say the honest line: **none is deployed**, `ecommerce.dionola.com` still serves v1, and
there is no real-model or sandbox result yet. The next proof is a deploy and a real eval, not
another slide.

## Fallbacks

- **Agent won't start:** check `agent/.env`, Postgres, and `pnpm test:agent`; the mock path
  works without provider credentials.
- **CMS won't start:** check `DATABASE_URL`, run migrations, and `pnpm --dir cms search:index`.
- **Search empty:** run `pnpm seed` and the indexer.
- **Chat 403:** Turnstile is enabled; set a site key or clear `TURNSTILE_SECRET` locally.
- **Chat 429/503:** rate limit/budget/kill switch; check `/admin/status`.
- **No citations:** the mock provider does not choose tools; this is expected.

## Do not claim

- A real-model score or a provider comparison.
- A cloud deployment, custom domain or cutover.
- Real Meta/PayMongo/Lalamove sandbox verification.
- Production p95 or "semantic search works" while the hash vector is the default.
