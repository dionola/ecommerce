# Azure deployment target

**Status:** scaffolded in Phase 12, **not deployed**. No Azure credentials exist here, so
Terraform `plan`/`apply`, live smoke tests and result files were not run. `terraform validate`
passes against `azurerm` 4.81.

## What it is

```text
Static Web App (Vite storefront)
        │
        ▼
Container Apps: CMS (Payload/Next.js) + agent (FastAPI)
        │ DATABASE_URL
        ▼
PostgreSQL Flexible Server B1ms + pgvector
        │
        ├─ Blob container "media"
        └─ Storage Queue "webhook"
```

Files: `deploy/azure/` (`main.tf`, `variables.tf`, `outputs.tf`, `providers.tf`,
`terraform.tfvars.example`), `cms/Dockerfile`, `agent/Dockerfile.container`, and the Azure
storage/queue branches in `cms/src/payload.config.ts` and `cms/src/channels/metaQueue.ts`.

## Why it is used here

- It proves the same CMS/agent/schema on a second cloud without AWS.
- Container Apps scale to zero; Postgres B1ms is the smallest practical managed database.
- Blob and Storage Queue replace S3/SQS; Key Vault and managed identity replace SSM/Secrets
  Manager.
- Content Safety F0 gives a free moderation tier; Azure OpenAI is optional because quota is
  account-specific.
- The target is disposable, so the cost is bounded to a short test window.

## Terraform layout

- **Resource group + Log Analytics + Container Apps environment.**
- **PostgreSQL Flexible Server** `B_Standard_B1ms`, PostgreSQL 16, 32 GB, 7-day backups,
  public access with an Azure-services firewall rule. `azure.extensions = vector,pg_trgm`.
- **Storage account** with a private `media` container and `webhook` queue.
- **Key Vault** with RBAC and a deny-by-default network ACL. A user-assigned identity gets
  `Key Vault Secrets User`; Container Apps use `key_vault_secret_id` refs. Set
  `key_vault_allowed_cidrs` to the operator and Container Apps egress range before apply.
- **CMS Container App** port 3000, `/api/health`, `min 0`/`max 1`, Key Vault secrets for DB,
  Payload/session, agent tokens, storage connection.
- **Agent Container App** port 8080, `/health`, `min 0`/`max 1`, Key Vault secrets for DB,
  admin/eval/Turnstile, Content Safety and Azure OpenAI.
- **Static Web App Free** for the storefront.
- **Optional Azure OpenAI** account + deployment, disabled by default.
- **Content Safety F0** by default; 5,000 text records/month, then throttled.

## Media and queue

`cms/src/payload.config.ts` now selects `MEDIA_STORAGE=azure` when
`AZURE_STORAGE_CONNECTION_STRING` is set and uses `@payloadcms/storage-azure` with a private
container. `AZURE_STORAGE_ACCOUNT`/`AZURE_STORAGE_BASE_URL` provide the public base URL.

`cms/src/channels/metaQueue.ts` now publishes to Azure Storage Queue when
`AZURE_STORAGE_CONNECTION_STRING` is set; otherwise it uses SQS (`WEBHOOK_QUEUE_URL`). The worker
chooses the matching consumer. This avoids an Azure deployment that silently depends on AWS.

## Images

- **CMS:** `cms/Dockerfile`, built from the repo root, Next standalone output. The public CMS URL
  is a build arg because `NEXT_PUBLIC_*` is compiled in.
- **Agent:** `agent/Dockerfile.container`, a normal `python:3.12-slim` uvicorn image. The Lambda
  Dockerfile stays for AWS.
- Push to GHCR or another registry. Private registries need a Container App registry credential;
  the scaffold assumes public packages or a later registry block.

## Two-phase apply

Container Apps FQDNs are generated. The agent can reference the CMS FQDN directly, but the CMS's
`AGENT_URL` and absolute URLs cannot reference its own/agent FQDN without a cycle. The runbook:

1. Apply with placeholder `cms_public_url`/`agent_public_url`.
2. Read the outputs.
3. Set the real URLs and apply again.

## Verification checklist

1. `GET /api/health` on the CMS and `/health` on the agent.
2. One cited answer and one SSE stream.
3. Search returns products; one checkout and one COD order.
4. One Meta event through Blob/Queue/inline.
5. `EVAL_BUDGET_USD=... EVAL_REQUIRE_REAL=1 pnpm eval:agent` against the deployed agent.
6. Sentry/Langfuse events; Azure Monitor logs.
7. Record timings, model, eval scores and ₱ cost in `docs/deploy/results/azure-<date>.json`.
8. `terraform destroy`; confirm the resource group and billable resources are gone.

## Cost notes (6 December 2026)

- PostgreSQL B1ms in Southeast Asia is about **$0.026/hour** (~$19/month) plus 32 GB storage
  (~$4.42/month); a 4-hour test is roughly **$1.50–2.50** with tokens.
- Content Safety F0 is free up to 5,000 text records/month; usage stops at the cap.
- Container Apps scale to zero; Static Web App Free.
- Azure OpenAI is billed per token when enabled; check the model/region price.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** Azure
  OpenAI deployment, Content Safety, regional model availability, data residency.
- **Domain 2 — Implementation and Integration (26%):** Container Apps, Key Vault refs, managed
  identity, PostgreSQL extensions, Blob/Queue adapters.
- **Domain 3 — AI Safety, Security and Governance (20%):** Content Safety, Key Vault, public
  ingress, secrets, budget.
- **Domain 4 — Operational Efficiency and Optimization (12%):** scale-to-zero, B1ms, F0,
  disposable target.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** `terraform validate`, probes,
  smoke/eval, teardown.

## Interview questions

**Q: Why Container Apps instead of AKS?**
The workload is two small HTTP services. Container Apps gives ingress, TLS, scale-to-zero and
revisions without a cluster to operate. AKS is the scale/control option, not the demo option.

**Q: How do the containers get secrets?**
A user-assigned managed identity has `Key Vault Secrets User`; each Container App declares a
Key Vault secret reference and env vars point at the secret name. The secret value is not in
Terraform state or the container spec.

**Q: Why is Azure OpenAI optional?**
Model and quota access are subscription/region-specific. The flag lets the infrastructure deploy
and the agent run in mock mode until the model is available.

**Q: How does the CMS store media?**
`@payloadcms/storage-azure` with a private container, selected by `MEDIA_STORAGE=azure`. The
Payload read route remains the access-controlled path.

**Q: What will fail first in a real deploy?**
Likely model/quota availability, Container Apps pulling a private GHCR image, or the two-phase
URL apply. The runbook checks those explicitly.
