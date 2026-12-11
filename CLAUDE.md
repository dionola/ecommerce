# CLAUDE.md — working agreement for `dionola/ecommerce`

This file is the project's operating guide for AI-assisted changes. Read it before touching
code. `docs/GAP_AUDIT.md` is the authoritative current-state list; `PLAN.md` is the product
plan.

## What this is

A Philippine home-goods commerce platform used as a learning project and a live multi-cloud
demo: React storefront, Payload CMS on Postgres/pgvector, a Python FastAPI + LangGraph agent
(Strands variant on AWS), and three supported self-hosting tracks (Startup Stack, AWS,
self-hosted — see ADR 0024/0025; Azure/GCP parked).

**Current status (12 Dec 2026, `v2` @ `0d99364`):** the commerce core runs locally and the
self-hosted stack is boot-tested (build, migrations, seed, COD checkout, chatbot profile,
quick tunnel, reboot persistence — see `docs/self-host/self-hosted.md`). Nothing is deployed.
The LangGraph agent has the 10-tool model-chosen loop with Postgres checkpointer and real
token streaming; the default provider is still the deterministic mock, and no real-model run
has been made. See `docs/GAP_AUDIT.md`.

## Non-negotiables

1. **Do not change the catalog, products, product images, the image proxy
   (`/api/store/image`), brand, UI copy or page titles.** They are exhibit content.
2. **No secrets in git.** Only `.env.example` changes. Never print or commit a token.
3. **Do not push, deploy, create cloud resources, change DNS, tear down, rewrite history, or
   spend money without explicit approval.** Ask before every billable action.
4. **Mock/deterministic model paths stay for tests and CI only.** A real-model run must be
   labelled with model, date, prompt version and dataset version.
5. **One portable core.** Cloud differences go behind adapters (storage, queue, LLM,
   embeddings, safety, secrets), not forks.
6. **Do not silently swallow errors.** A model/provider failure must be logged, counted and
   shown to the user as a clear fallback, not a template that looks like an answer.
7. **Vendor SDKs stay behind `agent/app/providers`.** Business code calls the `ChatProvider`
   interface, never `boto3`/HTTP directly. Tests use `MockProvider` or fakes; real-model runs
   need approval.

## Branch and phase workflow

- Integration branch: `v2`, created from `ac2f2c4`. Never merge a phase into `main`.
- Phase branches: `v2-phase-<name>` (git cannot hold both `v2` and `v2/<name>`).
- One phase per branch, Conventional Commits, merge `--no-ff` into `v2`.
- At the end of a phase: all checks green, then **stop** and report:
  what changed, what to read first, what to try by hand.
- No phase starts until the previous one is accepted.
- The integration branch is local unless the user explicitly asks to push.

## Commands

```bash
# Node 22, pnpm 10
nvm use
pnpm install
pnpm dev:cms        # CMS/admin, http://localhost:3000
pnpm dev:client     # storefront, http://localhost:5173
pnpm dev:agent      # agent, http://localhost:8002

pnpm lint
pnpm typecheck
pnpm test
pnpm --filter client test:coverage
pnpm --filter cms test:coverage
pnpm test:e2e
pnpm test:a11y
pnpm test:lighthouse
pnpm check:functions
pnpm eval:search
pnpm eval:agent
pnpm audit:agent
pnpm audit --prod
pnpm build:client
pnpm build:cms

# Agent
cd agent
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
ruff check app tests
mypy --config-file mypy.ini app
pytest -q
```

Local database: PostgreSQL 17/18 with `vector` and `pg_trgm`. CI uses
`pgvector/pgvector:pg17`.

## Quality gates

Target (enforced from the phase that adds each gate):

- coverage ≥90% on the changed surface, with explicit exclusions;
- cyclomatic complexity ≤5;
- functions ≤100 lines;
- frozen lockfile in CI;
- gitleaks, pip-audit, Semgrep, ZAP baseline, axe/Lighthouse;
- no new dependency without a reason and a lockfile update;
- every new endpoint/tool has success, validation and failure tests.

Current reality (Phase 2): CI runs a frozen-lockfile install, gitleaks, pip-audit, Semgrep,
ZAP on the static storefront, axe/Lighthouse, agent coverage ≥90%, complexity ≤5 and
≤100 lines per function. Client/CMS coverage still covers narrow globs, the ZAP scan does not
touch the CMS API, and there is no real-model eval workflow yet.

## Code map

| Area | Where | Notes |
| --- | --- | --- |
| Storefront | `client/src` | React 19 + Vite; services in `client/src/services` |
| CMS/API | `cms/src` | Payload 3 + Next.js; custom endpoints in `cms/src/endpoints` |
| Commerce | `cms/src/commerce` | money, checkout, payments, delivery, reservations |
| Search | `cms/src/search` | FTS + trigram + hash vector, RRF, indexing |
| Agent | `agent/app` | FastAPI, LangGraph agent ⇄ tools, guardrails, verifier, Postgres checkpointer |
| Providers | `agent/app/providers` | One async interface: Bedrock Converse + OpenAI-compatible Azure/Vertex/OpenAI, retries, fallback, metrics |
| Infra | `infra` | CDK agent stack only; no storefront/CMS/DNS IaC yet |
| Evals | `evals` | datasets + runners + committed results |
| E2E | `e2e` | Playwright flows |
| Docs | `docs` | setup, architecture, deploy, ADRs, learn notes, gap audit |

## Adding things

Use the project skills in `.claude/skills/`:

- `add-tool` — a new agent tool with a Pydantic schema, injected identity, tests and eval case.
- `add-eval-case` — a search/RAG/tool case with correct labelling and versioning.
- `add-endpoint` — a CMS store endpoint with access control, validation and tests.
- `add-deploy-target` — a new deploy target with IaC, runbook, smoke test and teardown.

Every new technology also gets `docs/learn/<tech>.md` with: what it is, why it is used here,
alternatives, the AWS ↔ Azure ↔ GCP mapping, the AIP-C01 domain it touches, and 5 interview
questions with model answers.

## Testing rules

- Match the existing style: Vitest for client/CMS, pytest for the agent, Playwright for flows.
- Tests must not depend on live model calls or real cloud credentials.
- For the agent, test the graph with a fake provider; test the provider adapters with
  recorded/mocked responses.
- When fixing a bug, add the regression test first or in the same commit.
- E2E tests may mutate stock; run `pnpm --dir cms stock:reset` after an interrupted run.

## Honesty and measurement rules

- Every number in a README, CV, blog draft or interview answer needs: metric, value, model
  (or "deterministic"), date, dataset version and target.
- "Hybrid search" is not a claim until the eval shows the vector step earns its place.
- "Streaming" means model tokens, not splitting a finished string.
- "Agent" means the model chose the tools, not a keyword router.
- "Cost per prompt" means measured or estimated with stated token counts and list prices;
  label estimates as estimates.
- Do not copy a stale number from the design document. Re-check vendor pricing before quoting.

## Deployment rules

- Supported tracks are Startup Stack, AWS, and self-hosted (ADR 0024/0025) — all owner-account
  IaC via the portal manifest. Azure/GCP scaffolds are parked; do not extend them without a new ADR.
- Every target needs: README runbook, one-command deploy/destroy, smoke test, Playwright run,
  real-model eval subset, results JSON, and a teardown check.
- Set a budget alert before the first deploy (suggested AWS $10, Azure $5, GCP $5; daily AI
  budget $1 — all need approval).
- Record measured deploy time, cold start, p50/p95, eval scores, model ids and cost in
  `docs/deploy/results/<target>-<date>.json`.
- Never leave a billable resource behind after a test target.

## Definition of done for a phase

- [ ] Scope matches the approved phase; no drive-by UI/catalog changes.
- [ ] Tests added/updated; all existing checks green.
- [ ] No secrets, no debug logs, no silent failures.
- [ ] Docs updated: README status if needed, ADR for a decision, learn note for a technology.
- [ ] `docs/GAP_AUDIT.md` updated if a gap is closed or a new one is found.
- [ ] Hand-off written: what changed, what to read first, what to try by hand.
