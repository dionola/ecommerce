# ADR 0009 — One portable core, four deploy targets

**Status:** accepted
**Date:** 6 December 2026

## Context

The repo must be a live AWS demo and a written comparison of AWS, Azure, GCP and a
startup-style stack. Forking the application per cloud would hide the differences that make
the comparison useful and would multiply maintenance.

## Decision

- Keep one application codebase. Differences live behind adapters for storage, queue, LLM,
  embeddings, safety and secrets, selected by configuration.
- Four targets, each in its own folder with its own IaC:
  - `deploy/aws` (CDK): Amplify, Lambda agent, Aurora Serverless v2, S3, SQS, Bedrock.
  - `deploy/startup`: Cloudflare Pages, Vercel, Neon, R2, a provider of choice.
  - `deploy/azure` (Terraform): Static Web Apps, Container Apps, Postgres Flexible B1ms,
    Blob, Storage Queue, Azure OpenAI/Foundry + Content Safety.
  - `deploy/gcp` (Terraform): Firebase Hosting, Cloud Run, Cloud SQL, GCS, Pub/Sub,
    Vertex AI + safety settings.
- A target is only "done" when it has a README runbook, `make deploy-*` / `make destroy-*`,
  a smoke test, a Playwright run, a real-model eval subset, a results JSON and a teardown
  check.
- AWS is the only target that stays up. The others are deploy → test → record → destroy.
- Regions: AWS `ap-southeast-1`, Azure Southeast Asia, GCP `asia-southeast1`, Neon/Vercel
  Singapore.

## Alternatives considered

- **One cloud only.** Less learning and a weaker comparison.
- **A separate branch/fork per cloud.** Drifts immediately; the comparison would measure
  divergent code.
- **Kubernetes everywhere.** Too much operational surface for a demo; revisit only at the
  "huge" scale stage.

## Consequences

- Every new feature must work through the adapter interfaces and be tested on at least the
  mock provider.
- The comparison is honest only if the same commit, datasets and prompts run on every target.
- Some platform-specific compromises are unavoidable; each gets an ADR and a note in
  `docs/deploy/comparison.md`.
