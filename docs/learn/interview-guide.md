# Interview guide

A walkthrough of the project as it actually is: working local commerce and agent code, four
cloud targets scaffolded but not deployed, and honest gaps. Use the code paths and measured
numbers below; do not claim a real-model or cloud result that has not run.

## 60-second summary

I rebuilt a Philippine home-goods store as a Payload CMS + React storefront with a LangGraph
shopping assistant. The agent has 10 Pydantic tools, a Postgres checkpointer, real token
streaming, citations and a price/stock verifier. Around it I added a provider abstraction
(Bedrock, Azure OpenAI, Vertex, OpenAI), retrieval with embedding adapters and an eval suite,
provider safety and abuse controls, OpenTelemetry/Sentry, a queue-based Meta channel, and
scaffolds for AWS, a Vercel/Neon startup target, Azure and GCP. Everything is covered by local
tests and CI gates; no real-model or cloud deploy has been made yet, and the README says so.

## Architecture

```text
React storefront ── REST ──► Payload CMS (Next.js) ──► PostgreSQL + pgvector
       │                              │
       │ SSE                          └── internal agent API
       ▼
FastAPI + LangGraph agent ──► provider layer (Bedrock/Azure/Vertex/OpenAI)
       │                              │
       ├── 10 tools ──► CMS
       ├── Postgres checkpointer / abuse store
       └── OTel → Langfuse, Sentry
```

Key choices:

- CMS owns every write; the agent never writes orders directly.
- The model chooses tools; Pydantic schemas with `extra=forbid` and server-injected identity.
- The verifier rejects prices/stock claims not present in tool results.
- The mock provider is deterministic for CI; real providers are behind one interface.
- Search uses FTS + trigram + pgvector with RRF; the local embedding is a hash baseline.
- Four deploy targets share the same code; only AWS is intended to stay live.

## Questions and answers

**1. Why Payload instead of a custom backend?**
It gives a typed admin, access control, hooks, migrations and REST/GraphQL without building an
admin. The trade-off is less control over unusual queries; the search and agent endpoints are
custom handlers where needed.

**2. Why keep the catalog untouched?**
It is a hard constraint from the brief. The project proves the platform around the recovered
v1 catalog, not a redesign of the store.

**3. How does the agent choose a tool?**
The provider receives the tool specs and conversation; it returns tool calls. The graph runs
the tools, feeds results back, and repeats up to a round budget. There is no keyword router in
the real path.

**4. How do you stop the model inventing a price or stock?**
Every price/stock claim is checked against the tool results in the verifier. A mismatch
replaces the answer with a safe handoff. The same verifier blocks card/OTP/password patterns.

**5. How is conversation memory stored?**
A Postgres checkpointer keyed by `channel:user`. It survives restarts and is shared across
requests; the in-memory saver is only the local fallback. Turn and token budgets bound it.

**6. Why a provider abstraction?**
The same agent must run on Bedrock, Azure OpenAI, Vertex and OpenAI without rewriting the
graph. The factory adds timeouts, retries, fallback and failure metrics; the mock provider
keeps CI deterministic.

**7. Why is Bedrock Haiku 5.5 the provisional default?**
It is the cheapest credible model for a Taglish support assistant at the checked price
($0.10/$0.50 per 1M input/output). The eval workflow is how that choice should be confirmed,
not a claim from the model card.

**8. How does retrieval work?**
The CMS indexes content chunks with an embedding model. Search combines full-text, trigram and
vector results with reciprocal-rank fusion. The adapter supports local hash, Titan v2 and
Cohere multilingual; the local hash is the committed baseline.

**9. Why does FTS beat the local vector on MRR?**
The local vector is a hashed bag of words, not a semantic model. The 79-case eval shows hybrid
recall@5 0.8987 and FTS 0.8987, but FTS MRR 0.9000 vs hybrid 0.8892. The honest conclusion is
that the hash vector has not earned its place.

**10. What does the agent eval actually measure?**
35 RAG + 35 tool cases: citations/handoff, actual tool calls, argument objects, multi-turn
behaviour, p95 latency and ₱/conversation. The committed result is a mock harness check; real
metrics are skipped, not zero. A manual workflow runs the real model with a USD cap.

**11. How do you keep eval costs bounded?**
The runner stops at `EVAL_BUDGET_USD`, records spend and marks remaining cases skipped. The
manual GitHub workflow requires a typed confirmation and a budget ≤ US$10.

**12. What does the LLM judge add?**
It grades groundedness and correctness against the captured citations/tool results, not the
whole catalog. Handoff cases are scored deterministically by the harness because the expected
behaviour is known.

**13. How do you prevent prompt injection and abuse?**
Layered: provider guardrails (Bedrock/Azure/Model Armor), own injection phrases, card/OTP
blocking, the verifier, Postgres IP/session rate limits, a daily budget, a kill switch and
Turnstile on the first web request. Safety errors fail closed.

**14. Why Postgres rate limits instead of Redis?**
At demo scale an atomic upsert is enough and avoids another paid service. Redis becomes worth
it when the limits are high-volume and TTL-heavy.

**15. Why fail closed on a safety-provider outage?**
Passing unscreened content is worse than a short outage. The failure is logged and the user
gets a safe handoff; the admin status and kill switch make the state visible.

**16. How does observability correlate a request?**
The browser/CMS sends a W3C `traceparent`; the agent accepts it (or `x-trace-id`), returns
`x-trace-id`, and attaches it to the OTel span and Sentry scope. Spans go to Langfuse through
the native OTLP exporter.

**17. Why native OpenTelemetry instead of the Langfuse SDK?**
Langfuse ingestion is OTLP-based; native OTel removes the stale v2 SDK, keeps the exporter
swappable and lets other instrumented libraries join the trace. The cost is maintaining the
attribute mapping.

**18. Why is the Meta webhook queued?**
Meta retries and expects a fast 200. The webhook verifies the signature, records the event and
publishes to SQS/Azure Storage Queue/Pub/Sub; a worker calls the agent and sends the reply.
Without a queue URL it processes inline for local development.

**19. How does human takeover work?**
Conversation status is the switch. A Page-inbox echo that is not a known bot message is stored
as a human message and moves the conversation to `handoff`; inbound messages are recorded but
do not call the agent. Bot echoes are ignored by their message id.

**20. Why move the Meta token to a header?**
Query strings leak into proxies, logs and screenshots. Graph v27 accepts the Page token as
`Authorization: Bearer`; the old `?access_token=` path is gone.

**21. What was wrong with the Lalamove integration?**
It placed an order without a quotation, omitted `Market` and `Request-ID`, and signed with one
CRLF instead of the required empty line. The v3 flow is quotation → order and the signature
input is `<timestamp>\r\n<method>\r\n<path>\r\n\r\n<body>`.

**22. Why PayMongo v2?**
PayMongo recommends v2 for new integrations and new features are there. The webhook envelope
differs, so the parser accepts both v1 and v2 shapes during migration.

**23. How do the four targets differ?**
AWS is the live target (Aurora, Amplify, Lambda, Bedrock). Startup is the cheap disposable
cycle (Cloudflare Pages, Vercel, Neon). Azure is Container Apps + Flexible Server + Blob +
Content Safety. GCP is Cloud Run + Cloud SQL socket + GCS/PubSub + Vertex/Model Armor.

**24. Why does the agent run on Vercel for startup but Lambda for AWS?**
Vercel's Python/ASGI runtime with streaming and a 300 s Hobby limit is enough for a cheap demo.
AWS keeps the Lambda because it already fits the VPC/queue/CloudWatch story and is the live
target.

**25. How do you keep secrets out of the repo?**
`.env` files are ignored; the cloud targets use SSM/Secrets Manager, Key Vault and Secret
Manager. The eval debug path has a separate token and is off by default. Gitleaks runs in CI.

**26. How do you know the Docker images are reproducible?**
The agent image installs `agent/requirements.lock`, generated from `pyproject.toml`; the CMS
image builds Next standalone with a frozen pnpm lock. The agent no longer pip-installs an
unpinned list.

**27. What is the biggest remaining technical risk?**
The gap between scaffold and live proof: Amplify SSR/Aurora connectivity, Key Vault ACL vs
Container Apps egress, Cloud SQL cold starts, Model Armor regional availability and the Pub/Sub
worker runtime. None has been exercised against a real account.

**28. What would you do with another week?**
Deploy the startup target first (cheapest), run a real-model eval subset, fix the first
integration failures, then deploy AWS, run the sandbox checklist and cut over only with
approval. Also add a load test and a real embedding comparison.

**29. What would you not claim in an interview?**
No real-model score, no cloud deployment, no sandbox verification, no production p95, and no
"semantic search works" claim while the hash vector is the default.

**30. What are you proudest of?**
The honesty and the layering: the mock is labelled, the eval harness measures actual tool calls
and cost, the verifier is deterministic, and the same code has four deploy paths without
forking the business logic.

## Numbers to quote

| Metric | Value |
| --- | --- |
| Agent tests / coverage | **148 / 92.58%** |
| CMS tests | **67** |
| Client tests | **32** |
| Search eval | 79 cases; hybrid recall@5 **0.8987**, MRR **0.8892**; FTS recall **0.8987**, MRR **0.9000** |
| Agent eval datasets | **35 RAG + 35 tool** |
| Committed agent eval | **mock**, real metrics skipped |
| Cost estimate | AWS ~$4–8/month live; startup ~$0 + tokens; Azure/GCP ~$1.50–2.50 per short test |
| Real four-agent eval | roughly **US$2–4** |

## Files to open in a live interview

- `agent/app/graph.py` — guardrail → agent ⇄ tools → verifier.
- `agent/app/tools.py` — 10 strict tools and the CMS calls.
- `cms/src/search/search.ts` — FTS/trigram/vector RRF.
- `agent/app/providers/` — one interface, four providers, retries/fallback.
- `agent/app/safety/` — three provider guardrails + no-op.
- `agent/app/observability.py` — OTel/Langfuse/Sentry/trace id.
- `cms/src/channels/metaQueue.ts` — queue, human takeover, Graph v27.
- `deploy/comparison.md` — the four-target table and honest gaps.
