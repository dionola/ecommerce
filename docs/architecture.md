# Architecture

**Status (6 December 2026, `main` @ `ac2f2c4`):** this document separates what runs locally
today from the v2 target. The current assistant is a deterministic prototype; the four
deployment targets are not built. The verified gap list is in
[`docs/GAP_AUDIT.md`](GAP_AUDIT.md).

## Current local architecture

```mermaid
flowchart LR
  subgraph Browser
    S[Storefront<br/>React + Vite]
    A[Payload Admin<br/>/admin]
    W[Chat widget]
  end

  S -->|REST + HttpOnly cookies| C[Payload CMS<br/>Next.js]
  A --> C
  W -->|SSE framing| F[Agent<br/>FastAPI + LangGraph]
  C --> DB[(PostgreSQL<br/>+ pgvector)]
  C --> M[Media<br/>local, Blob or S3]
  C --> P[PayMongo / Stripe / COD adapters]
  C --> L[Lalamove / flat rate]
  C --> E[Email outbox<br/>Resend or console]
  F -->|10 tools| C
  F -->|policy RAG read| DB
  META[Messenger / Instagram] -->|signed webhook| C
  C -->|synchronous call| F
```

The CMS owns every write. The storefront reads public collections through Payload's REST API
and uses custom `/api/store/*` endpoints for carts, wishlists, checkout, orders and customer
sessions. Admin users authenticate with Payload; customers use a separate signed cookie issued
after Google credential verification (or a local mock sign-in).

The agent is a LangGraph `guardrail → agent ⇄ tools → verifier` graph. The model chooses from
10 Pydantic tools; identity and channel are injected server-side. A Postgres checkpointer
stores memory per `channel:user`, with turn/token budgets. Tokens stream from the provider, and
a verifier checks prices and stock against tool results. `USE_MOCK_LLM=true` uses a
deterministic provider for tests and does not choose tools. The provider layer
(`agent/app/providers`) supports Bedrock Converse, Azure OpenAI, Vertex AI and OpenAI with
retries and fallback. Search has local, Titan v2 and Cohere multilingual embedding adapters;
the local hash remains the default until the comparison run, and the Cohere reranker is
optional. Safety uses Bedrock Guardrails, Azure Content Safety or Vertex Model Armor behind
one interface; Postgres holds rate limits, daily usage and the kill switch, and Turnstile
guards the first web request. See `agent/app/graph.py`, `agent/app/tools.py`,
`agent/app/safety/`, `agent/app/abuse.py` and `cms/src/search/embeddings/`.

## Target v2 architecture

```mermaid
flowchart LR
  S[Storefront] -->|REST| C[Payload CMS]
  A[Payload Admin] --> C
  W[Web chat] -->|SSE| F[Agent<br/>FastAPI + LangGraph]
  M[Messenger / Instagram] -->|signed webhook + ack| Q[Queue adapter] --> WK[Worker] --> F
  F -->|model chooses tools| C
  F -->|hybrid retrieval read| DB[(PostgreSQL<br/>+ pgvector)]
  F -->|traces| O[OpenTelemetry<br/>Langfuse]
  C --> DB
  C --> PM[PayMongo / Stripe / Lalamove]
  C --> E[Email outbox]
  C -->|embedding job| Q
  subgraph Providers
    B[Bedrock Converse]
    AZ[Azure OpenAI / Foundry]
    G[Vertex AI]
    OAI[OpenAI]
  end
  F --> Providers
```

The target agent has 10 Pydantic-validated tools, a Postgres checkpointer, real token
streaming with citations sent first, a price/stock verifier, provider safety layers, a daily
token budget and a kill switch. The keyword router remains only as an offline test double.

## Boundaries and why

| Boundary | Rule | Reason |
| --- | --- | --- |
| Storefront → CMS | REST only, no direct DB | Keeps validation, hooks, access control and audit in one place. |
| Agent → CMS | Internal API with a service token for business writes; direct read of `content_chunks` for retrieval | Preserves CMS invariants while keeping retrieval fast. |
| Agent identity | Channel/user identity injected server-side, never chosen by the model | Prevents cross-customer order access. |
| Payments | `PaymentProvider` interface | PayMongo, Stripe and COD share one order flow. |
| Delivery | `ShippingProvider` interface | Lalamove quotes with a flat-rate fallback. |
| Admin | Payload auth + role access functions | One admin surface; no custom admin bundle in the storefront. |
| Customer auth | Google credential → CMS-signed session cookie | Avoids Cognito and password storage while keeping guest checkout. |
| Money | Integer centavos, VAT-inclusive | No floating-point drift; PHP has two decimals. |
| Provider layer | One async interface, adapters per cloud | The same agent runs on four targets without a fork. |

## Data ownership

Payload migrations own the business schema. The search tables live in a separate `search`
schema (`content_chunks`, HNSW cosine index, GIN FTS index, trigram index) and are managed by
committed SQL migrations. The agent only reads them. The v2 target adds LangGraph checkpoint
tables, `rate_limits`, `ai_usage_daily` and a Postgres job table where a native queue is not
available.

## Deployment profiles (target, not built)

| | AWS (live target) | Startup | Azure | GCP |
| --- | --- | --- | --- | --- |
| Storefront | Amplify Hosting | Cloudflare Pages | Static Web Apps | Firebase Hosting |
| CMS + agent | Payload on Amplify SSR; Lambda agent | Payload on Vercel; Vercel Python agent | Container Apps | Cloud Run |
| Database | Aurora Serverless v2, scale to 0 | Neon free | Postgres Flexible B1ms | Cloud SQL smallest tier |
| Media / queue | S3 / SQS | R2 / Postgres jobs | Blob / Storage Queue | GCS / Pub/Sub |
| LLM + safety | Bedrock + Guardrails | any provider | Azure OpenAI + Content Safety | Vertex AI + safety settings |
| Secrets | SSM Parameter Store | platform env | Key Vault + managed identity | Secret Manager |

AWS connectivity is an open ADR: Amplify compute is not in a VPC, so the CMS reaches Aurora
over a TLS public endpoint with a security group and strong credentials (no NAT Gateway, no
RDS Proxy). The Lambda Web Adapter must set `AWS_LWA_INVOKE_MODE=response_stream` to match the
Function URL.

## Runtime choices and status

- **Vercel** is planned for the startup target's client and CMS, not live.
- **Amplify Hosting** is planned for the AWS target; the Next.js 16 SSR bundle still needs a
  spike. The fallback is a Lambda container with the Web Adapter.
- **AWS Lambda + Web Adapter** is the planned agent runtime. The CDK stack exists but is not
  deployable as-is (no Bedrock IAM, reserved env var, no model id, no streaming adapter mode).
- **Neon** is the startup target's database and the simplest true scale-to-zero option today.
- **Langfuse and Sentry** are wired in the agent, CMS and storefront; cloud projects are not
  connected in this checkout, and empty keys make the SDKs no-ops.
- **OpenTelemetry** is the target tracing contract so every target reports to the same place.

See `docs/adr/` for decisions and `PLAN.md` for the phase breakdown. `docs/GAP_AUDIT.md` is the
authoritative current-state list.
