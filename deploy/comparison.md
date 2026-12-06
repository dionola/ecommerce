# Four-target comparison

**Status:** 6 December 2026. All four targets are **scaffolded, not deployed**. The only live
site is still the v1 static store at `ecommerce.dionola.com`; v2 has not been pushed, deployed
or cut over. Costs are list-price estimates, not bills.

## At a glance

| | AWS (live target) | Startup | Azure | GCP |
| --- | --- | --- | --- | --- |
| **State** | CDK synth passes; not deployed | Configs/runbook; not deployed | Terraform validates; not deployed | Terraform validates; not deployed |
| **Storefront** | Amplify Hosting | Cloudflare Pages | Static Web App Free | Firebase Hosting |
| **CMS** | Payload on Amplify `WEB_COMPUTE` | Payload on Vercel | Container Apps | Cloud Run v2 |
| **Agent** | Lambda container + Web Adapter, streaming Function URL | Vercel Python/ASGI | Container Apps | Cloud Run v2 |
| **Database** | Aurora Serverless v2, min 0 ACU | Neon Free | PostgreSQL Flexible B1ms | Cloud SQL `db-f1-micro` via Unix socket |
| **Media** | S3 | Vercel Blob or R2 | Blob (`storage-azure`) | GCS (`storage-gcs`) |
| **Queue** | SQS + DLQ | Inline or external worker | Storage Queue | Pub/Sub |
| **LLM** | Bedrock Claude Haiku 5.5 | Bedrock (or another provider) | Azure OpenAI `gpt-5-mini` | Vertex Gemini 3.5 Flash-Lite |
| **Safety** | Bedrock Guardrails | Own checks + provider safety | Content Safety F0 | Model Armor |
| **Secrets** | SSM parameter names | Vercel/Neon env | Key Vault + managed identity | Secret Manager + service account |
| **Observability** | CloudWatch + OTel → Langfuse + Sentry | platform logs + OTel/Sentry | Azure Monitor + OTel/Sentry | Cloud Logging + OTel/Sentry |
| **Est. cost** | ~US$4–8/month live | ~US$0 + tokens | ~US$1.50–2.50 per 4 h test | ~US$1.50–2 per 4 h test |
| **Lifecycle** | Stays live after cutover | deploy → test → destroy | deploy → test → destroy | deploy → test → destroy |
| **Biggest open risk** | Amplify SSR + Aurora connectivity spike | Vercel Hobby limits/streaming | Key Vault ACL + Container Apps egress | Model Armor region + Pub/Sub worker runtime |

## What is actually proven

These are local results, not cloud results:

| Area | Evidence |
| --- | --- |
| Agent correctness | **148 pytest tests, 92.58% line coverage**, ruff/mypy/function-length gates |
| CMS | **71 Vitest tests**; migrations, search/indexing, commerce, Meta/Azure/Pub/Sub queue paths |
| Storefront | **32 Vitest tests**; Playwright flows and axe/Lighthouse gates in CI config |
| Search | 79-case local eval: hybrid recall@5 **0.8987**, FTS **0.8987**; MRR hybrid **0.8892**, FTS **0.9000** |
| Agent evals | 35 RAG + 35 tool cases, LLM judge, cross-provider runner and a manual budget-capped workflow. **The committed run is mock**; real-model metrics are skipped |
| Security/quality | gitleaks, Semgrep, pip-audit, pnpm audit, frozen lockfiles, ZAP static baseline |
| IaC | `cdk synth` passes; `terraform validate` passes for Azure and GCP |
| Images | Agent `requirements.lock`; CMS standalone build (`cms/server.js`); normal-container Dockerfiles |

## What is not proven

- **No real-model run.** There are no provider credentials in this checkout, so the agent eval,
  LLM judge and cross-provider comparison have not produced real scores.
- **No cloud deploy.** No AWS, Vercel/Neon/Cloudflare, Azure or GCP resource was created.
- **No real sandbox calls** for Meta, PayMongo, Lalamove, Turnstile, Langfuse or Sentry.
- **No load test.** p95 and ₱/conversation are measured locally against the mock/provider layer,
  not under production traffic.
- **No custom domain or DNS change.** `ecommerce.dionola.com` still serves v1.
- **No visual proof of v2 on a live host.** The README screenshots are local captures.

## Cost model

| Item | Basis | Note |
| --- | --- | --- |
| Bedrock Haiku 5.5 | **$0.10 / $0.50 per 1M input/output** | Global inference profile; fixed 6 Dec 2026 |
| Sonnet 5.5 judge | **$2 / $10 per 1M** | Used only for judging, not every turn |
| Aurora Serverless v2 | **$0.20/ACU-hour** | $0 while paused; ~$4–8/month at demo traffic |
| Cloud Run / Container Apps | scale to zero | cold start is the trade-off |
| Neon Free | 100 CU-hours, 1 GB | scale-to-zero |
| Cloud SQL `db-f1-micro` | ~$0.0147/hour + storage | ~$12.4/month if left running |
| Langfuse Hobby | 50k units/month, 30 days, 2 users | sample if needed |
| Sentry Developer | 50k errors, 5M spans, 5GB logs/metrics | free |

A real four-agent eval run is roughly **US$2–4**. The AWS target is the only one intended to
stay live; the other three are test cycles.

## Decision guide

- **Choose AWS** for the portfolio's "live" target: managed Postgres, S3/SQS, Bedrock, IAM,
  budgets and the existing CDK.
- **Choose the startup profile** for the cheapest end-to-end demo: Cloudflare Pages, Vercel,
  Neon, no permanent infrastructure.
- **Choose Azure** when the story is Azure OpenAI + Content Safety + Container Apps + Key Vault.
- **Choose GCP** when the story is Cloud Run + Cloud SQL socket + GCS/Pub/Sub + Vertex AI +
  Model Armor.

## Honest limitations to state in an interview

- The mock provider is the default; real-model quality is unknown.
- The local hash embedding is not semantic; FTS still wins MRR.
- Client/CMS coverage gates cover narrow globs, not the whole app.
- The Meta/PayMongo/Lalamove sandboxes and the Sentry/Langfuse projects have not been exercised.
- The AWS/startup/Azure/GCP targets are scaffolds; a deploy is the next proof step, not this
  commit.

## What I would do next

1. Configure one target (AWS or startup), run the smoke test and a real eval subset, and record
   the first real numbers.
2. Run the Meta/PayMongo/Lalamove sandbox checklist and capture screenshots.
3. Cut over `ecommerce.dionola.com` only after the deployed v2 passes and with explicit approval.
4. Replace the local hash vector with a real embedding provider if the eval earns it.
5. Add project-wide coverage and a small load test before making p95 claims.
