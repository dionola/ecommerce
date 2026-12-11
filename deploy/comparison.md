# Deployment profiles — v3 self-hosting

**Status:** 11 December 2026 (ADR 0024 + 0025). Three supported profiles,
one core codebase, one portal manifest. Azure and GCP scaffolds are parked
(`deploy/azure/`, `deploy/gcp/` kept for reference, not maintained, not in
the portal). Costs are list-price estimates — recheck before quoting.

| | Startup Stack (default) | AWS (own account) |
|---|---|---|
| Storefront | Cloudflare Pages | Amplify Hosting (static) |
| CMS/API | Fly.io container, Singapore, scale-to-zero | Amplify `WEB_COMPUTE` (spike-gated) |
| Chatbot | LangGraph service on Fly — only if enabled | **Strands on Lambda + Bedrock** — only if enabled |
| Database | Neon Postgres + pgvector (free tier) | Neon by default; Aurora Serverless v2 optional (see `docs/self-host/aws.md` gate) |
| Media | Cloudflare R2 (S3 adapter) | S3 (same adapter) |
| Queue | Inline webhook processing | SQS + DLQ (Meta channels) |
| LLM | BYOK OpenAI-compatible key | Bedrock via IAM (no key) |
| IaC | OpenTofu (`deploy/startup/tofu/`) + Fly `fly.toml` templates + GitHub Actions in the owner's fork; state in owner's R2 bucket | CDK (`infra/`) → versioned CloudFormation template; state = the stack in the owner's account |
| Secrets | Fly secrets from repo secrets; DB URI fetched from Neon API (never in tofu state) | SSM SecureString parameters (names via CDK context) |
| Est. idle cost | ≈ $0 (free tiers + scale-to-zero storage) | ≈ $0–2 (Aurora only if chosen) |
| Biggest open risk | First real deploy + Fly cold starts | CMS→Strands edge proxy, Payload-on-Amplify spike, image publishing for Launch Stack |

**Self-hosted profile** (ADR 0025, `deploy/self-hosted/`, guide
`docs/self-host/self-hosted.md`): Docker Compose on the owner's own
machine — Postgres+pgvector, Payload CMS, Caddy storefront, optional
LangGraph agent (Compose profile) — published via **Cloudflare Tunnel**
(loopback binds only, no open ports). Cost = the machine/electricity +
optional AI usage. Owner carries host patching and backups.

Both profiles share: Payload collections/endpoints, the 10 tool contracts,
verifier/guardrails behaviour, eval datasets, commerce rules (centavos,
reservations, COD/PayMongo/Stripe adapters), and the portal manifest
(`portal/generate.mjs`). Switching tracks is a redeploy, not a rewrite.

User-facing setup: [`docs/self-host/`](../docs/self-host/README.md).
Design record: [ADR 0024](../docs/adr/0024-selfhost-two-profiles.md).
Historical four-target comparison (AWS/startup/Azure/GCP scaffolds):
git history / `docs/GAP_AUDIT.md`.
