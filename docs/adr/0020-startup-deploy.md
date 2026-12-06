# ADR 0020 — Startup target: Cloudflare Pages, Vercel and Neon

**Status:** accepted; scaffolded in Phase 11, not deployed
**Date:** 6 December 2026

## Context

The startup profile is the cheap test cycle: deploy, test, record, destroy. It must run the
same Payload CMS, agent and storefront without the AWS control plane. Vercel's Python runtime
now supports ASGI with streaming and a 300-second Hobby duration, so the agent can run there
rather than reusing the AWS Lambda.

## Decision

- **Storefront on Cloudflare Pages.** Static Vite build; `client/public/_redirects` handles
  React Router deep links; `_headers` adds basic security headers. `deploy/startup/wrangler.toml`
  points at `client/dist`.
- **CMS on Vercel.** Root directory `cms`, Next.js, Singapore region. Build uses the workspace
  `pnpm build`; the project must have access to the repository workspace. Media uses Vercel
  Blob by default, or the S3 adapter against Cloudflare R2.
- **Agent on Vercel Python.** Root directory `agent`, `[tool.vercel] entrypoint = "app.main:app"`,
  300 s max duration and streaming. The container/AWS Lambda path remains available.
- **Neon PostgreSQL with pgvector.** `deploy/startup/neon.sql` installs `vector` and
  `pg_trgm`; the CMS migrations and seed run against the pooled connection string.
- **No SQS dependency in this target.** Leave `WEBHOOK_QUEUE_URL` empty for inline Meta
  processing, or run the worker in a small container with Neon access. The AWS queue remains
  the AWS-specific path.
- **Destroy after the test run.** Delete Vercel projects, the Pages project and the Neon
  project after recording results; this target does not stay live.

## Alternatives

- **Vercel for the storefront too.** Fewer platforms, but Cloudflare Pages is free and the
  startup profile already uses Cloudflare for R2.
- **Reuse the AWS agent.** Avoids a second runtime, but ties the cheap target to AWS and its
  VPC/Aurora choices.
- **Neon + Vercel Blob only.** Simple; R2 remains an option when Blob is not wanted.
- **Keep the SQS worker.** SQS is not free of AWS setup and adds a queue dependency to the
  cheap target; inline or an external worker is enough for the demo.
- **Vercel Pro.** Hobby is non-commercial; if the demo is commercial, budget for Pro.

## Consequences

- Vercel Hobby is for personal/non-commercial use; a commercial demo needs Pro.
- Python bundles are capped at 500 MB; the agent's dependencies fit today. Exclude tests and
  development files with `.vercelignore`.
- Vercel functions have a 300 s Hobby duration; one agent turn is well below that, but a long
  stream is bounded.
- Neon free is 100 CU-hours/project/month, 1 GB and scale-to-zero; confirm current limits.
- Cloudflare Pages and R2 have their own quotas; verify before a public demo.
- No credentials exist in this checkout, so nothing was deployed, tested against live URLs or
  recorded as a result.
