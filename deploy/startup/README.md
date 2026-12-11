# Startup Stack target (v3)

**Status:** IaC + workflow implemented and locally validated
(`tofu validate`, `cdk synth` n/a, portal/agent tests). **Not yet deployed
to a real account from this repo** — first deploy is a trial; follow the
verify checklist in the guide.

Canonical owner guide: [`docs/self-host/startup-stack.md`](../../docs/self-host/startup-stack.md)
(portal walkthrough: [`docs/self-host/README.md`](../../docs/self-host/README.md)).

| Piece | Choice | Where |
| --- | --- | --- |
| Storefront | Cloudflare Pages | OpenTofu `deploy/startup/tofu/cloudflare.tf`; deployed by workflow (`wrangler pages deploy`) |
| CMS | Fly.io container (`cms/Dockerfile`, standalone Next) | `deploy/startup/fly/cms.toml` (rendered by workflow) |
| Chatbot (optional) | LangGraph agent on Fly (`agent/Dockerfile.container`) | `deploy/startup/fly/agent.toml`; **only created when `chatbot_enabled=true`** |
| Database | Neon Postgres + pgvector, Singapore, suspends when idle | OpenTofu `neon.tf`; URI fetched via Neon API at deploy (`scripts/neon-connection-uri.sh`), never stored in state |
| Media | Cloudflare R2 via Payload S3 adapter | OpenTofu `cloudflare_r2_bucket` |
| State | Shop's own R2 bucket (private) | `scripts/bootstrap-state.sh`, `tofu/backend.tf.example` |
| Deploy/update/destroy | GitHub Actions in the owner's fork | `.github/workflows/startup-deploy.yml` (plan → apply → destroy) |

The previous Vercel-based startup scaffold (`cms/vercel.json`,
`agent/vercel.json`, `wrangler.toml` Pages-only flow) is superseded by
ADR 0024 and no longer maintained for v3 shops.

Quick local validation (no accounts needed):

```bash
cd deploy/startup/tofu && tofu init -backend=false && tofu validate && tofu fmt -check
node --test portal/generate.test.mjs
```

Manual fallback (if you prefer driving tools yourself instead of the
workflow): same steps the workflow runs — `tofu init/plan/apply` with
`terraform.tfvars` from the portal, `fly apps create` + `fly secrets set`
+ `fly deploy --config <rendered toml>` for CMS (and agent when enabled),
`pnpm --dir cms migrate` with the Neon URI, then build the client and
`wrangler pages deploy`. The guide's §4 lists the exact order.
