# ADR 0024 — Self-hosted v3: two profiles (Startup Stack + AWS), IaC-first

**Status:** accepted
**Date:** 2026-12-11
**Supersedes:** ADR 0023 (three tracks incl. Azure/Vercel), and the Azure/GCP parts of ADR 0021/0022 (parked, not maintained)

## Context

v3 targets non-technical owners who personally host one shop. Decisions taken
during planning narrowed the scope:

- No GCP. For big-cloud, **AWS only** (Azure parked: model-access approval,
  always-on database, and two-phase secret-vault deploys are the worst
  possible onboarding for non-technical users).
- The managed/self-host default is a **Startup Stack**: usage-priced services
  with free tiers and Git-based deploys, not big-cloud infrastructure.
- The chatbot is optional and **off by default**; off means no agent service
  exists at all on either profile.
- On AWS the agent runtime is **Strands Agents on Lambda + Bedrock**, not
  LangGraph. LangGraph (`agent/`) remains the Startup Stack runtime on Fly.
  The two share tool contracts, verifier, guardrails, identity tokens, and
  eval datasets (`agent-strands/`).

## Decision

1. **One portal, one manifest.** `portal/` collects shop basics, features,
   hosting track (startup|aws), and chatbot/platform choices into
   `shop-config.json` (`portal/generate.mjs` is the source of truth). Secrets
   are never in the config; owners paste keys into the target secret stores.
2. **IaC everywhere, one toolchain per profile.**
   - Startup: OpenTofu (`deploy/startup/tofu/`) owns Neon, Cloudflare Pages,
     R2, and Turnstile; Fly machines are declarative `fly.toml` templates
     rendered by the fork-side GitHub Actions workflow
     (`.github/workflows/startup-deploy.yml`: plan → apply → destroy).
     State lives in the customer's own R2 bucket per shop.
   - AWS: CDK (`infra/`) synthesizes to a versioned CloudFormation template
     launched in the customer's account. Chatbot resources exist only when
     context `chatEnabled=true`; `agentRuntime` must be `strands`. The
     monthly AWS Budget lives in the always-deployed data stack.
3. **Chatbot off by default, gated at every layer** (unchanged from ADR 0023):
   IaC creates no agent resource; CMS `CHAT_ENABLED=false` disables Meta
   auto-replies; agent returns resting 503 (LangGraph) / is not deployed
   (Strands Lambda absent); storefront `config.js` `chatEnabled:false`
   unmounts the widget with no rebuild.
4. **Platforms:** web widget, Messenger, Instagram (Meta). WhatsApp and
   others remain planned-only in the portal until an adapter exists.
5. **Database (both profiles): Neon Postgres + pgvector by default.**
   Aurora Serverless v2 remains the AWS scaffold option but its cheap
   variant is a publicly reachable endpoint (no fixed Lambda egress IP to
   allowlist; a NAT gateway destroys the cost goal) — see
   `docs/self-host/aws.md` decision gate.
6. **User guide:** `docs/self-host/` is canonical. `docs/v3-setup-guide.md`
   and `docs/v3-portal.md` describe the superseded three-track iteration.

## Consequences

- Two agent runtimes to keep behaviour-identical (contract tests in
  `agent-strands/tests/` mirror `agent/` semantics).
- AWS edge wiring for Strands (CMS endpoint invoking the Lambda with
  streaming + SSE to the widget, history loading, SQS consumer for Meta)
  is implemented as a handler contract in `agent-strands/app/handler.py`
  and remains spike-gated before the AWS track is sold as turnkey.
- Startup Stack replaces the Vercel scaffold: Vercel-specific configs are
  no longer maintained for v3 shops.
