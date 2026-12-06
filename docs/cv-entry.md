# CV entry

## dionola — PH commerce platform and AI shopping assistant

**Role:** solo full-stack / AI engineer · **Stack:** React 19, Vite, Payload 3, Next.js 16,
PostgreSQL/pgvector, Python 3.12, FastAPI, LangGraph, AWS CDK, Terraform, OpenTelemetry,
Sentry, Langfuse.

- Rebuilt a Philippine home-goods store as a Payload CMS + React storefront with guest checkout,
  promos, COD/PayMongo adapters, Lalamove quotes, reviews, PDF receipts and an English/Taglish
  search layer over the recovered 897-product catalog.
- Built a LangGraph assistant with 10 strict Pydantic tools, a Postgres checkpointer, real token
  streaming, citations and a deterministic price/stock verifier; the mock provider keeps CI
  deterministic and real providers sit behind one retry/fallback interface.
- Added provider safety and abuse controls: Bedrock Guardrails, Azure Content Safety and Vertex
  Model Armor behind one fail-closed interface, plus card/OTP blocking, Postgres rate limits, a
  daily budget, a kill switch and Turnstile.
- Added a 35 RAG + 35 tool eval harness with actual tool-call accuracy, p95 latency, ₱/turn cost,
  a versioned LLM judge and a manual cross-provider workflow; the committed result is labelled
  mock, and no real-model claim is made without credentials.
- Wired native OpenTelemetry → Langfuse and Sentry across the agent, CMS and storefront, with
  W3C `traceparent`/`x-trace-id` propagation and PII redaction.
- Made the Meta channel queue-first (SQS/Azure Storage Queue/Pub/Sub), moved the Graph token to a
  Bearer header, updated to Graph v27 and added human takeover from Page-inbox echoes.
- Scaffolded four deploy targets: AWS CDK (Aurora Serverless v2, Amplify, Lambda streaming,
  Bedrock IAM, budget), Vercel/Neon/Cloudflare, Azure Container Apps/Flexible Server/Blob/Content
  Safety, and GCP Cloud Run/Cloud SQL/GCS/Pub/Sub/Vertex/Model Armor; `cdk synth` and Terraform
  `validate` pass, but no cloud deploy is claimed.
- Enforced quality gates: 148 agent tests at 92.58% coverage, 67 CMS tests, 32 client tests,
  ruff/mypy/complexity, Semgrep, gitleaks, pip-audit, pnpm audit, frozen lockfiles, axe,
  Lighthouse and a static ZAP baseline.

### Short version (3 bullets)

- Built a full-stack commerce platform with a 10-tool LangGraph assistant, Postgres memory,
  citations and a deterministic verifier; 148 agent tests at 92.58% coverage.
- Added a 35+35 eval harness with real tool-call/latency/₱ metrics, an LLM judge and a
  budget-capped cross-provider workflow; labelled the mock vs real gap honestly.
- Designed and scaffolded AWS, Vercel/Neon/Cloudflare, Azure and GCP deployments with one shared
  application codebase, and documented the measured local evidence separately from the
  unproven cloud runs.

### Do not write on the CV

- “Deployed to AWS/Azure/GCP” — the targets are scaffolded; no deploy or DNS cutover happened.
- “Achieved X% on a real model” — the committed eval is mock; real-model metrics are skipped.
- “Production p95” or “semantic search” — the load test has not run and the default vector is a
  local hash baseline.
