# AWS deployment target

**Status:** scaffolded in Phase 10, **not deployed**. There are no AWS credentials in this
checkout, so no resource was created, no DNS record changed and no money was spent.

## What it is

Three CDK stacks in `infra/`:

- **`DionolaAgent-<profile>`** — agent Lambda container with a streaming Function URL, media
  bucket, SQS queue/DLQ, four alarms and a monthly budget.
- **`DionolaData-<profile>`** — VPC (two public subnets, no NAT), Aurora Serverless v2
  PostgreSQL 17.5, generated secret and security group.
- **`DionolaHosting-<profile>`** — Amplify Hosting apps/branches for the Vite storefront and
  the Payload/Next.js CMS, with optional custom domains.

```bash
CDK_ACCOUNT=... CDK_REGION=ap-southeast-1 pnpm --dir infra synth
```

Synthesis uses a placeholder account/region and a TEST-NET database CIDR. It does not call
AWS. `infra/cdk.out/` and `infra/cdk.context.json` are ignored.

## Why it is used here

- The live target should stay up, unlike the startup/Azure/GCP test cycles.
- Amplify is the least-operations way to host a Vite client and a Next.js Payload CMS.
- Aurora Serverless v2 can scale to zero and matches the Postgres/pgvector code already used
  locally.
- A queue absorbs Meta bursts; the agent container already exists.
- A budget and least-privilege Bedrock policy keep a public assistant from becoming an
  unbounded bill.

## Agent stack fixes

- Removed the reserved `AWS_REGION` environment variable.
- Added `BEDROCK_MODEL_ID`, `LLM_PROVIDER=bedrock`, `USE_MOCK_LLM=false`.
- Added `AWS_LWA_INVOKE_MODE=response_stream` and
  `AWS_LWA_READINESS_CHECK_PATH=/health` so the Function URL's streaming mode matches the
  Lambda Web Adapter.
- Added Bedrock `InvokeModel` / `InvokeModelWithResponseStream` for foundation-model and
  inference-profile ARNs, plus `ApplyGuardrail` when a guardrail id is configured.
- Reserved concurrency (default 20) and an explicit log group.
- Secrets are resolved from SSM parameter names at deploy time; nothing secret is in the
  template.
- A monthly AWS Budget (default US$10) with an optional email subscriber.

## Data stack

- Aurora PostgreSQL 17.5, `serverlessV2MinCapacity: 0`, max 2 ACU, auto-pause after 5 minutes.
- Generated Secrets Manager password; database `phcommerce`.
- Public subnets, no NAT Gateway. Amplify runs outside the VPC, so the cluster is publicly
  reachable on 5432 behind a security group and TLS.
- `databaseAllowedCidr` must be replaced before deploy. The default `203.0.113.0/24` is
  TEST-NET and intentionally not usable. `0.0.0.0/0` is possible but not recommended.
- The CMS migrations create `vector` and `pg_trgm`; no manual extension step is needed.

## Hosting stack

- The client uses Amplify `WEB`; the CMS uses `WEB_COMPUTE` (Next.js SSR).
- Build specs come from `client/amplify.yml` and `cms/amplify.yml`.
- GitHub access is a Secrets Manager secret named `dionola/github-token` by default. Create it
  with a GitHub App token before deploying.
- Amplify environment variables contain only non-secret values. Add the database URL, Payload
  secret, customer session secret, provider keys and Sentry/Langfuse keys in the Amplify
  console or a follow-up secret-aware construct.
- Custom domains are created only when `hostedZoneName`, `clientDomainPrefix` and
  `cmsDomainPrefix` are set. Do not run that step without DNS approval.

## Pre-deploy checklist

1. Confirm the AWS account, region and monthly budget with the user.
2. `aws sts get-caller-identity` must show the expected account.
3. Create `dionola/github-token` in Secrets Manager with repository access.
4. Create SSM parameters for `CHECKPOINT_DATABASE_URL`, `ADMIN_TOKEN`,
   `AGENT_SERVICE_TOKEN`, `AGENT_IDENTITY_SECRET`, `TURNSTILE_SECRET`,
   `EVAL_DEBUG_TOKEN`, and optionally Sentry/Langfuse keys.
5. Set `databaseAllowedCidr` to the CMS/agent egress range.
6. Set `clientUrl`, `cmsUrl`, `githubOwner`, `githubRepo`, branches and, only with approval,
   the hosted zone/domain prefixes.
7. `pnpm --dir infra synth` and review the template.
8. Deploy the data stack, apply migrations, then the agent/hosting stacks.
9. Smoke test: `/health`, one cited answer, one order, one Meta queue event, one Sentry trace.
10. Run the eval subset, record results in `docs/deploy/results/`, and verify the budget.

## Cost notes (verified 6 December 2026)

- Aurora Serverless v2: **$0.20/ACU-hour** in Singapore, $0 while paused. A small live demo is
  roughly **$4–8/month** plus a little Bedrock.
- Amplify Hosting has a data-transfer/SSR free tier; confirm the plan (Gen 2 Basic/Pro is a
  separate product line) before relying on it.
- CloudWatch, S3, SQS and the Function URL are minor at demo traffic.
- AWS Budgets is free for the first two budgets; the default budget is US$10.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** Bedrock
  model id, regional availability, IAM, guardrail resources, data residency.
- **Domain 2 — Implementation and Integration (26%):** Lambda container + Web Adapter, Function
  URL streaming, Aurora, Amplify, SQS.
- **Domain 3 — AI Safety, Security and Governance (20%):** least-privilege IAM, secrets,
  public-endpoint risk, budget guardrail, kill switch.
- **Domain 4 — Operational Efficiency and Optimization (12%):** scale-to-zero Aurora, reserved
  concurrency, budget, alarms, no NAT.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** `cdk synth`, smoke tests, eval
  subset, deploy results.

## Interview questions

**Q: Why is Aurora public instead of in private subnets?**
Amplify compute is outside the VPC and the lean target avoids a ~$40/month NAT Gateway. The
cluster is protected by a restricted security group, TLS and a generated secret. A private
subnet + RDS Proxy/NAT is the production-hardening option.

**Q: Why use Amplify for the CMS?**
The CMS is Next.js/Payload; Amplify `WEB_COMPUTE` runs SSR without a separate container
platform. The fallback is a Lambda container with the Web Adapter if the SSR spike fails.

**Q: What made the old agent stack undeployable?**
ESM `__dirname` crashed synthesis, `AWS_REGION` is reserved, Bedrock IAM was missing, the Web
Adapter was not in streaming mode, and the image installed unpinned packages. Those are fixed
and `cdk synth` now succeeds.

**Q: How is spend controlled?**
A reserved concurrency cap, the agent's daily AI budget, a monthly AWS Budget and CloudWatch
alarms. The budget email is optional; an account without one still sees the budget in Billing.

**Q: What is still blocked?**
The actual deploy, DNS/custom domain, real-model eval and smoke test need AWS credentials and
explicit approval. This checkout has neither the CLI nor credentials.
