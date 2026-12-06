# AWS infrastructure

CDK v2 TypeScript for the AWS profile. It is intentionally separate from the Vercel
standard profile.

```bash
pnpm install
CDK_ACCOUNT=123456789012 CDK_REGION=ap-southeast-1 pnpm synth
```

What is created:

- Agent Lambda from `../agent/Dockerfile` (Lambda Web Adapter) with a streaming Function
  URL.
- Media S3 bucket with client CORS.
- Webhook SQS queue and DLQ.
- CloudWatch alarms for agent errors, throttles, p95 duration and DLQ depth.

The agent can export OpenTelemetry traces to Langfuse and exceptions to Sentry when the
corresponding environment secrets are set; empty keys make both no-ops.

The API Gateway → SQS → worker hop for Meta is documented in `docs/deploy.md`; the local
CMS webhook remains the reference handler. Deploying the agent requires Docker because the
image is built as a CDK asset.
