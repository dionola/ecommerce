# ADR 0019 — AWS target: Amplify, public Aurora and a deployable agent stack

**Status:** accepted; scaffolded in Phase 10, not deployed
**Date:** 6 December 2026

## Context

The AWS target is the only one intended to stay live. The existing CDK stack created a Lambda,
S3 bucket, SQS queue and alarms, but it could not synthesize (ESM `__dirname`), omitted Bedrock
IAM, set the reserved `AWS_REGION` variable, did not enable the Lambda Web Adapter's streaming
mode, pinned no agent dependencies and had no database or hosting. The deploy runbook assumed
Aurora, Amplify and a custom domain that did not exist.

No AWS credentials are present in this checkout, so this phase scaffolds and synthesizes the
target. It does not create resources, change DNS or spend money.

## Decision

- **Amplify Hosting for both front ends.** The client is a static `WEB` app; the CMS is a
  Next.js `WEB_COMPUTE` app. Both use the repository's `amplify.yml` build specs. GitHub access
  is read from a Secrets Manager secret (`dionola/github-token` by default), not committed.
- **Aurora Serverless v2, PostgreSQL 17.5, min 0 ACU.** A two-AZ public-subnet VPC with no NAT
  Gateway. The cluster is publicly reachable on 5432 with TLS and a generated Secrets Manager
  password. `databaseAllowedCidr` must be set to the CMS/agent egress range before deploy; the
  synthesis default is the TEST-NET `203.0.113.0/24` placeholder, which is deliberately
  unusable.
- **Agent stack fixed.** Remove `AWS_REGION`; add `BEDROCK_MODEL_ID`,
  `AWS_LWA_INVOKE_MODE=response_stream`, `AWS_LWA_READINESS_CHECK_PATH=/health`; add
  least-privilege Bedrock `InvokeModel`/`InvokeModelWithResponseStream` and Guardrails
  `ApplyGuardrail`; reserve concurrency; use an explicit log group.
- **Secrets by parameter name.** The stack accepts SSM parameter names for the database URL and
  agent secrets and resolves them at deploy time, so secrets are not written into the template.
- **Budget.** A monthly AWS Budget (default US$10) with an optional email subscriber.
- **Docker image uses a compiled lock.** `agent/requirements.lock` is generated from
  `pyproject.toml`; the Dockerfile installs that lock instead of an unpinned package list.
- **Custom domains are optional and context-driven.** Amplify domain associations are created
  only when `hostedZoneName`, `clientDomainPrefix` and `cmsDomainPrefix` are supplied. DNS
  changes require explicit approval and are not part of the default synthesis.

## Alternatives

- **NAT Gateway + private Aurora.** Safer network posture, but ~US$40/month and another moving
  part for a demo. Rejected for the lean target; restrict the CIDR and use TLS instead.
- **RDS Proxy / Data API.** The Payload `pg` driver does not use the Data API; RDS Proxy adds
  cost and complexity.
- **App Runner/ECS for the CMS.** More control, more infrastructure. Amplify Hosting is the
  chosen CMS runtime; the Lambda fallback remains an option if the SSR spike fails.
- **Commit Amplify domains by default.** DNS changes are not reversible enough to enable
  without a named domain and approval.
- **Keep the agent image unpinned.** Faster to edit, but builds can drift. The lock is now
  generated from the project metadata.
- **Deploy in this phase without credentials.** Impossible; the phase records the scaffold and
  waits for the account.

## Consequences

- Before deploy, create the GitHub token secret, the SSM parameters and a real
  `databaseAllowedCidr`; confirm the AWS account, region and budget with the user.
- Amplify's GitHub App token needs repository access; the secret name is configurable.
- The Aurora endpoint is public by design. Restrict the security group to the egress range,
  keep TLS, rotate the generated secret and monitor the budget.
- The agent still needs the database URL parameter to keep the Postgres checkpointer and abuse
  store. Without it, the agent falls back to memory.
- The Meta queue worker's runtime is still a target-phase decision; the queue and worker code
  exist, but this stack does not deploy a long-running consumer.
- `cdk synth` is the local gate. A deploy, smoke test and real-model eval remain blocked until
  AWS credentials and spend approval exist.
