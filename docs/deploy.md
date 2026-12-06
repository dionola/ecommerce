# Deployment

> **Status (6 December 2026): the AWS target is scaffolded, not deployed.**
> `infra/` now contains the agent stack (S3, SQS/DLQ, alarms, budget), an Aurora Serverless v2
> data stack and an Amplify hosting stack. `cdk synth` succeeds with a placeholder account.
> The `deploy/aws/` runbook exists, but no v2 environment is live. No AWS resource, DNS record or
> dollar was spent. Every deploy, DNS change and teardown needs explicit approval; the AWS
> target also needs credentials, a real `databaseAllowedCidr` and a budget confirmation.
> The four-target comparison is in `deploy/comparison.md`.

## Targets

| Target | Folder / IaC | Lifecycle |
| --- | --- | --- |
| AWS (live) | `deploy/aws`, CDK | Stays up at `ecommerce.dionola.com` after cutover approval |
| Startup | `deploy/startup`, platform config + scripts | deploy → test → record → destroy |
| Azure | `deploy/azure`, Terraform | deploy → test → record → destroy |
| GCP | `deploy/gcp`, Terraform | deploy → test → record → destroy |

## AWS target (scaffolded)

| Piece | Choice | Status |
| --- | --- | --- |
| Storefront | Amplify Hosting (static Vite) | CDK app/branch scaffolded |
| CMS | Payload on Amplify Hosting `WEB_COMPUTE`, Lambda container fallback | CDK app/branch scaffolded; SSR spike still required |
| Agent | Lambda container, streaming Function URL | CDK fixed and syntheses; not deployed |
| Database | Aurora PostgreSQL Serverless v2, min 0 ACU | CDK data stack scaffolded |
| Media / queue | S3 / SQS + DLQ | bucket and queues in CDK |
| Secrets | SSM Parameter Store names + Secrets Manager | scaffolded; parameters must be created |
| LLM + safety | Bedrock Claude Haiku-class + Guardrails | IAM policy added; model/guardrail ids needed |
| Observability | CloudWatch alarms + OTel → Langfuse + Sentry | alarms and OTel/Sentry env names scaffolded |

### Database connectivity (ADR 0019)

Amplify compute is outside a VPC. The chosen path is a **public Aurora endpoint with TLS, a
restricted security group and a generated secret** — no NAT Gateway (~$40/month) and no RDS
Proxy. The default `databaseAllowedCidr` is a TEST-NET placeholder and must be replaced;
`0.0.0.0/0` is possible but not recommended. The Data API is not used by the Payload driver.

### Aurora cost rules

- A cluster only pauses when there are no connections. Use a pool of 1–2 per function with a
  short idle timeout.
- Compute reservation expiry lazily (`available = on-hand − unexpired reservations`) and clean
  up once a day. Do not poll the database every minute.
- Do not put a DB query in `/health`; only a `?deep=1` request should check it.
- Use SQS for Meta webhooks and embedding jobs so a queue does not wake the database.
- Document the ~15 s resume after idle and show a loading state.

### Agent stack fixes (Phase 10, scaffolded)

- Least-privilege `bedrock:InvokeModel` / `InvokeModelWithResponseStream` (and Guardrails
  actions) on the model/inference-profile ARNs: **done**.
- Removed the reserved `AWS_REGION` environment variable: **done**.
- `BEDROCK_MODEL_ID` and the real model id: **context-driven, default Haiku 5.5**.
- `AWS_LWA_INVOKE_MODE=response_stream`: **done**.
- AWS Budgets (default US$10) with optional email: **done**.
- Custom domains: **context-driven only**; no DNS changes without approval.
- Docker image now installs `agent/requirements.lock` instead of unpinned packages: **done**.

## Startup target (scaffolded)

The runbook is `deploy/startup/README.md`; the decision is ADR 0020 and the notes are
`docs/learn/startup-deploy.md`.

1. Create a Neon project with pgvector (Singapore) and run `deploy/startup/neon.sql`.
2. Deploy the CMS to Vercel with root `cms` and the `cms/vercel.json` build settings. Run
   `pnpm --dir cms migrate` once against Neon.
3. Deploy the agent to Vercel with root `agent`; `pyproject.toml` declares
   `app.main:app` and `agent/vercel.json` sets streaming/300 s.
4. Deploy the storefront to Cloudflare Pages with `deploy/startup/wrangler.toml`; the build is
   `pnpm --dir client build` and the output is `client/dist`.
5. Set the environment variables from `cms/.env.example`, `client/.env.example` and
   `agent/.env.example`. Use the platform URLs consistently in `NEXT_PUBLIC_SERVER_URL`,
   `CLIENT_URL`, `VITE_CMS_URL` and `VITE_AGENT_URL`.
6. Use Vercel Blob or Cloudflare R2 (`MEDIA_STORAGE`), then add the production origins to
   Google OAuth and Meta.
7. Smoke test, run the eval subset, record results, then delete the Vercel, Pages and Neon
   projects.

Vercel Hobby is for personal/non-commercial use and caps Functions at 300 s. If the demo is
commercial, budget for Pro ($20/month). Neon Free is 100 CU-hours/project/month, 1 GB storage,
scale-to-zero after 5 min. The startup target does not use SQS; leave `WEBHOOK_QUEUE_URL` empty
or run the worker in a small container with Neon access.

## Azure target (scaffolded)

- Terraform in `deploy/azure`; `terraform validate` passes against azurerm 4.81, but `plan` and
  `apply` were not run (no Azure credentials).
- Static Web Apps (Free) for the storefront; Container Apps (Consumption, scale to 0) for the
  CMS and agent; PostgreSQL Flexible Server B1ms with pgvector; Blob + Storage Queue; Key Vault
  + managed identity; optional Azure OpenAI/Foundry + Content Safety F0.
- The CMS has a `@payloadcms/storage-azure` adapter and the Meta queue supports Azure Storage
  Queue; the agent uses `agent/Dockerfile.container` (not the Lambda image).
- GHCR is the default registry (free) instead of ACR Basic (~$5/month).
- The first apply uses placeholder CMS/agent URLs; set the outputs and apply again.
- Run the smoke test, Playwright suite and a real-model eval subset; write
  `docs/deploy/results/azure-<date>.json`; destroy; confirm nothing billable remains.
- Runbook: `deploy/azure/README.md`; decisions: ADR 0021; notes: `docs/learn/azure-deploy.md`.

## GCP target (scaffolded)

- Terraform in `deploy/gcp`; `terraform validate` passes against Google provider 8.x, but
  `plan`/`apply` were not run (no GCP credentials).
- Firebase Hosting + `firebase.json` for the storefront; Cloud Run (scale to 0) for the CMS and
  agent; Cloud SQL PostgreSQL 16 `db-f1-micro` over the Cloud Run Unix socket; GCS + Pub/Sub;
  Secret Manager; Vertex AI `google/gemini-3.5-flash-lite` and a Model Armor template.
- The CMS has a GCS adapter (`MEDIA_STORAGE=gcs`) and Pub/Sub support in the Meta queue; the
  agent runs the normal container image with ADC.
- Same test → record → destroy cycle as Azure. Runbook: `deploy/gcp/README.md`; decisions:
  ADR 0022; notes: `docs/learn/gcp-deploy.md`.

## Environment matrix (target)

| Variable | AWS | Startup | Azure | GCP |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | Aurora | Neon | Flexible Server | Cloud SQL |
| `PAYLOAD_SECRET` | SSM | Vercel env | Key Vault | Secret Manager |
| `CUSTOMER_SESSION_SECRET` | SSM | Vercel env | Key Vault | Secret Manager |
| `CLIENT_URL` / `NEXT_PUBLIC_SERVER_URL` | Amplify URLs | Vercel URLs | Container App URLs | Cloud Run URLs |
| `MEDIA_STORAGE` | `s3` | `vercel-blob` or R2 | `azure-blob` | `gcs` |
| `EMBEDDING_PROVIDER` | `titan` after the eval | `titan`/`cohere` via Bedrock | local until Azure adapter | local until Vertex adapter |
| `RERANKER_ENABLED` | `false` (not in `ap-southeast-1`) | `false` | `false` | `false` |
| `VITE_AGENT_URL` | Function URL | Vercel function URL | Container App URL | Cloud Run URL |
| `AGENT_SERVICE_TOKEN`, `AGENT_IDENTITY_SECRET` | SSM | platform env | Key Vault | Secret Manager |
| `CHECKPOINT_DATABASE_URL`, `ABUSE_DATABASE_URL` | Aurora | Neon | Flexible Server | Cloud SQL |
| `SAFETY_PROVIDER` | `bedrock` | `none`/own checks | `azure` | `vertex` (Model Armor) |
| `BEDROCK_GUARDRAIL_*`, `AZURE_CONTENT_SAFETY_*`, `MODEL_ARMOR_*` | Guardrails | — | Content Safety | Model Armor |
| `TURNSTILE_SECRET`, `ADMIN_TOKEN`, `EVAL_DEBUG_TOKEN`, `DAILY_AI_BUDGET_USD` | SSM | platform env | Key Vault | Secret Manager |
| `LANGFUSE_*`, `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `VITE_SENTRY_DSN` | SSM / Amplify env | platform env | Key Vault | Secret Manager |
| `META_*`, `META_GRAPH_VERSION`, `WEBHOOK_QUEUE_URL` | SSM / SQS URL | platform env | Key Vault | Secret Manager |
| `PAYMONGO_*`, `STRIPE_*`, `LALAMOVE_*`, `STORE_*` | SSM | platform env | Key Vault | Secret Manager |
| `channels:worker` | Long-running container (queue consumer) | Vercel/container worker | Container App job | Cloud Run worker |

## Cost notes (list prices, 6 Dec 2026)

- **AWS:** Aurora Serverless v2 is **$0.20/ACU-hour** in Singapore and $0 while paused. At
  0–5 prompts/day the live site is roughly **$4–8/month** (Aurora awake hours, Route 53,
  ECR/S3/alarms, a little Bedrock). Amplify Hosting has a 15 GB/month data-transfer free tier,
  500k SSR requests and 100 GB-hours of SSR compute. The newer Amplify Gen 3 plans (Basic $0,
  Pro $20) are a separate product line; confirm which one the CMS uses before budgeting.
- **Startup:** Neon/Cloudflare free; Vercel Hobby free but non-commercial. At demo traffic the
  cash cost is ~$0, plus tokens (~₱0.08/turn with Haiku 5.5 and no provider guardrails).
- **Azure:** B1ms in Southeast Asia is ~$0.026/hour (~$19/month) + 32 GB minimum storage at
  $0.138/GB-month (~$4.42) → **~$23.4/month** if left running. A 4-hour test run is ~$1.50–2.50
  including tokens.
- **GCP:** Cloud SQL `db-f1-micro` in Singapore is ~$0.0147/hour (~$10.7/month) + ~10 GB SSD
  (~$1.7) → **~$12.4/month**. A 4-hour test run is ~$1.50–2 including tokens.
- **Daily AI budget:** proposed US$1/day; enable only with approval. Budget alerts: AWS $10,
  Azure $5, GCP $5 (suggested).

## Release checklist (target)

```bash
pnpm lint
pnpm typecheck
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm lint:agent
pnpm test:agent
pnpm check:functions
pnpm build:client
pnpm build:cms
pnpm exec playwright test
pnpm test:lighthouse
pnpm eval:search
pnpm eval:agent
pnpm audit --prod
pnpm audit:agent
```

Then, per target: smoke test → Playwright against the deployed URLs → real-model eval subset →
record deploy time, cold start, p50/p95, eval scores, model ids and cost → tear down (except
AWS) → verify no billable resources remain.
