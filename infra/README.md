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

- **Agent stack:** Lambda from `../agent/Dockerfile` (Lambda Web Adapter, response streaming),
  streaming Function URL, media S3 bucket, webhook SQS queue and DLQ, four CloudWatch alarms,
  Bedrock/Guardrails IAM, and a monthly AWS Budget.
- **Data stack:** two-AZ public VPC (no NAT), Aurora Serverless v2 PostgreSQL 17.5 with a
  generated secret and a security group. `databaseAllowedCidr` must be replaced before deploy.
- **Hosting stack:** Amplify `WEB` client and `WEB_COMPUTE` CMS apps/branches, GitHub token from
  Secrets Manager, and optional custom domains.

Before deploy, create `dionola/github-token` in Secrets Manager and the SSM parameter names for
the database URL and agent secrets. Set `databaseAllowedCidr` to the CMS/agent egress range.
Custom domains and DNS require explicit approval.

The CMS webhook publishes to the SQS queue when `WEBHOOK_QUEUE_URL` is set, and
`pnpm --dir cms channels:worker` consumes it. The queue, DLQ and alarm are in this stack; the
worker's runtime is a target-phase decision (container job or Lambda). Deploying the agent
requires Docker because the image is built as a CDK asset.
