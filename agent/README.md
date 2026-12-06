# dionola agent

FastAPI + LangGraph shopping assistant. The model chooses from 10 Pydantic tools; the graph
runs `guardrail → agent ⇄ tools → verifier`. A Postgres LangGraph checkpointer stores memory
per `channel:user` with turn and token budgets. The provider layer can call Bedrock, Azure
OpenAI/Foundry, Vertex AI or OpenAI. Local mode uses a deterministic mock provider, so it runs
without cloud credentials.

```bash
cd agent
pyenv local 3.12.13
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env
uvicorn app.main:app --reload --port 8002
```

Endpoints: `GET /health`, `POST /chat/sync`, `POST /chat` (SSE), `POST /route`.
Identity is a signed agent token from the CMS; the model never chooses `customer_id`.

## Tools

`search_products`, `get_product`, `check_stock`, `add_to_cart`, `get_cart`,
`create_checkout_link`, `get_delivery_quote`, `get_order_status`, `answer_faq`,
`handoff_to_human`. All inputs are Pydantic models with `extra=forbid`. The tools call the CMS
internal `/api/store/agent/*` API with `AGENT_SERVICE_TOKEN` and server-injected
`x-agent-channel`, `x-agent-user-id` and `x-agent-customer-id` headers.

## Safety and abuse

`SAFETY_PROVIDER=bedrock|azure|vertex|none` selects one provider safety layer behind
`SafetyProvider`; a safety outage fails closed. Existing card/OTP and prompt-injection checks
and the price/stock verifier still run.

`agent.rate_limits` and `agent.ai_usage_daily` live in Postgres (memory fallback locally).
`RATE_LIMIT_IP_PER_MINUTE`, `RATE_LIMIT_SESSION_PER_MINUTE`, `DAILY_AI_BUDGET_USD`,
`TURNSTILE_SECRET`, `ADMIN_TOKEN` configure the controls. `/admin/status` and
`/admin/kill-switch` require `Authorization: Bearer <ADMIN_TOKEN>`. `EVAL_DEBUG_TOKEN` enables
`debug` tool results for paid evals; empty disables them. Turnstile is only enforced
on the first web request of a session.

## Observability

`LANGFUSE_PUBLIC_KEY`/`LANGFUSE_SECRET_KEY` enable native OpenTelemetry export to
`<LANGFUSE_HOST>/api/public/otel/v1/traces`; empty keys are a no-op. `SENTRY_DSN` enables the
agent Sentry project. `APP_ENV`/`APP_VERSION` label both. `OTEL_TRACES_SAMPLE_RATE` and
`SENTRY_TRACES_SAMPLE_RATE` control sampling. The agent accepts `traceparent` or `x-trace-id`
and always returns `x-trace-id`; spans carry model, tokens, cost, tool names and session but
never message bodies or customer PII. See `docs/learn/observability.md`.

## Memory and budgets

Set `CHECKPOINT_DATABASE_URL` to the CMS Postgres database to use `AsyncPostgresSaver`; the
agent creates its checkpoint tables on startup. If it is empty or unavailable, it falls back to
in-memory memory and logs the fallback. `MAX_TURNS` and `MAX_TOKENS_PER_THREAD` bound a
conversation.

## Provider configuration

`USE_MOCK_LLM=true` is the default and forces the deterministic mock provider. For a real
provider, set `USE_MOCK_LLM=false`, `LLM_PROVIDER` and the provider credentials. The optional
`LLM_FALLBACK_PROVIDER` is tried only after the primary fails; a stream only falls back before
its first token.

- **Bedrock (AWS):** `BEDROCK_MODEL_ID`, `AWS_REGION`, IAM permission for `converse` and
  `converse-stream`.
- **Azure OpenAI/Foundry:** `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`,
  `AZURE_OPENAI_DEPLOYMENT`. The current `/openai/v1/` endpoint is used; the deployment name
  is the model.
- **Vertex AI:** `VERTEX_PROJECT`, `VERTEX_LOCATION`, `VERTEX_MODEL`; uses Application Default
  Credentials, or `VERTEX_ACCESS_TOKEN` for a local smoke test.
- **OpenAI:** `OPENAI_API_KEY`, `OPENAI_MODEL`.

Timeouts and retries: `LLM_TIMEOUT_SECONDS`, `LLM_MAX_ATTEMPTS`, `LLM_RETRY_BASE_SECONDS`.
Retries apply to timeouts, 429 and 5xx only. Failures are counted in the process and exposed
in `/health` under `provider.errors`.

## Tests

```bash
pytest -q                    # 148 tests, coverage gate >= 90% (currently ~92.6%)
ruff check app tests
mypy --config-file mypy.ini app
python ../scripts/check_function_length.py app
```

Provider tests use fake boto3 clients and `respx`; they never call a real model or cloud API.
Real-model evals are manual and budget-capped:

```bash
cd ..
pnpm eval:validate                       # 35 RAG + 35 tool dataset gate
pnpm eval:agent                          # mock; real metrics are skipped
EVAL_BUDGET_USD=3 pnpm eval:agent:real   # needs provider credentials
pnpm eval:judge                          # LLM judge on the latest real result
```

The harness is `evals/lib/agent.mjs`; see `evals/README.md` and
`docs/adr/0017-agent-evals.md`.

## Container builds

`Dockerfile` installs `requirements.lock` (generated from `pyproject.toml`) instead of an
unpinned package list. Regenerate it after a dependency change:

```bash
uv pip compile pyproject.toml --python-version 3.12 --output-file requirements.lock
```

See `docs/learn/llm-providers.md` and `docs/adr/0014-provider-layer.md`.
