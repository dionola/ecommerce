# PH Commerce Platform

A Philippine e-commerce platform: React storefront, Payload CMS, PayMongo/COD/Stripe checkout, Lalamove delivery, hybrid Taglish search, and a LangGraph shopping assistant for web, Messenger and Instagram.

> **Status: v2 in progress.** The v1 dual-backend app is preserved at tag **`v1-dual-backend`**. The v2 build plan and acceptance criteria live in [`PLAN.md`](PLAN.md); the v1 audit is in [`docs/audit-v1.md`](docs/audit-v1.md).

## Why v2

v1 proved the storefront and admin flows, but ran two parallel backends (Express and ASP.NET Core), had no schema migrations or webhooks, decremented stock at order creation, and could not support guest checkout. v2 keeps the strongest asset — the React storefront — and rebuilds the platform around a single CMS-owned data model.

## Target structure

```text
client/   React 19 + Vite storefront
cms/      Payload 3 (Next.js) admin + REST API
agent/    Python 3.12 + FastAPI + LangGraph
infra/    AWS CDK (TypeScript)
evals/    Versioned datasets, runners, published results
docs/     Architecture, ADRs, setup, deploy, learning notes
```

## Local development

Not available yet — Phase 1 is waiting for plan approval. The v1 client can still be inspected from the tag:

```bash
git worktree add ../ecommerce-v1 v1-dual-backend
```

## Documentation

- [Plan](PLAN.md)
- [v1 audit](docs/audit-v1.md)
