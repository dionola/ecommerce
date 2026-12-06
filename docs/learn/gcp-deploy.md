# GCP deployment target

**Status:** scaffolded in Phase 13, **not deployed**. No GCP credentials exist here; Terraform
`validate` passes against Google provider 8.x, but `plan`/`apply` were not run.

## What it is

```text
Firebase Hosting (Vite storefront)
        │
        ▼
Cloud Run: CMS (Payload/Next.js) + agent (FastAPI)
        │ Cloud SQL Unix socket
        ▼
Cloud SQL PostgreSQL 16 + pgvector
        │
        ├─ GCS bucket "dionola-media"
        └─ Pub/Sub topic "webhook"
```

Files: `deploy/gcp/` (`main.tf`, `variables.tf`, `outputs.tf`, `providers.tf`,
`terraform.tfvars.example`), `firebase.json`, `.firebaserc.example`, and the GCS/Pub/Sub
branches in `cms/src/payload.config.ts` and `cms/src/channels/metaQueue.ts`.

## Why it is used here

- It proves the same CMS/agent on a third cloud and completes the four-target comparison.
- Cloud Run scales to zero; Cloud SQL `db-f1-micro` is the cheapest managed database.
- GCS and Pub/Sub replace Blob/Storage Queue and S3/SQS; Secret Manager replaces Key Vault/SSM.
- Vertex AI + Model Armor is the GCP safety path because the OpenAI-compatible Vertex endpoint
  does not expose Gemini `safetySettings`.
- The target is disposable; the cost is bounded to a short test window.

## Key wiring

- **Database:** Cloud SQL has no public IP. Cloud Run mounts the instance at `/cloudsql`; the
  `DATABASE_URL` is
  `postgresql://payload:<pass>@localhost/phcommerce?host=/cloudsql/<project>:<region>:<instance>`.
  The CMS migrations create `vector` and `pg_trgm`.
- **Media:** `@payloadcms/storage-gcs` with `MEDIA_STORAGE=gcs`, `GCS_BUCKET`, and the runtime
  service account's bucket `objectAdmin` role.
- **Queue:** `PUBSUB_TOPIC` and `PUBSUB_SUBSCRIPTION` select Pub/Sub in `metaQueue.ts`; the
  worker can pull from the subscription. The worker runtime is a deployment decision.
- **Secrets:** Secret Manager holds the database URL, Payload/session secrets, agent tokens and
  eval/jobs secrets. Cloud Run env vars use secret version refs.
- **Safety:** `google_model_armor_template` enables RAI, prompt-injection/jailbreak, SDP and
  malicious-URI filters. The agent's `MODEL_ARMOR_TEMPLATE`/`LOCATION` point at it.
- **Storefront:** `firebase.json` publishes `client/dist`, rewrites unknown paths to
  `index.html`, and adds basic headers.

## Images

- CMS: `cms/Dockerfile` (Next standalone), built from the repo root with the final
  `NEXT_PUBLIC_SERVER_URL`.
- Agent: `agent/Dockerfile.container` (normal Python/uvicorn image).

Push to `<region>-docker.pkg.dev/<project>/dionola/{cms,agent}:<tag>`.

## Two-phase apply

Cloud Run generates URIs. The agent reads the CMS URI directly; the CMS's `AGENT_URL` and
`NEXT_PUBLIC_SERVER_URL` come from variables. Apply once, read `cms_url`/`agent_url`, set
`agent_public_url`/`cms_public_url`, apply again.

## Verification checklist

1. CMS `/api/health` and agent `/health`.
2. One cited answer and one SSE stream.
3. Search, checkout and COD order.
4. One Meta event through Pub/Sub.
5. `EVAL_BUDGET_USD=... EVAL_REQUIRE_REAL=1 pnpm eval:agent`.
6. Sentry/Langfuse + Cloud Logging.
7. Record timings, model id, scores and ₱ cost in `docs/deploy/results/gcp-<date>.json`.
8. `terraform destroy`; confirm Cloud SQL, Cloud Run, GCS and Pub/Sub are gone.

## Cost notes (6 December 2026)

- Cloud SQL `db-f1-micro` in Singapore is about **$0.0147/hour** (~$10.7/month) plus ~10 GB SSD
  (~$1.7) → **~$12.4/month** if left running; a 4-hour test is roughly **$1.50–2** with tokens.
- Cloud Run scales to zero; Firebase Hosting has a free tier; GCS/Pub/Sub are minor.
- Vertex AI is billed per token; check the Gemini model price for the region.
- Model Armor has a free tier/allowance; confirm current limits before enabling in production.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** Vertex
  model, Model Armor, data residency, token/cost metadata.
- **Domain 2 — Implementation and Integration (26%):** Cloud Run, Cloud SQL socket, GCS,
  Pub/Sub, Secret Manager, Terraform.
- **Domain 3 — AI Safety, Security and Governance (20%):** Model Armor, IAM, secret refs,
  public ingress, budget.
- **Domain 4 — Operational Efficiency and Optimization (12%):** scale-to-zero, smallest DB,
  disposable target.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** `terraform validate`, probes,
  smoke/eval, teardown.

## Interview questions

**Q: Why mount Cloud SQL instead of using a public IP?**
Cloud Run's built-in Cloud SQL connector uses a Unix socket and needs no VPC connector or
public database endpoint. It is the cheapest secure path for two small services.

**Q: Why Model Armor instead of Gemini safety settings?**
The OpenAI-compatible Vertex endpoint used by the provider layer does not expose Gemini
`safetySettings`. Model Armor is the enforceable layer and can also screen prompt injection.

**Q: How does the Meta queue work on GCP?**
The CMS publishes to Pub/Sub when `PUBSUB_TOPIC` is set; the worker pulls from the
subscription. The same code still supports SQS and Azure Storage Queue.

**Q: What is still missing?**
A real GCP deployment and worker runtime. Terraform does not deploy the Pub/Sub pull worker; a
Cloud Run worker pool, GKE, or a long-lived container is a deployment choice.
