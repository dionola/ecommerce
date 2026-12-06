# Startup target runbook

**Status: scaffolded, not deployed.** This checkout has no Vercel, Neon or Cloudflare
credentials. Do not run these steps until the accounts, budget and domains are confirmed.

| Piece | Choice | Config |
| --- | --- | --- |
| Storefront | Cloudflare Pages (static Vite) | `deploy/startup/wrangler.toml`, `client/public/_redirects` |
| CMS | Vercel + Payload/Next.js | `cms/vercel.json`, `cms/amplify.yml` equivalent |
| Agent | Vercel Python/ASGI | `agent/vercel.json`, `[tool.vercel]` entrypoint |
| Database | Neon PostgreSQL + pgvector | `deploy/startup/neon.sql` |
| Media | Vercel Blob or Cloudflare R2 (S3 adapter) | `MEDIA_STORAGE`, `BLOB_READ_WRITE_TOKEN` or S3 vars |
| Observability | Sentry + Langfuse | `SENTRY_*`, `LANGFUSE_*` |
| Queue | Inline Meta processing or an external worker | `WEBHOOK_QUEUE_URL`; the SQS worker is AWS-specific |

Vercel Functions allow 300 s on Hobby with streaming, which is enough for one agent turn. The
agent entrypoint is `app.main:app`; `agent/vercel.json` sets the Singapore region and a 300 s
max duration.

## 1. Neon

1. Create a Neon project in Singapore with the free plan.
2. Run `deploy/startup/neon.sql` against it, or let the CMS migrations create `vector` and
   `pg_trgm`.
3. Copy the pooled connection string with `sslmode=require`.
4. Migrate and seed:

```bash
DATABASE_URL='postgresql://.../phcommerce?sslmode=require' pnpm --dir cms migrate
DATABASE_URL='postgresql://.../phcommerce?sslmode=require' pnpm --dir cms import:fixture
DATABASE_URL='postgresql://.../phcommerce?sslmode=require' pnpm seed
DATABASE_URL='postgresql://.../phcommerce?sslmode=require' pnpm --dir cms search:index
```

Neon Free is 100 CU-hours/project/month, 1 GB storage and scale-to-zero; confirm the current
limits before the demo.

## 2. Vercel CMS

1. Import the repository into Vercel with **Root Directory `cms`**.
2. Add the CMS environment variables from `cms/.env.example`. At minimum:
   `DATABASE_URL`, `PAYLOAD_SECRET`, `CUSTOMER_SESSION_SECRET`, `NEXT_PUBLIC_SERVER_URL`,
   `CLIENT_URL`, `MEDIA_STORAGE`, `EMBEDDING_PROVIDER`, `AGENT_*`, `META_*`, `PAYMENT*`,
   `LALAMOVE_*`, `SENTRY_*`, `LANGFUSE_*`.
3. Use `MEDIA_STORAGE=vercel-blob` with `BLOB_READ_WRITE_TOKEN`, or `s3` with the Cloudflare R2
   endpoint/keys.
4. Deploy with `vercel --prod` from `cms`, then run migrations once against Neon.
5. Set the CMS public URL and `CLIENT_URL` to the final Vercel/Cloudflare origins.

## 3. Vercel agent

1. Create a second Vercel project with **Root Directory `agent`**.
2. Vercel reads `pyproject.toml` and `[tool.vercel] entrypoint = "app.main:app"`.
3. Set `USE_MOCK_LLM=false`, `LLM_PROVIDER=bedrock` (or another provider) and the provider
   credentials. Set `CMS_URL` to the CMS URL and `CLIENT_URL` to the storefront URL.
4. Set `CHECKPOINT_DATABASE_URL` and `ABUSE_DATABASE_URL` to the Neon connection string.
5. Set `ADMIN_TOKEN`, `TURNSTILE_SECRET`, `EVAL_DEBUG_TOKEN`, Langfuse/Sentry keys and
   `DAILY_AI_BUDGET_USD`.
6. Deploy with `vercel --prod` from `agent`; verify `/health` and one streamed answer.

The Vercel agent uses inline or external queue processing. The SQS worker in
`cms/src/channels/worker.ts` is for the AWS target; for the startup target either leave
`WEBHOOK_QUEUE_URL` empty (inline) or run the worker in a small container with access to Neon.

## 4. Cloudflare Pages storefront

```bash
pnpm --dir client build
cd deploy/startup
npx wrangler pages deploy ../../client/dist --project-name dionola-client
```

Set these build-time variables in the Pages project:

- `VITE_CMS_URL` = Vercel CMS URL
- `VITE_AGENT_URL` = Vercel agent URL
- `VITE_TURNSTILE_SITE_KEY` (optional)
- `VITE_SENTRY_DSN` (optional)

`client/public/_redirects` makes React Router deep links work; `_headers` adds basic
nosniff/referrer/permissions headers.

## 5. Verify

- `GET <agent>/health` shows `mock_llm:false`, provider, checkpoint and observability.
- One cited answer and one SSE stream.
- Search returns products; one checkout and one COD order.
- One Meta webhook in inline mode (or through the external worker).
- `EVAL_BUDGET_USD=... EVAL_REQUIRE_REAL=1 pnpm eval:agent` against the Vercel agent.
- Check Sentry and Langfuse; check the Neon usage graph.

Record the results in `docs/deploy/results/startup-<date>.json`.

## 6. Destroy

This target is a test cycle: delete the two Vercel projects, the Cloudflare Pages project and
the Neon project after recording. Do not leave billable resources running.
