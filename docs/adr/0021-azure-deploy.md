# ADR 0021 — Azure target: Container Apps, Flexible Server, Blob and Content Safety

**Status:** accepted; scaffolded in Phase 12, not deployed
**Date:** 6 December 2026

## Context

The Azure target is a deploy → test → record → destroy cycle. It must run the same storefront,
Payload CMS and agent without AWS. The stack needs a database, object storage, a queue, secrets,
Azure OpenAI, Content Safety and a place to run both the CMS and the agent. There are no Azure
credentials in this checkout.

## Decision

- **Terraform with `azurerm ~> 4.0`** in `deploy/azure/`. Local state, with the lock file
  committed. Resource group, Log Analytics and Container Apps environment.
- **Container Apps** for the CMS and agent, external HTTPS ingress, scale to zero (`min 0`,
  `max 1`), health probes and a user-assigned managed identity. The CMS uses port 3000 and
  `/api/health`; the agent uses 8080 and `/health`.
- **PostgreSQL Flexible Server B1ms**, 32 GB, public access with an Azure-services firewall rule
  for the test. `azure.extensions = vector,pg_trgm`; the CMS migrations create the extensions.
  The generated password is stored in Key Vault.
- **Blob + Storage Queue.** The CMS gets a new `@payloadcms/storage-azure` adapter (`MEDIA_STORAGE=azure`).
  The Meta queue publisher/worker now supports Azure Storage Queue in addition to SQS.
- **Key Vault with RBAC and a deny-by-default network ACL.** A user-assigned identity gets
  `Key Vault Secrets User`; Container Apps reference versionless Key Vault secrets. No secret
  value sits in Terraform state or the container spec. Set `key_vault_allowed_cidrs` to the
  operator IP and Container Apps egress before apply (or use a private endpoint/VNet).
- **Content Safety F0** by default: 5,000 text records/month, then throttled. Azure OpenAI is
  optional (`enable_azure_openai`), because model/version/quota access varies by subscription.
  When disabled, the agent runs the mock provider so the infrastructure can still be tested.
- **Static Web App Free** for the Vite storefront.
- **Two-phase URLs.** Container Apps get generated FQDNs. The agent reads the CMS FQDN directly;
  the CMS's `AGENT_URL` and absolute URLs come from variables, so the runbook applies once,
  sets the outputs, then applies again.
- **Teardown after recording.** This target is not intended to stay live.

## Alternatives

- **Container Apps for the storefront too.** One platform, but Static Web Apps is free and
  already the Azure plan.
- **Private PostgreSQL + VNet.** Better isolation, more setup and cost; B1ms public with the
  Azure-services rule is the test default.
- **Azure OpenAI always on.** Deployments fail without model/quota access; the flag keeps the
  infrastructure testable.
- **Content Safety S0.** Better rate limits, but F0 is enough for a demo and stops at the cap.
- **SQS only.** The queue code would not run on Azure; the Azure Storage Queue path is needed.

## Consequences

- The first apply uses placeholder public URLs; a second apply sets the correct CMS/agent URLs.
- The CMS image must be built with the final `NEXT_PUBLIC_SERVER_URL` because Next public env is
  build-time. The agent image uses the normal Python container Dockerfile, not the Lambda image.
- The CMS needs a new Blob adapter dependency and the queue needs `@azure/storage-queue`; both are
  added and typechecked.
- Public PostgreSQL + Azure-services firewall is a test posture, not production hardening.
- The Key Vault network ACL starts with no IP rules; a real apply must set the operator IP and
  the Container Apps egress range, or the secret references cannot resolve.
- Azure OpenAI/Content Safety quotas, model version and region availability must be verified
  before enabling them.
- No Azure credentials exist here, so no `plan`, `apply`, live smoke test or result file exists.
