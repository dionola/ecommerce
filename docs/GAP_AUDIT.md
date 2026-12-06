# Gap audit — `main` @ `ac2f2c4`

**Audited:** 6 December 2026
**Base commit:** `ac2f2c46d34932023837505a84990ca58b2af82f` (`main`, unchanged after `git fetch`)
**Method:** read-only inspection of the checkout, the live site's response headers, the committed
eval results, and current vendor pricing pages. No application command was run against the
catalog, payments, Meta, or any cloud account.

**Line references:** §1 cites the tree at `ac2f2c4`. Phase 1 corrected the README and several
docs after this audit, so current line numbers differ; the evidence is historical and the file
paths remain valid.

**Verdict:** all 19 audit findings are present in substance. None is false. Three need nuance,
and this pass found 11 further gaps that matter for the target version. The repository is a
credible local v1.5 commerce app; it is **not** a completed Phase 4 agent, and it is not
deployed as v2.

**Branch-name note:** the brief asks for an integration branch `v2` and phase branches
`v2/<phase>`. Git cannot hold both `refs/heads/v2` and `refs/heads/v2/*` (a ref cannot be both
a file and a directory). This audit uses integration branch **`v2`** and phase branches
**`v2-phase-<name>`**. Say if you prefer `integration/v2` + `v2/*` instead; nothing is pushed.

---

## 1. Finding-by-finding verification

| # | Finding | Verdict | Evidence |
|---|---|---|---|
| 1 | README overstates Phase 4–6 completion; eval numbers are deterministic | **Confirmed** | `README.md:16` ("Phases 1–6 are implemented"), `README.md:505-506`, `README.md:519-521` (all 1.00); contradicted by `README.md:615-621`. `PLAN.md:264-300` lists the unmet acceptance criteria. |
| 2 | Do not change catalog, products, images, image proxy, brand, UI copy or titles | **Confirmed constraint** | Product content lives in `cms/src/collections/Products.ts`; the proxy is `cms/src/endpoints/commerceEndpoints.ts:190-235` and `cms/src/payload.config.ts:148`. No change will be made. |
| 3 | `ecommerce.dionola.com` serves the old v1 static store, not v2 | **Confirmed** | Live response: `server: AmazonS3`, `x-cache: Hit from cloudfront`, `<title>dionola store</title>`, `last-modified: 18 May 2026`. No v2 markers. |
| 4 | Routing is keyword substring matching; the model never chooses tools | **Confirmed** | `agent/app/router.py:46-54` uses `word in text`; `HANDOFF_WORDS` includes `agent` (`:6`), `FAQ_WORDS` includes `cod` (`:33`), `ORDER_WORDS` includes `order` (`:15`). So "code" → FAQ and "border" → order status. `agent/app/graph.py:33-34,163-164` routes on that label. |
| 5 | Only 3 tools exist; `create_checkout_link` is defined but unused | **Confirmed** | `agent/app/tools.py:12` (`search_products`), `:33` (`answer_faq`), `:49` (`get_order_status`), `:69` (`create_checkout_link`, referenced nowhere else). The other six Phase 4 tools are absent. |
| 6 | Bedrock is used only to paraphrase the top FAQ hit; product/order answers are templates | **Confirmed** | `agent/app/graph.py:95-113` calls `bedrock_reply` only in `format_faq`; `:70-92` and `:127-142` are template strings. |
| 7 | Synchronous `invoke_model` inside async code; `except Exception: return None`; mock default | **Confirmed** | `agent/app/llm.py:8-31` (sync `boto3` call at `:13`, silent failure at `:30-31`); called from async `answer_node` at `agent/app/graph.py:116`; `USE_MOCK_LLM` defaults `True` at `agent/app/config.py:11`. |
| 8 | Memory is an in-process deque, never passed to the model, lost on restart | **Confirmed** | `agent/app/memory.py:1-12`; `agent/app/graph.py:189` reads `history` but only returns it in the response object (`:206`); it is never added to a model prompt. |
| 9 | Streaming is simulated by splitting the finished answer into words | **Confirmed** | `agent/app/main.py:81-95` awaits `run_agent`, then `for word in result["answer"].split(" ")` with `asyncio.sleep(0.01)`. |
| 10 | Guardrails are keyword lists; no output check that prices/stock match tool results | **Confirmed** | `agent/app/guardrail.py:1-30`; `check_output` tests only a card-number regex (`:27-30`). No price/stock verifier exists. |
| 11 | Rate limit is in-memory and only on `/chat`; `/chat/sync` has none | **Confirmed** | `agent/app/main.py:26` (`defaultdict`), `:35-43`, `:66-70`; `/chat/sync` at `:61-63` has no check. |
| 12 | Langfuse is declared but never called | **Closed in Phase 8** | `agent/app/config.py:12-14`, `agent/pyproject.toml:15`, `agent/.env.example:8`; no `langfuse` import anywhere in `agent/app`. |
| 13 | `embedding.ts` is a hashed bag of words, so the vector half is not semantic; the search eval cannot separate hybrid from FTS | **Confirmed, extended** | `cms/src/search/embedding.ts:29-40` (`local-hash-v1:1024`), `:4-5`. Latest result: both modes 1.00 (`evals/results/latest-search.json`). The README claims a Titan adapter "when credentials are present" (`README.md:182-183`), but no Titan adapter exists. |
| 14 | RAG has 8 cases, tools 20; groundedness is a weak proxy; tool accuracy measures `/route`, not tool calls | **Confirmed** | `evals/rag/dataset.json` (8), `evals/tools/dataset.json` (20); `evals/agent/run.mjs:28-32` (grounded = non-empty answer + citation + confidence ≥ 0.15), `:39` (posts to `/route`). |
| 15 | Agent stack lacks Bedrock IAM, sets reserved `AWS_REGION`, lacks LWA streaming mode, has `authType NONE`, no budget alarm/custom domain | **Closed in Phase 10 scaffold; deploy pending** | `infra/lib/agent-stack.ts:39-56` (no Bedrock policy), `:48` (`AWS_REGION`), `:44-51` (no `AWS_LWA_INVOKE_MODE`), `:57-65` (`authType: NONE`, streaming invoke mode), `:67-84` (only 3 CloudWatch alarms). The adapter requires `AWS_LWA_INVOKE_MODE=response_stream` to match the Function URL; otherwise it stays in buffered mode. |
| 16 | Queue exists but the webhook calls the agent synchronously; page token is in the URL; channels/payments/delivery never exercised against real sandboxes | **Closed in Phase 9; sandbox runs pending** | `cms/src/channels/metaWebhook.ts:186` awaits `agentReply` inside the request; `:52` puts `access_token` in the query; the queue is only created at `infra/lib/agent-stack.ts:31-37` and never used by the CMS. Graph version is `v21.0` (`metaWebhook.ts:52`); current is `v27.0` and v21 expires 21 Jan 2027. Signature checks and idempotency do exist for Stripe/PayMongo/Lalamove (`cms/src/commerce/paymentWebhook.ts:30-71,103-128`, `deliveryWebhook.ts:30-47`). |
| 17 | Agent Dockerfile pip-installs unpinned packages and ignores `pyproject`/lock | **Confirmed** | `agent/Dockerfile:6-7`; there is no `uv.lock`/`requirements.lock` in `agent/`. |
| 18 | CI uses `--no-frozen-lockfile`; no gitleaks/pip-audit/SAST; agent has 4 tests and no coverage gate; complexity 8; no function-length check; no a11y/Lighthouse or real-model workflow | **Confirmed, extended** | `.github/workflows/ci.yml:54,102`; only `pnpm audit --prod` at `:103`; `agent/tests/test_agent.py` has 4 tests; `agent/pyproject.toml:34-35` (`max-complexity = 8`), no line-length/function-length lint. Client/CMS coverage thresholds exist but cover narrow globs (`client/vitest.config.ts:11-20`, `cms/vitest.config.mts:9-22`), so "90%" is not project-wide. |
| 19 | No `CLAUDE.md` or project Claude Code skills | **Confirmed** | Absent from the repository root and `.claude/`. `.github/workflows/` contains only `ci.yml`. |

---

## 2. Corrections and nuance

1. **Finding 1 is about presentation, not a false feature list.** Phases 1–3 and most of 5–6 are
   genuinely implemented locally. The overstatement is concentrated in Phase 4 (agent, evals,
   observability) and the Phase 6 quality gates. The README's own "Known limitations" section
   already admits most of it; the status banner and the 1.00 eval table are the problem.
2. **Finding 13 is worse than stated for RAG.** `ragSearch` (`cms/src/search/search.ts:159-188`)
   uses **vector KNN only**; it does not use FTS, trigram, or RRF. So policy retrieval depends
   entirely on the hash embedding today. The RAG eval passes because its groundedness test is
   weak, not because retrieval is good.
3. **Finding 18's "no coverage gate" needs precision.** There *are* 90% thresholds, but only for
   `client/src/lib/**`, `client/src/types/**`, `cms/src/lib/**` and three commerce modules. The
   agent has none. The target "coverage ≥ 90%" should be enforced across the actual changed
   surface, with explicit exclusions, not by moving the globs.
4. **Finding 16's public Function URL is not automatically a defect.** A public chat endpoint
   needs to be reachable. The defect is the combination: `authType NONE`, no WAF, and an
   in-memory rate limit that resets on every cold start.
5. **Finding 6 slightly understates Bedrock's role.** It is also configured to be optional and
   is never reached in CI or local default mode, so no eval has ever exercised a real model.

---

## 3. Additional findings (not in the original audit)

| # | Gap | Evidence | Why it matters |
|---|---|---|---|
| A1 | There is **no deployment IaC for the storefront, CMS, Aurora, media, or DNS**. `infra/` only contains the agent Lambda, one S3 bucket, two SQS queues and three alarms. There are no `deploy/{aws,startup,azure,gcp}` folders and no Terraform. | **Closed in Phase 10 scaffold; deploy pending** | `infra/bin/app.ts:1-18`, `infra/lib/agent-stack.ts:1-89`; repository tree | The AWS target is mostly greenfield. This is the largest unbudgeted work item in the brief. |
| A2 | The agent has no Postgres checkpointer dependency or implementation. `langgraph` alone does not provide it; `langgraph-checkpoint-postgres` is absent. | `agent/pyproject.toml:6-16`, `agent/app/memory.py` | Phase 4 "memory survives restart" cannot pass without a new dependency and schema. |
| A3 | No OpenTelemetry dependencies, and the declared Langfuse SDK is the old v2 line (`langfuse>=2.57.0`). Current Langfuse ingestion is OpenTelemetry-based (v4). | `agent/pyproject.toml:15` | Closed in Phase 8: native OTel exporter → Langfuse, Sentry in all three runtimes, trace-id propagation. |
| A4 | The agent calls **public storefront endpoints** with no service credential. There is no internal service token, and `order_token` is supplied in the chat request body. | `agent/app/tools.py:12-74`, `agent/app/main.py:29-32`, `cms/src/endpoints/cartEndpoints.ts` | The brief requires identity injected server-side and a CMS internal service token. The current order lookup is bearer-token based, not signed-in-user based. |
| A5 | `create_checkout_link` is not prefilled: it returns `${CLIENT_URL}/checkout` with no cart token or line items. | `agent/app/tools.py:69-74` | Phase 4 acceptance ("opens a prefilled cart") cannot pass as written. |
| A6 | Search's final `signal` filter requires a literal query token in the title/description, which can discard a correct semantic-only match. Hybrid fusion also drops results that appear in fewer than two lists. | `cms/src/search/search.ts:295-334`, `:251-265` | This directly limits the benefit of real embeddings and must be revisited with the retrieval eval. |
| A7 | The indexer deletes all chunks for a source and then inserts them one by one, without a transaction. A failed embedding leaves the source unindexed. There is no automatic reindex on embedding-model change. | `cms/src/search/indexer.ts:132-163` | Real embeddings introduce a model-version migration; the current code has no safe path. |
| A8 | The README and `evals/README.md` disagree with the committed data: 50 vs 70 search cases; 0.99/0.91 vs 1.00/1.00; "PostgreSQL 18" in the README vs `pgvector/pgvector:pg17` in CI. | `evals/README.md:7,16-17`, `README.md:505-506`, `ci.yml:30`, `README.md` tech stack | These are exactly the honesty issues the rewrite must fix. |
| A9 | `BEDROCK_MODEL_ID` is never set by the CDK stack, so even after removing the reserved `AWS_REGION` and setting `USE_MOCK_LLM=false`, the agent would still fall back to templates. | `infra/lib/agent-stack.ts:44-51`, `agent/app/config.py:9`, `agent/app/llm.py:9` | A deploy would look "configured" but behave as a mock. |
| A10 | The CDK context defaults are stale: `clientUrl` defaults to `https://shop.dionola.com` and `cmsUrl` to `https://cms.dionola.com`, while the live domain is `ecommerce.dionola.com`. | `infra/bin/app.ts:6-8` | CORS and tool URLs would point at the wrong hosts. |
| A11 | No `pytest-cov`, no agent coverage config, and no load-test harness, so the agent's quality and latency targets have never been measured. | `agent/pyproject.toml`, `.github/workflows/ci.yml`, repository tree | The "p95 < 300 ms" and "first token < 2 s" targets need instrumentation before they can be claimed. |

---

## 4. Design vs prompt conflicts and stale estimates

The prompt wins where the two disagree.

1. **Branch naming is impossible as written** (see the note at the top). Proposed resolution:
   `v2` integration branch, `v2-phase-<name>` phase branches.
2. **Design Q3 (Aurora vs Neon) is already decided by the prompt:** AWS uses Aurora Serverless
   v2 with scale-to-zero. The design's open question is therefore closed for the build; Neon is
   only the startup target's database.
3. **Design Q4 (Amplify SSR spike vs Lambda container) is still genuinely open.** The prompt
   says Payload on Amplify Hosting SSR, and the design proposes a spike with a Lambda container
   fallback. I recommend doing the spike first and keeping the Lambda fallback as an ADR-backed
   contingency.
4. **Design Q9 (test-mode notice) conflicts with the prompt's "don't change UI copy".** The
   prompt wins: no visitor-facing notice; document test mode in the README and demo guide.
5. **Design Q2 (review summaries on the storefront)** conflicts with the prompt's no-UI-change
   rule and is a 🟡 item. Default: admin-only, and only if you approve the 🟡 work at all.
6. **Design 🟡 items are out of scope until you approve them:** the four admin-side AI patterns,
   the cheapest-first ladders/`docs/patterns/`, and the "build it yourself" notes. They are not
   in the prompt and will not be implemented silently.
7. **Design Q7 (startup agent)** is still open: Vercel Python function vs reusing the AWS Lambda
   agent. The prompt says pick one and record an ADR. I recommend Vercel Python for the learning
   value, with the Lambda path documented as the lower-effort alternative.
8. **Design Q5 (daily budget)** is open; the prompt requires a budget but does not name an
   amount. I recommend US$1/day and will ask before enabling it.
9. **Design Q10 (accounts)** is a real dependency for Turnstile, Meta, PayMongo, Lalamove,
   Langfuse, Sentry, Neon, Vercel, Azure and GCP. I will ask per phase, not assume access.
10. **Design Q15 (k6 load test)** is optional; it would turn Part E's estimates into measured
    numbers but costs a few dollars per target and needs separate approval.

### Pricing corrections (list prices checked 6 Dec 2026)

The design's prices are estimates and several have moved. The headline impact is that the
**default model is now much cheaper than the design assumed**, while **Aurora in Singapore is
more expensive**.

| Item | Design | Current list price | Source |
|---|---|---|---|
| Claude Haiku-class | $1 / $5 per 1M | **Claude Haiku 5.5: $0.10 / $0.50** (global CRIS; Singapore uses a global inference profile). Claude Haiku 4.5 remains $1 / $5. | AWS Bedrock pricing; AWS model card |
| Claude Sonnet-class judge | $3 / $15 per 1M | **Claude Sonnet 5.5: $2 / $10** global ($2.20 / $11 regional) | AWS Bedrock pricing |
| Titan Text Embeddings v2 | $0.02 / 1M | **$0.02 / 1M** (confirmed) | AWS Bedrock pricing |
| Bedrock Guardrails | ~$0.0008 per turn | **$0.15 per 1,000 text units per filter** (content filter, denied topics, PII are separate). A 13-unit turn with two filters is ~$0.004, not ~$0.0008. | AWS Bedrock pricing |
| Cohere Rerank 3.5 | ~$1–2 / 1,000 queries | **$2.00 / 1,000 queries** | AWS Bedrock pricing |
| Aurora Serverless v2, Singapore | ~$0.14 / ACU-hour | **$0.20 / ACU-hour** (Standard), $0.26 I/O-Optimized; 0 ACU starting capacity is supported | AWS Price List |
| Amplify Hosting SSR | $0.30 / 1M + $0.20 / GB-hour | **Confirmed** for Amplify Hosting. Note the newer Amplify Gen 3 plans also exist (Basic $0, Pro $20/mo); we will use Hosting pricing for the comparison. | AWS Amplify Hosting pricing |
| Azure OpenAI mini-class | ~$0.40 / $1.60 per 1M | **GPT-5 mini: $0.25 / $2.00** | Azure OpenAI pricing / retail API |
| Azure Content Safety | Free tier covers demo | **5,000 text records/month free; then $0.375 / 1,000 records** (1 record = 1,000 chars) | Azure pricing / retail API |
| Azure Postgres B1ms, Southeast Asia | ~$17 + 32 GB ~$4 = ~$21 | **$0.026/hour ≈ $19/month** + **$0.138/GB-month** × 32 GB ≈ $4.42 → **~$23.4/month** | Azure Retail Prices API |
| Azure Container Registry Basic | ~$5/month | Avoidable with **GHCR free** | Azure pricing |
| GCP Gemini Flash | ~$0.30 / $2.50 | Those are **Gemini 3.5 Flash-Lite** rates; **Gemini 3.8 Flash** is $0.75 / $3.75 through 31 Dec 2026 | Google Gemini API pricing |
| GCP Cloud SQL smallest, Singapore | ~$10 + $2 = ~$12 | **db-f1-micro $0.0147/hour ≈ $10.7** + ~10 GB SSD ≈ $1.7 → **~$12.4/month** | Google Cloud SQL pricing |
| Neon free | 0.5 GB, ~100 hours | **1 GB/project, 100 CU-hours/project/month**, scale to zero after 5 minutes | Neon pricing |
| Vercel Hobby | Free | Free, but **personal/non-commercial use only**; Pro is $20/month | Vercel pricing |
| Langfuse free | Free tier | **Hobby: 50k units/month, 30 days, 2 users** | Langfuse pricing |
| Sentry free | Free tier | **Developer: 1 user, 5,000 errors, 5M spans/month** | Sentry pricing |

**What this changes:** at the design's assumed 11k input / 450 output tokens per turn,
Bedrock Haiku 5.5 costs about **$0.0013** in tokens. Add Guardrails (~$0.004 for two filters)
and the AWS turn is about **$0.005–0.0065 ≈ ₱0.30–0.38**, not ₱0.82. Without provider guardrails
(on the startup target) it is about **₱0.08**. Aurora's higher ACU rate does offset some of that
at higher traffic, but the design's "AI cost at 10,000 turns/day ≈ ₱250k/month" becomes roughly
**₱90k–114k/month** before caching and routing (≈₱57k with one Guardrails filter, ≈₱24k with
no provider guardrails). The architecture does not change; the numbers do.

---

## 5. Implications for the build

The target version needs, in rough dependency order:

1. **Truth and scaffolding** — README status, eval labels, ADRs, `CLAUDE.md`, project skills.
2. **Quality gates** — frozen lockfile, gitleaks, pip-audit, Semgrep, ZAP, axe/Lighthouse,
   real coverage and complexity gates.
3. **Provider layer** — async streaming + tool use across Bedrock, Azure OpenAI/Foundry,
   Vertex and OpenAI, with timeouts, retries, fallback and visible failures.
4. **Retrieval** — real embeddings, model-versioned chunks, reindex, reranker flag, and search
   cases that FTS alone fails.
5. **Agent** — model-chosen tools, 10 Pydantic tools, Postgres checkpointer, real SSE,
   citations, price/stock verifier, turn/token budgets.
6. **Safety and abuse** — provider safety interface, card/OTP, Postgres rate limits on every
   path, daily budget, kill switch, Turnstile.
7. **Evals** — ≥30 RAG + ≥30 tool cases, judge, actual tool-call accuracy, latency and ₱ cost,
   cross-provider table, mock CI gates plus a manual real-model workflow.
8. **Observability** — OpenTelemetry to Langfuse, Sentry, trace ids, minimal alarms.
9. **Channels and commerce** — queue-based Meta webhook, token in header, current Graph
   version, sandbox verification for Meta/PayMongo/Lalamove.
10. **Four targets** — AWS first (then cutover with approval), then startup, Azure, GCP, each
    deployed → tested → recorded → destroyed except AWS.
11. **Final artefacts** — comparison doc, learn docs, interview guide, demo script, CV entry.

The phase plan and cost estimates are in §6.

---

## 6. Proposed phases and cost envelope

All cloud spend is an **estimate**, in US dollars at ₱58 = $1, and every deploy/destroy step
still needs your explicit approval. Prices are list prices checked 6 Dec 2026 and will be
re-checked immediately before the first deploy.

| Phase | Branch | Scope | Cloud cost |
|---|---|---|---|
| 0 | `v2-phase-00-gap-audit` | This audit + plan | $0 |
| 1 | `v2-phase-01-truth-scaffolding` | Honest README, eval labels, ADRs, `CLAUDE.md`, project skills | $0 |
| 2 | `v2-phase-02-ci-gates` | Frozen lockfile, gitleaks, pip-audit, Semgrep, ZAP, axe/Lighthouse, coverage/complexity/function-length gates | $0 (public-repo Actions) |
| 3 | `v2-phase-03-provider-layer` | Async provider interface + Bedrock Converse, Azure OpenAI/Foundry, Vertex, OpenAI; retries/fallback; counted errors; mock provider | $0–0.50 for real smoke calls |
| 4 | `v2-phase-04-retrieval` | Titan v2 vs multilingual embeddings, model-versioned chunks, reindex, reranker flag, hard search cases | ~$0.05 reindex + <$0.50 eval |
| 5 | `v2-phase-05-agent` | LangGraph tool-calling agent, 10 tools, Pydantic schemas, Postgres checkpointer, real SSE, citations, verifier, budgets | ~$0.50–2 real-model eval |
| 6 | `v2-phase-06-safety-abuse` | Provider safety interface, card/OTP, price/stock verifier, Postgres rate limits, daily budget, kill switch, Turnstile | $0 (Turnstile free) |
| 7 | `v2-phase-07-evals` | ≥30 RAG + ≥30 tool cases, judge, tool-call accuracy, p95/₱, versioned results, cross-provider table, manual real-model workflow | ~$2–4 per full cross-provider run |
| 8 | `v2-phase-08-observability` | OTel → Langfuse, Sentry, trace ids, platform alarms | $0 (free tiers) |
| 9 | `v2-phase-09-channels-commerce` | Queue-based Meta webhook, token in header, Graph version, human takeover, PayMongo/Lalamove sandbox verification | $0 (sandbox/test) |
| 10 | `v2-phase-10-aws-deploy` | Fix agent stack; add Amplify, Aurora, media, secrets, budget, custom domain; deploy → smoke/e2e/eval → record → cutover with approval | **~$4–8/month at demo traffic** + <$1 eval; no deploy without approval |
| 11 | `v2-phase-11-startup` | Vercel + Neon + Cloudflare deploy → test → record → destroy | ~$0–1 per test run |
| 12 | `v2-phase-12-azure` | Terraform/Container Apps/Postgres/Blob/Queue/Content Safety → test → record → destroy | ~$1.50–2.50 per test run |
| 13 | `v2-phase-13-gcp` | Terraform/Cloud Run/Cloud SQL/GCS/PubSub/Vertex → test → record → destroy | ~$1.50–2 per test run |
| 14 | `v2-phase-14-final-docs` | `deploy/comparison.md`, learn docs, interview guide, demo script, screenshots, CV entry | $0 |
| 15 | `v2-phase-15-optional-patterns` **only if approved** | 🟡 admin AI helpers, NL filters, similar items, cheapest-first ladders/`docs/patterns/` | ~$1–2 one-time |

### Per-target summary

| Target | Test-run cost (≈4 h) | Monthly at 0–5 prompts/day | Per chat turn (default model) | Main cost driver |
|---|---:|---:|---:|---|
| AWS (live) | n/a | **$4–8** | ~₱0.30–0.38 (Haiku 5.5 + Guardrails) | Aurora ACU-hours when awake; Route 53; small always-on bits |
| Startup (Vercel/Neon/Cloudflare) | ~$0–1 | **$0** | ~₱0.08 (Haiku 5.5, own checks) | Neon CU-hours only when busy; Vercel Hobby must stay non-commercial |
| Azure | **$1.50–2.50** | **$23–25** | ~₱0.21 (GPT-5 mini; Content Safety free under 5k records) | B1ms compute + 32 GB minimum storage |
| GCP | **$1.50–2** | **$12–13** | ~₱0.26 (Gemini 3.5 Flash-Lite) | Cloud SQL f1-micro always-on |

**One-time build/prove budget:** reindex ~$0.01, embedding comparison <$0.05, one full eval
<$1, one cross-provider run $2–4, repeated real-model debugging $10–25. Total roughly
**$15–40**, lower than the design's $40–80 because Haiku 5.5 and Sonnet 5.5 are cheaper today.

**Suggested alerts before the first deploy:** AWS Budgets $10/month, Azure $5/month,
GCP $5/month, daily AI budget $1/day. These need your approval.

---

## 7. Decisions needed (phase-gated)

These do not block Phase 1, but they block the phase named.

| Before | Decision | Recommendation |
|---|---|---|
| Phase 1 | Branch naming: `v2` + `v2-phase-*`, or `integration/v2` + `v2/*`? | Keep `v2` + `v2-phase-*` |
| Phase 5 | Startup agent: Vercel Python function or reuse the AWS Lambda agent? | Vercel Python; ADR records the trade-off |
| Phase 6 | Daily AI budget amount | $1/day |
| Phase 6 | Cloudflare account for Turnstile (you sign up; I never handle passwords) | Create before Phase 6 |
| Phase 7 | Reranker default | Off unless the eval earns it |
| Phase 9 | Meta dev app, PayMongo test, Lalamove sandbox accounts | Create before Phase 9 |
| Phase 10 | Payload on Amplify SSR spike, with Lambda fallback? | Yes, spike first |
| Phase 10 | AWS cutover of `ecommerce.dionola.com` from v1 | Only after the deployed v2 passes, with explicit approval |
| Phase 10 | Azure/GCP test domains | Platform default URLs |
| Phase 15 | 🟡 admin AI patterns, NL filters, similar items, ladders | Defer until core phases are green |

---

## 8. Constraints carried into every phase

- Do not change the catalog, products, product images, `/api/store/image`, brand, UI copy or
  titles.
- Do not push, deploy, create cloud resources, change DNS, tear down, rewrite history, or spend
  money without explicit approval.
- No secrets in git; only `.env.example` updates.
- Mock/deterministic model paths stay for tests and CI only.
- Every new technology gets `docs/learn/<tech>.md` with the AWS ↔ Azure ↔ GCP mapping and five
  interview questions.
- Decisions go into ADRs.
- Every phase ends with all checks green, then a stop and a written hand-off.

---

## 9. Progress log

- **Phase 15 (6 Dec 2026):** added the optional pattern slice without touching catalog content
  or customer UI: a read-only assistant status card in the Payload dashboard, deterministic
  natural-language filter parsing with `GET /api/store/search/nl`, a similar-products endpoint
  `GET /api/store/products/:slug/similar`, and an honest cheapest-first ladder design/pattern
  doc. Added `docs/patterns/` and unit tests for the parser/seed builder. No cloud/model call
  was made; the customer storefront does not call the new APIs yet.
- **Phase 14 (6 Dec 2026):** added the final artefacts: `deploy/comparison.md` with the
  four-target table, measured-vs-estimated evidence and cost model; `docs/learn/interview-guide.md`
  with 30 questions; `docs/demo-script.md`; and `docs/cv-entry.md`. Updated the README status to
  `v2` and labelled the scaffolds/deploy gaps explicitly. No cloud resource or real-model call
  was made.
- **Phase 13 (6 Dec 2026):** scaffolded GCP with Terraform: Firebase Hosting config, Cloud Run
  v2 CMS/agent, Cloud SQL PostgreSQL 16 over the Cloud Run Unix socket, GCS, Pub/Sub, Secret
  Manager, Vertex AI and a Model Armor template. Added the Payload GCS adapter and Pub/Sub
  support to the Meta queue, plus normal-container Dockerfiles. `terraform validate` passes
  against Google provider 8.x. Nothing was planned/applied or spent: no GCP credentials exist,
  and the Pub/Sub worker runtime is still a deployment choice.
- **Phase 12 (6 Dec 2026):** scaffolded Azure with Terraform: Static Web App, Container Apps
  for CMS/agent, PostgreSQL Flexible Server B1ms with `vector,pg_trgm`, Blob + Storage Queue,
  Key Vault with managed-identity secret refs, Content Safety F0 and optional Azure OpenAI.
  Added the Payload Azure Blob adapter and Azure Storage Queue support to the Meta queue, plus
  normal-container Dockerfiles for the CMS and agent. `terraform validate` passes against
  azurerm 4.81. Nothing was planned/applied or spent: no Azure credentials exist here, and
  Azure OpenAI stays disabled until model/quota access is confirmed.
- **Phase 11 (6 Dec 2026):** scaffolded the startup target: Cloudflare Pages config
  (`deploy/startup/wrangler.toml`, `_redirects`, `_headers`), Vercel configs for the CMS and
  the Python/ASGI agent, a Neon pgvector bootstrap, a deploy/test/record/destroy runbook, and
  ADR 0020 plus a learn note. The agent uses Vercel's ASGI runtime with a 300 s streaming
  limit and the CMS uses Neon with Vercel Blob or R2. Nothing was deployed or spent: this
  checkout has no Vercel, Neon or Cloudflare credentials. The target does not use SQS; it runs
  Meta inline or with a small external worker.
- **Phase 10 (6 Dec 2026):** scaffolded the AWS target. Fixed the CDK agent stack (ESM
  `__dirname`, reserved `AWS_REGION`, Bedrock IAM, model id, Lambda Web Adapter streaming mode,
  explicit log group, reserved concurrency, budget), moved the Docker image to a generated
  `requirements.lock`, and added Aurora Serverless v2 and Amplify Hosting stacks plus optional
  custom domains. `cdk synth` passes with a placeholder account. **Nothing was deployed:** this
  checkout has no AWS CLI or credentials, the database CIDR is a TEST-NET placeholder and DNS
  needs approval. The Amplify SSR/Aurora connectivity spikes, deploy, smoke tests and real-model
  eval remain pending.
- **Phase 9 (6 Dec 2026):** made the Meta webhook queue-first (verify → `webhook-events` →
  SQS), added the long-running `channels:worker` consumer, and kept inline processing when no
  queue is configured. Send API is now Graph `v27.0` with `Authorization: Bearer`, and
  Page-inbox echoes drive human takeover. PayMongo checkout moved to `/v2/checkout_sessions`
  and the webhook parser accepts both v1 and v2 envelopes. Lalamove now uses the v3
  quotation → order flow with `Market`, `Request-ID` and the required double-CRLF signature,
  with a flat-rate fallback when credentials/coordinates are missing. Real Meta/PayMongo/
  Lalamove sandbox calls are still pending accounts; the adapters are covered by deterministic
  fetch/signature tests.
- **Phase 8 (6 Dec 2026):** wired OpenTelemetry traces to Langfuse with the native OTLP
  exporter (removed the stale `langfuse>=2.57` SDK), added Sentry to the agent, CMS and
  storefront, and propagated `traceparent`/`x-trace-id` through the browser, CMS and agent.
  Added a pure-ASGI trace-id middleware (SSE-safe), span attributes for model/tokens/cost/tool
  calls, PII redaction, `APP_ENV`/`APP_VERSION`, a Lambda p95 duration alarm and docs/ADR 0011
  implementation notes. Empty keys are a no-op; no Langfuse/Sentry project or cloud call was
  made in this checkout.
- **Phase 7 (6 Dec 2026):** replaced the keyword-router eval with a shared agent harness and
  **35 RAG + 35 tool cases** (English, Taglish, multi-turn, unsupported-policy handoff,
  out-of-scope, injection and every tool). The harness captures actual tool calls, argument
  validity, citations, handoff/block, tokens, p50/p95 latency and ₱ cost, validates the
  datasets in CI, and enforces a USD budget. Added an LLM judge (`judge-v1`), a
  cross-provider runner, and a manual `workflow_dispatch` real-eval workflow with a typed
  confirmation and a US$10 cap. No real-model run has been made yet because this checkout has
  no provider credentials; the committed result is a labelled mock harness check.
- **Phase 0 (6 Dec 2026):** audit and phase plan merged into `v2`.
- **Phase 1 (6 Dec 2026):** README and docs corrected, deterministic evals labelled, ADRs
  0007–0013 added, `CLAUDE.md` and four project skills added.
- **Phase 2 (6 Dec 2026):** CI now uses a frozen lockfile and runs gitleaks, pip-audit,
  Semgrep, a static-storefront ZAP baseline, axe and Lighthouse gates, agent coverage ≥90%
  (currently 100%), complexity ≤5 and ≤100 lines per function. Finding 18 is closed except
  for the noted scope limits: client/CMS coverage is still narrow, ZAP does not scan the CMS
  API, and there is no real-model eval workflow yet. Gitleaks scans the current tree; the old
  v1 history still contains findings in deleted `server/` files.
- **Phase 3 (6 Dec 2026):** added the async provider layer (`agent/app/providers`) for Bedrock
  Converse, Azure OpenAI/Foundry, Vertex AI (Gemini via the OpenAI-compatible endpoint) and
  OpenAI, with timeouts, retries with jitter, fallback, failure counters and a mock provider.
  The FAQ paraphrase path now returns a clear unavailable message instead of a silent
  template. Finding 7 is closed; the full model-chosen-tool loop is still Phase 5.
- **Phase 4 (6 Dec 2026):** added real embedding adapters (Titan v2, Cohere multilingual v3,
  local hash), model-version filtering, transactional reindexing, an optional Cohere Rerank
  3.5 and 9 hard search cases. The 79-case local eval is 0.8987 recall@5 for both hybrid and
  FTS (FTS MRR 0.9000 vs hybrid 0.8892), so the hash vector still has not earned its place.
  Titan/Cohere comparison is pending credentials. Rerank 3.5 is not available in
  `ap-southeast-1`, so it stays off by default.
- **Phase 6 (6 Dec 2026):** added one safety interface for Bedrock Guardrails, Azure Content
  Safety and Vertex Model Armor, failing closed; Postgres rate limits per IP/session on both
  chat paths; a daily token budget; a Postgres kill switch; Turnstile on the first web
  request; and `/admin/status` / `/admin/kill-switch`. Real provider safety calls and a
  Cloudflare Turnstile account are still pending; the admin API has no dashboard widget yet.
- **Phase 5 (6 Dec 2026):** replaced the keyword router with a model-chosen-tool LangGraph
  (`guardrail → agent ⇄ tools → verifier`), 10 Pydantic tools, a Postgres checkpointer keyed
  by `channel:user`, turn/token budgets, real provider streaming with citations first, a
  price/stock verifier, and a CMS-signed customer identity. Added the CMS internal
  `/api/store/agent/*` API. The mock provider does not choose tools, so the RAG agent eval is
  skipped until the real-model eval in Phase 7. Findings 4, 5, 8 and 9 are closed; the
  output verifier closes half of finding 10, while provider safety and abuse controls remain
  Phase 6.
