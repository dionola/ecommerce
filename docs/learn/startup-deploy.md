# Startup deployment target

**Status:** scaffolded in Phase 11, **not deployed**. This checkout has no Vercel, Neon or
Cloudflare credentials, so no project was created and no live URL was tested.

## What it is

The cheap test cycle:

```text
Cloudflare Pages (Vite storefront)
        │ VITE_CMS_URL / VITE_AGENT_URL
        ▼
Vercel CMS (Payload + Next.js)
        │ DATABASE_URL
        ▼
Neon PostgreSQL + pgvector
        ▲
Vercel agent (FastAPI/ASGI, streaming)
```

- `deploy/startup/README.md` is the step-by-step runbook.
- `deploy/startup/wrangler.toml` deploys `client/dist` to Cloudflare Pages.
- `cms/vercel.json` and `agent/vercel.json` pin the framework and Singapore region.
- `agent/pyproject.toml` declares `[tool.vercel] entrypoint = "app.main:app"`.
- `deploy/startup/neon.sql` installs `vector` and `pg_trgm`.

## Why it is used here

- It exercises the same CMS, agent, schema and storefront without AWS.
- Cloudflare Pages, Vercel Hobby and Neon Free are the cheapest credible combination for a
  demo.
- Vercel Python now runs ASGI apps with streaming and a 300 s Hobby duration, which is enough
  for one agent turn.
- The target is disposable: deploy → test → record → destroy, so it does not add permanent
  spend.

## Configuration highlights

### Cloudflare Pages

- Build: `pnpm --dir client build`.
- Output: `client/dist`.
- `client/public/_redirects` sends unknown paths to `index.html`.
- `client/public/_headers` adds nosniff, referrer and permissions headers.
- Set `VITE_CMS_URL`, `VITE_AGENT_URL`, optional Turnstile/Sentry keys at build time.

### Vercel CMS

- Root directory `cms`, framework Next.js, region `sin1`.
- Build `pnpm build`, install `pnpm install --frozen-lockfile`.
- Required env: `DATABASE_URL`, `PAYLOAD_SECRET`, `CUSTOMER_SESSION_SECRET`,
  `NEXT_PUBLIC_SERVER_URL`, `CLIENT_URL`, `MEDIA_STORAGE`, `EMBEDDING_PROVIDER`,
  `AGENT_*`, `META_*`, payment/delivery keys and observability keys.
- Media: Vercel Blob (`BLOB_READ_WRITE_TOKEN`) or R2 via the S3 adapter.
- Run migrations and seed once against Neon; then `search:index`.

### Vercel agent

- Root directory `agent`, entrypoint `app.main:app`, region `sin1`.
- `vercel.json` sets `maxDuration: 300` for `app/main.py`.
- Set `USE_MOCK_LLM=false`, provider credentials, `CMS_URL`, `CLIENT_URL`,
  `CHECKPOINT_DATABASE_URL`, `ABUSE_DATABASE_URL`, `ADMIN_TOKEN`, `TURNSTILE_SECRET`,
  `EVAL_DEBUG_TOKEN`, `DAILY_AI_BUDGET_USD` and Langfuse/Sentry keys.
- `.vercelignore` excludes tests, caches, Docker, the lock file and coverage.
- Streaming is supported; the 300 s duration bounds a long response.

### Neon

- Create a project in Singapore, free plan.
- Use the pooled connection string with `sslmode=require`.
- `deploy/startup/neon.sql` (or the CMS migrations) creates `vector` and `pg_trgm`.
- Free: 100 CU-hours/project/month, 1 GB storage, scale-to-zero after idle.

## What is different from AWS

- No SQS queue in the startup target. Leave `WEBHOOK_QUEUE_URL` empty for inline Meta
  processing, or run `cms/src/channels/worker.ts` in a small container with Neon access.
- No Aurora, no VPC, no NAT, no CloudWatch. Vercel/Cloudflare logs and Sentry/Langfuse are the
  observability path.
- No custom domain by default; the platform URLs are enough for a test cycle.
- The target is destroyed after recording, unlike AWS.

## Verification checklist

1. `GET <agent>/health` returns the expected provider, checkpoint and observability.
2. One cited answer and one streamed SSE answer.
3. Search returns products; one checkout and one COD order.
4. One Meta webhook inline/worker event.
5. `EVAL_BUDGET_USD=... EVAL_REQUIRE_REAL=1 pnpm eval:agent` against the deployed agent.
6. A Sentry event and a Langfuse trace are visible.
7. Record timings, model ids, eval scores, ₱ cost and URLs in `docs/deploy/results/`.
8. Delete the Vercel projects, Cloudflare Pages project and Neon project.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** provider
  and model choice, data residency in Singapore, token/cost metadata.
- **Domain 2 — Implementation and Integration (26%):** ASGI entrypoint, streaming, Vercel
  environment, Neon migrations, Pages routing.
- **Domain 3 — AI Safety, Security and Governance (20%):** secrets, Turnstile, rate limits,
  budget, public agent URL.
- **Domain 4 — Operational Efficiency and Optimization (12%):** free-tier limits, 300 s
  duration, scale-to-zero Neon, disposable target.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** live smoke, eval subset,
  platform logs, Sentry/Langfuse, teardown verification.

## Interview questions

**Q: Why Cloudflare Pages for the storefront and Vercel for the CMS?**
The storefront is a static Vite build; Pages is free and fast. The CMS needs Next.js SSR and
Payload, which Vercel runs directly. Splitting them also keeps the frontend origin independent
of the CMS runtime.

**Q: Why not run the agent on Vercel for AWS too?**
The AWS target keeps the Lambda because it already has the VPC/queue/CloudWatch story and the
streaming Function URL. Vercel is the cheap target, not the production one.

**Q: What happens to the Meta queue on this target?**
SQS is AWS-specific. The startup runbook either runs inline (queue URL empty) or uses a small
external worker with Neon access. The queue contract remains in the CMS code.

**Q: What are the hard limits?**
Vercel Hobby: 300 s function duration, 500 MB Python bundle, non-commercial use. Neon Free:
100 CU-hours, 1 GB, scale-to-zero. Cloudflare Pages/R2 have their own quotas.

**Q: Why destroy the target?**
It is a proof cycle, not a live service. Keeping Vercel/Neon/Cloudflare projects around adds
accounts and eventual cost. Record the results, then delete them.
