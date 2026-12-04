# Architecture

## Current (Phase 1)

```mermaid
flowchart LR
  subgraph Browser
    S[Storefront<br/>React + Vite]
    A[Payload Admin<br/>/admin]
  end

  S -->|REST + HttpOnly cookies| C[Payload CMS<br/>Next.js :3000]
  A --> C
  C --> DB[(PostgreSQL<br/>+ pgvector)]
  C --> BLOB[Vercel Blob<br/>media adapter]
  C --> AUDIT[(audit_logs)]
```

The CMS owns every write. The storefront reads public collections through Payload's REST
API and uses custom `/api/store/*` endpoints for carts, wishlists and customer sessions.
Admin users authenticate with Payload; customers use a separate signed cookie issued after
Google credential verification.

## Target (Phases 2–5)

```mermaid
flowchart LR
  S[Storefront] -->|REST| C[Payload CMS]
  A[Payload Admin] --> C
  W[Web chat] -->|SSE| F[Agent Lambda<br/>FastAPI + LangGraph]
  M[Messenger / Instagram] --> API[API Gateway] --> Q[SQS] --> H[Webhook worker] --> F
  F --> B[Bedrock<br/>Claude + Titan]
  F --> L[Langfuse]
  F -->|tools| C
  F -->|retrieval read| DB[(Neon Postgres<br/>+ pgvector)]
  C --> DB
  C --> PM[PayMongo / Stripe / Lalamove]
  C --> E[SQS embed jobs] --> EW[Embed worker] --> B
  C --> R[Resend email]
```

## Boundaries and why

| Boundary | Rule | Reason |
| --- | --- | --- |
| Storefront → CMS | REST only, no direct DB | Keeps validation, hooks, access control and audit in one place. |
| Agent → CMS | Internal API for business writes; direct read of `content_chunks` | Retrieval is read-heavy and latency-sensitive; orders/carts must preserve CMS invariants. |
| Payments | `PaymentProvider` interface | PayMongo primary, Stripe secondary, COD fallback; webhook handlers stay provider-agnostic. |
| Delivery | `ShippingProvider` interface | Lalamove quotes plus flat-rate fallback. |
| Admin | Payload auth + role access functions | One admin surface; no custom admin bundle in the storefront. |
| Customer auth | Google credential → CMS-signed session cookie | Avoids Cognito and password storage while keeping guest checkout. |
| Money | Integer centavos, VAT-inclusive | No floating-point drift; PHP has two decimals. |

## Data ownership

Payload migrations own the schema. Phase 3 adds a reviewed SQL migration for the vector
extension, `content_chunks` and its HNSW index; Payload will not manage that table. The
agent only reads it.

## Deployment profiles

The same codebase ships two profiles:

| | `standard` | `aws-serverless` |
| --- | --- | --- |
| Client + CMS | Vercel | Amplify Hosting |
| Database | Neon | Amplify Postgres spike → Neon fallback |
| Media | Vercel Blob | S3 |
| Email | Resend | SES |
| Agent + jobs | Lambda, API Gateway, SQS, EventBridge | same |

The v1 catalog stores image URLs rather than binaries. The storefront requests them through
`/api/store/image`, an allowlisted proxy for `image.hm.com`, which avoids browser opaque
response blocking and adds CDN caching. Moving them to Blob/S3 remains the durable fix.

The AWS profile is not a fork. Storage, email and hosting are selected through environment
variables and adapters. Amplify Auth/Cognito is deliberately not introduced; customers
keep the Google → CMS session.

## Runtime choices

- **Vercel** hosts the Vite client and the Next/Payload CMS as separate projects in the
  standard profile.
- **Amplify Hosting** supports Next.js 16 SSR and hosts both apps in the AWS profile.
- **AWS Lambda + Web Adapter** hosts the streaming agent; API Gateway + SQS handle Meta
  webhooks so bursts are buffered and retried.
- **Neon** provides branchable Postgres and pgvector for preview environments and is the
  scale-to-zero fallback when Amplify's bundled database cannot run Payload.
- **Langfuse** records traces, token cost and latency; **Sentry** records exceptions in all
  three runtimes.

See `docs/adr/` for the decision records and `PLAN.md` for the phase breakdown.
