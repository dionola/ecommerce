# Azure deploy runbook

**Status: scaffolded, not deployed.** There are no Azure credentials in this checkout. Terraform
`init -backend=false` and `validate` pass against `hashicorp/azurerm` 4.81; `plan`/`apply` were
not run and no Azure resource was created.

```text
Static Web App (Vite storefront)
        │ VITE_CMS_URL / VITE_AGENT_URL
        ▼
Container Apps: CMS (Payload/Next.js) + agent (FastAPI)
        │ DATABASE_URL
        ▼
PostgreSQL Flexible Server B1ms + pgvector
        │
        ├─ Blob container "media"
        └─ Storage Queue "webhook"
```

## Preflight

```bash
az login
az account show
terraform version
```

Confirm the subscription, `southeastasia` (or another) region, budget (~$1.50–2.50 per short test)
and a teardown window. Set `key_vault_allowed_cidrs` to the operator IP and the Container Apps
egress range; the vault denies by default. `azurerm` is pinned to `~> 4.0`; the lock file records 4.81.

## Images

The Terraform variables default to GHCR tags. Build and push after the code is final:

```bash
# CMS image; build context is the repo root
docker build -f cms/Dockerfile \
  --build-arg NEXT_PUBLIC_SERVER_URL=https://<cms-url> \
  -t ghcr.io/dionola/ecommerce-cms:sha .

# Agent image for a normal container (not the Lambda image)
docker build -f agent/Dockerfile.container \
  -t ghcr.io/dionola/ecommerce-agent:sha agent/
```

If the GHCR packages are private, add a Container App registry credential or make the packages
public for the test. The current scaffold has no registry block.

## Apply

```bash
cd deploy/azure
cp terraform.tfvars.example terraform.tfvars
# edit images, region and optional Azure OpenAI settings
terraform init
terraform validate
terraform plan -out=tfplan
terraform apply tfplan
```

The first apply uses placeholder `cms_public_url`/`agent_public_url`. Read the outputs, set the
real URLs (and `client_public_url` if using a custom domain), then run `terraform apply` again so
the CMS's `AGENT_URL` and absolute URLs are correct. The agent's `CMS_URL` uses the CMS Container
App FQDN directly.

Run migrations against the PostgreSQL FQDN using the generated secret from Key Vault, then seed
the catalog and index:

```bash
terraform output -raw database_fqdn
# fetch database-url from Key Vault (or compose it from the generated password)
DATABASE_URL='postgresql://payload:...@<fqdn>:5432/phcommerce?sslmode=require' \
  pnpm --dir cms migrate
# import/seed/index as in the local runbook
```

## What Terraform creates

- Resource group, Log Analytics, Container Apps environment.
- PostgreSQL Flexible Server B1ms, database `phcommerce`, `azure.extensions = vector,pg_trgm`,
  and an Azure-services firewall rule. The CMS migration creates the extensions.
- Blob container `media` and Storage Queue `webhook`.
- Key Vault with RBAC; DB, Payload/session secrets, agent tokens, storage connection string,
  Content Safety/OpenAI keys. Container Apps read them through a user-assigned identity with
  `Key Vault Secrets User`.
- CMS Container App always; agent Container App only when `enable_agent = true`
  (v3 portal toggle, default false — no chatbot service at all when off).
  Both min 0, max 1, external HTTPS ingress, health probes, Key Vault secret refs.
  `payments_mode` and `daily_ai_budget_usd` are the other portal variables.
- Azure AI Content Safety `F0` (5,000 text records/month, then throttled).
- Optional Azure OpenAI account + `gpt-5-mini` deployment when `enable_azure_openai = true`.
  Check model/version/quota availability first; disabled by default.
- Static Web App Free for the storefront.

## Post-apply

1. Deploy the storefront to the Static Web App:
   ```bash
   pnpm --dir client build
   # with VITE_CMS_URL and VITE_AGENT_URL set at build time
   npx @azure/static-web-apps-cli deploy client/dist \
     --deployment-token "$(terraform output -raw static_web_app_api_key)"
   ```
2. Set the CMS/agent public URLs and re-apply.
3. Verify `/api/health` (CMS) and `/health` (agent), one cited answer, one checkout and one Meta
   inline/queue event.
4. Run the eval subset with a budget cap.
5. Record results in `docs/deploy/results/azure-<date>.json`.

## Destroy

```bash
cd deploy/azure
terraform destroy
```

This is a test target. Confirm the resource group is empty and no Key Vault soft-delete, storage
or Container Apps resource remains billable. Key Vault is configured to purge soft-deleted
secrets on destroy.
