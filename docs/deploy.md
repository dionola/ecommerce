# Deployment

Two profiles share one codebase. The standard profile is the one documented for reviewers;
the AWS profile is the pay-per-use/serverless variant.

## Profile A — standard (Vercel + Neon)

1. Create a Neon project with pgvector.
2. Create two Vercel projects from the repo:
   - `client`: root directory `client`, build `pnpm --dir client build`, output `dist`.
   - `cms`: root directory `cms`, build `pnpm --dir cms build`, run `pnpm --dir cms migrate`
     once before the first deploy.
3. Set the environment variables from `cms/.env.example` and `client/.env.example`. Use
   `https://shop.<domain>` and `https://cms.<domain>` consistently in
   `NEXT_PUBLIC_SERVER_URL`, `CLIENT_URL`, and `VITE_CMS_URL`.
4. Create a Vercel Blob store and set `BLOB_READ_WRITE_TOKEN` for media.
5. Deploy the agent with `infra/` (see below), then set `VITE_AGENT_URL` on the client.
6. Add the production origins to Google OAuth and Meta.

Vercel project settings:
- install: `pnpm install --frozen-lockfile`
- Node 22
- client output: `client/dist`
- CMS output: `.next`

## Profile B — AWS serverless (Amplify + AWS)

Amplify Hosting supports Next.js 16.5 SSR. Each app has an `amplify.yml`:

- `client/amplify.yml` (static Vite output)
- `cms/amplify.yml` (Next/Payload SSR)

### Database spike

The new Amplify backend bundles PostgreSQL 17, auth and a data API on a flat plan. Before
committing to it for Payload:

1. create an Amplify backend/database;
2. connect with a direct Postgres URL and run `pnpm --dir cms migrate`;
3. create `vector` and `pg_trgm`, run `pnpm seed` and `pnpm --dir cms search:index`;
4. verify Payload media, migrations, and HNSW queries.

If direct connections or pgvector are unavailable, point `DATABASE_URL` at Neon and keep
Amplify for hosting. **Do not** use both databases for the same tables.

### Media and email

- Set `MEDIA_STORAGE=s3`, `S3_BUCKET`, `AWS_REGION`, and `S3_ENDPOINT` if you use a
  non-AWS S3 provider. On Amplify, omit `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` so the
  adapter uses the app's IAM role.
- Set `RESEND_API_KEY` or switch to SES behind `notifications.ts`; the outbox shape stays.

### Agent and webhooks

```bash
cd infra
pnpm install
CDK_ACCOUNT=<account> CDK_REGION=ap-southeast-1 \
  pnpm cdk deploy -c profile=aws-serverless \
  -c clientUrl=https://shop.example.com \
  -c cmsUrl=https://cms.example.com
```

The stack creates:
- the agent Lambda container with a streaming Function URL;
- the media S3 bucket and CORS;
- the webhook SQS queue + DLQ and alarms;
- CloudWatch alarms for errors and DLQ depth.

For production Meta traffic, put API Gateway in front of a small enqueue Lambda that writes
to `WebhookQueue`, and a worker Lambda that calls the agent. The local CMS webhook handler
is the reference implementation and remains useful for a single-instance deployment.

## Environment matrix

| Variable | Standard | AWS profile |
| --- | --- | --- |
| `DATABASE_URL` | Neon | Amplify Postgres or Neon |
| `PAYLOAD_SECRET` | Vercel | Amplify env |
| `CUSTOMER_SESSION_SECRET` | Vercel | Amplify env |
| `CLIENT_URL` | shop domain | shop domain |
| `NEXT_PUBLIC_SERVER_URL` | cms domain | cms domain |
| `MEDIA_STORAGE` | `vercel-blob` | `s3` |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob | — |
| `S3_BUCKET`, `AWS_REGION`, optional `S3_ENDPOINT` | — | S3 |
| `RESEND_API_KEY` | Resend | optional; SES later |
| `VITE_AGENT_URL` | Agent URL | Agent Function URL / CloudFront |
| `META_*` | Vercel env | Secrets Manager |
| `PAYMONGO_*`, `STRIPE_*`, `LALAMOVE_*` | Vercel env | Secrets Manager |

## Cost notes

- Amplify is a flat monthly plan (`$0` Basic, `$20` Pro), not pure pay-per-use. The backend
  pauses after 5 minutes of inactivity but storage still bills.
- Aurora Serverless can scale to 0 ACU but has storage/backups and a ~15s resume; open
  connection pools can keep it awake.
- Lambda, SQS, S3, Bedrock and SES are metered. The agent Function URL has no always-on
  compute.
- Neon is the simplest true scale-to-zero database for Payload today.

## Release checklist

```bash
pnpm lint
pnpm typecheck
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm lint:agent
pnpm test:agent
pnpm build:client
pnpm build:cms
pnpm exec playwright test
pnpm eval:search
pnpm eval:agent
```
