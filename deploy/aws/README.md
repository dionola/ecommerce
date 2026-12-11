# AWS deploy runbook

**Status: not run.** This checkout has no AWS CLI or credentials. Do not run these commands
until the account, region, budget and database CIDR are confirmed.

## Preflight

```bash
aws sts get-caller-identity
```

Create the GitHub token secret and the SSM parameters named in
`docs/learn/aws-deploy.md`. Set a real `databaseAllowedCidr`; the synthesis default is TEST-NET.

## Context

```bash
export CDK_ACCOUNT=123456789012
export CDK_REGION=ap-southeast-1
```

Example `cdk.context.json` values (keep secrets in Secrets Manager/SSM, not here):

```json
{
  "clientUrl": "https://ecommerce.dionola.com",
  "cmsUrl": "https://cms.dionola.com",
  "githubOwner": "dionola",
  "githubRepo": "ecommerce",
  "githubTokenSecretName": "dionola/github-token",
  "clientBranch": "v2",
  "cmsBranch": "v2",
  "databaseAllowedCidr": "203.0.113.0/24",
  "budgetUsd": 10,
  "budgetEmail": "owner@example.com",
  "bedrockModelId": "global.anthropic.claude-haiku-5-5",
  "chatEnabled": "false",
  "metaEnabled": "false",
  "parameters": {
    "databaseUrl": "/dionola/aws/database-url",
    "adminToken": "/dionola/aws/admin-token",
    "agentServiceToken": "/dionola/aws/agent-service-token",
    "agentIdentitySecret": "/dionola/aws/agent-identity-secret",
    "turnstileSecret": "/dionola/aws/turnstile-secret",
    "evalDebugToken": "/dionola/aws/eval-debug-token"
  }
}
```

## Deploy

```bash
pnpm --dir infra synth
pnpm --dir infra diff
pnpm --dir infra deploy
```

`chatEnabled` (default `"false"`) controls whether the agent stack (Lambda
agent + SQS) is synthesized at all; `metaEnabled` requires it. The media
bucket lives in the data stack, so the store works with the chatbot off.
The v3 portal generates these context values (`portal/generate.mjs`).

Then run the CMS migrations against Aurora, seed the catalog, and set the Amplify environment
variables/secrets that are not in CDK. Record the outputs and timings in
`docs/deploy/results/`.

## Smoke and eval

- `GET <agent>/health` → provider, checkpoint, safety, observability.
- One cited answer, one product search, one checkout, one Meta queue event.
- `EVAL_BUDGET_USD=... EVAL_REQUIRE_REAL=1 pnpm eval:agent` against the deployed agent.
- Check CloudWatch alarms, the AWS Budget, Langfuse trace and Sentry event.

## Cutover and teardown

- **Do not change `ecommerce.dionola.com` DNS** without explicit approval.
- AWS is the target that stays up; still confirm the budget and remove test resources.
- Record the cutover and any remaining limitations.
