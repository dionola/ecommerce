# ADR 0022 — GCP target: Cloud Run, Cloud SQL, GCS, Pub/Sub and Model Armor

**Status:** accepted; scaffolded in Phase 13, not deployed
**Date:** 6 December 2026

## Context

The GCP target is the last test cycle: deploy → test → record → destroy. It must run the same
Payload CMS, agent and Vite storefront with GCP-native storage, queue, secrets and Vertex AI.
There are no GCP credentials in this checkout.

## Decision

- **Terraform with the Google provider 8.x** in `deploy/gcp/`. Firebase Hosting config lives at
  the repo root (`firebase.json`) and is deployed with the Firebase CLI.
- **Cloud Run v2** for the CMS and agent: public ingress, scale-to-zero, startup/liveness
  probes, Secret Manager env refs and a Cloud SQL Unix-socket volume. The CMS uses port 3000,
  the agent 8080.
- **Cloud SQL PostgreSQL 16 `db-f1-micro` with no public IP.** Cloud Run mounts the instance at
  `/cloudsql`; `DATABASE_URL` uses `?host=/cloudsql/<connection-name>`. The smallest tier is
  enough for the test and keeps the cost near **$1.50–2** for a short run.
- **GCS** for media via `@payloadcms/storage-gcs` (`MEDIA_STORAGE=gcs`), uniform bucket access.
- **Pub/Sub** for the Meta webhook: the queue publisher/worker support a topic/subscription
  when `PUBSUB_TOPIC`/`PUBSUB_SUBSCRIPTION` are set, alongside SQS and Azure Storage Queue.
- **Secret Manager** for the database URL, Payload/session secrets, agent tokens and eval/jobs
  secrets. Cloud Run reads secret versions; the runtime service account has
  `secretmanager.secretAccessor`.
- **Vertex AI** with `google/gemini-3.5-flash-lite` and a **Model Armor** template for safety.
  The template enables RAI filters, prompt-injection/jailbreak, SDP and malicious-URI filters.
- **One service account** with least-privilege project roles: Cloud SQL client, Secret Manager
  accessor, Vertex AI user, Model Armor user, log/metric writer, plus bucket object admin and
  Pub/Sub publisher/subscriber.
- **Two-phase URLs.** The agent reads the CMS Cloud Run URI directly; the CMS's `AGENT_URL` and
  absolute URL come from variables, so apply, read outputs, set URLs, apply again.

## Alternatives

- **GKE.** More control, a cluster to operate; Cloud Run is the demo path.
- **Cloud SQL public IP.** Simpler network, less secure; the Unix socket avoids it and needs no
  VPC connector.
- **Cloud Storage static hosting instead of Firebase.** Firebase Hosting gives SPA rewrites and
  a CDN with less setup.
- **Vertex SDKs instead of the OpenAI-compatible endpoint.** The provider layer already speaks
  the compatible endpoint; Model Armor covers the safety gap because that endpoint does not
  expose Gemini `safetySettings`.
- **SQS/Azure Queue only.** The queue abstraction now has a GCP path.

## Consequences

- Terraform state contains the generated secret values; treat state as sensitive and use a
  remote backend before a real deployment.
- Pub/Sub pull worker support is in the CMS worker, but the worker runtime on GCP is a
  deployment decision (Cloud Run worker pool, GKE, or a long-lived container). The topic and
  subscription exist; the current Terraform does not deploy the worker.
- Model Armor regional availability and `roles/modelarmor.user` must be confirmed in the target
  project; the template location defaults to `asia-southeast1`.
- Cloud SQL `db-f1-micro` and Cloud Run scale-to-zero keep the test cheap but add cold starts.
- No GCP credentials exist here, so no `plan`, `apply`, live smoke test or result file exists.
