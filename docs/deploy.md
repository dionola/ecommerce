# Deployment

> **Status (6 December 2026): these are target runbooks, not a record of a deployment.**
> There are no `deploy/` folders yet. `infra/` contains only the agent Lambda stack (S3, SQS,
> DLQ, three alarms). There is no Amplify, Aurora, CMS, media or DNS infrastructure, and no v2
> environment is live. Do not treat the commands below as tested until the phase that builds
> the target has recorded its results in `docs/deploy/results/`. Every deploy, DNS change and
> teardown needs explicit approval.

## Targets

| Target | Folder / IaC | Lifecycle |
| --- | --- | --- |
| AWS (live) | `deploy/aws`, CDK | Stays up at `ecommerce.dionola.com` after cutover approval |
| Startup | `deploy/startup`, platform config + scripts | deploy → test → record → destroy |
| Azure | `deploy/azure`, Terraform | deploy → test → record → destroy |
| GCP | `deploy/gcp`, Terraform | deploy → test → record → destroy |

## AWS target (planned)

| Piece | Choice | Status |
| --- | --- | --- |
| Storefront | Amplify Hosting (static Vite) | not built |
| CMS | Payload on Amplify Hosting SSR, with a Lambda container + Web Adapter fallback | spike required |
| Agent | Lambda container, streaming Function URL | CDK exists, not deployable as-is |
| Database | Aurora PostgreSQL Serverless v2, min 0 ACU | not built |
| Media / queue | S3 / SQS + DLQ | bucket and queues exist in CDK |
| Secrets | SSM Parameter Store where it fits | planned |
| LLM + safety | Bedrock Claude Haiku-class + Guardrails | permissions missing |
| Observability | CloudWatch alarms + OTel → Langfuse + Sentry | platform alarms + OTel → Langfuse + Sentry |

### Database connectivity (open ADR)

Amplify compute is outside a VPC. The proposed path is a **public Aurora endpoint with TLS, a
security group and strong credentials** — no NAT Gateway (~$40/month) and no RDS Proxy. This
must be written as an ADR and tested before the AWS deploy. Do not assume the Data API is
available for the Payload driver.

### Aurora cost rules

- A cluster only pauses when there are no connections. Use a pool of 1–2 per function with a
  short idle timeout.
- Compute reservation expiry lazily (`available = on-hand − unexpired reservations`) and clean
  up once a day. Do not poll the database every minute.
- Do not put a DB query in `/health`; only a `?deep=1` request should check it.
- Use SQS for Meta webhooks and embedding jobs so a queue does not wake the database.
- Document the ~15 s resume after idle and show a loading state.

### Agent stack fixes required before deploy

- Least-privilege `bedrock:InvokeModel` / `InvokeModelWithResponseStream` (and Guardrails
  actions) on the model/inference-profile ARNs.
- Remove the reserved `AWS_REGION` environment variable; use the Lambda region.
- Set `BEDROCK_MODEL_ID` and the real model id.
- Set `AWS_LWA_INVOKE_MODE=response_stream` to match the Function URL.
- Add AWS Budgets and a billing alarm.
- Add the custom domain only with approval.

## Startup target (planned)

1. Create a Neon project with pgvector (Singapore).
2. Create two Vercel projects from the repo:
   - `client`: root `client`, build `pnpm --dir client build`, output `dist`.
   - `cms`: root `cms`, build `pnpm --dir cms build`, run `pnpm --dir cms migrate` once.
3. Set the environment variables from `cms/.env.example` and `client/.env.example`. Use the
   platform URLs consistently in `NEXT_PUBLIC_SERVER_URL`, `CLIENT_URL`, `VITE_CMS_URL`.
4. Create a Vercel Blob store or use Cloudflare R2 (`MEDIA_STORAGE` adapter).
5. Deploy the agent as a Vercel Python function **or** reuse the AWS Lambda agent. Pick one
   and write the ADR before deploying.
6. Add the production origins to Google OAuth and Meta.

Vercel Hobby is for personal/non-commercial use. If the demo is commercial, budget for Pro
($20/month). Neon Free is 100 CU-hours/project/month, 1 GB storage, scale-to-zero after 5 min.

## Azure target (planned)

- Terraform in `deploy/azure`.
- Static Web Apps (Free) for the storefront; Container Apps (Consumption, scale to 0) for the
  CMS and agent; PostgreSQL Flexible Server B1ms; Blob + Storage Queue; Key Vault + managed
  identity; Azure OpenAI/Foundry + Content Safety.
- GHCR is the default registry (free) instead of ACR Basic (~$5/month).
- Run the smoke test, Playwright suite and a real-model eval subset; write
  `docs/deploy/results/azure-<date>.json`; destroy; confirm nothing billable remains.

## GCP target (planned)

- Terraform in `deploy/gcp`.
- Firebase Hosting or Cloud Storage for the storefront; Cloud Run (scale to 0) for the CMS and
  agent; Cloud SQL for PostgreSQL smallest tier; GCS + Pub/Sub; Secret Manager; Vertex AI
  (Gemini or Claude on Vertex) with safety settings.
- Same test → record → destroy cycle as Azure.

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
