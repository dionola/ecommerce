# AWS infrastructure

CDK v2 TypeScript for the AWS profile. It is intentionally separate from the Vercel
standard profile.

```bash
pnpm install
CDK_ACCOUNT=123456789012 CDK_REGION=ap-southeast-1 pnpm synth
```

`cdk synth` uses a placeholder account and a TEST-NET database CIDR; it does not call AWS or
create resources. `cdk.context.json` and `cdk.out/` are ignored.

What is created:

- **Agent stack (only when `chatEnabled=true`, the v3 default is off):** Strands agent
  Lambda from `../agent-strands/Dockerfile` (response streaming Function URL, Bedrock
  Converse via IAM, optional Guardrail), webhook SQS queue and DLQ with an SQS event
  source on the same function (Meta consumer), four CloudWatch alarms. The CMS chat
  edge (`/api/store/agent-chat`) invokes it via `STRANDS_AGENT_FUNCTION_NAME`, wired
  by the hosting stack. The LangGraph service in `../agent/` is **not** used on AWS (it serves the
  Startup Stack on Fly); context `agentRuntime` must be `strands`.
  `metaEnabled=true` requires `chatEnabled=true`.
- **Data stack:** two-AZ public VPC (no NAT), Aurora Serverless v2 PostgreSQL 17.5 with a
  generated secret and a security group, plus the always-on media S3 bucket (moved here
  from the agent stack in v3 so the store works without the chatbot) and the mandatory
  monthly AWS Budget (default $10). `databaseAllowedCidr` must be replaced before deploy;
  see the Neon-vs-Aurora gate in `docs/self-host/aws.md`.
- **Hosting stack:** Amplify `WEB` client and `WEB_COMPUTE` CMS apps/branches, GitHub token from
  Secrets Manager, and optional custom domains.

Before deploy, create `dionola/github-token` in Secrets Manager and the SSM parameter names for
the database URL and agent secrets. Set `databaseAllowedCidr` to the CMS/agent egress range.
Custom domains and DNS require explicit approval.

The CMS webhook publishes to the SQS queue when `WEBHOOK_QUEUE_URL` is set, and
`pnpm --dir cms channels:worker` consumes it. The queue, DLQ and alarm are in this stack; the
worker's runtime is a target-phase decision (container job or Lambda). Deploying the agent
requires Docker because the image is built as a CDK asset. Owner-facing setup:
`docs/self-host/aws.md`; design: ADR 0024.
