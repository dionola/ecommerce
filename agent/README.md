# dionola agent

FastAPI + LangGraph shopping assistant. Local mode uses a deterministic mock provider, keyword
routing and template answers, so it runs without cloud credentials. The provider layer can
call Bedrock, Azure OpenAI/Foundry, Vertex AI or OpenAI; the model-chosen tool loop is the v2
target (Phase 5).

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
pytest -q                    # 109 tests, coverage gate >= 90% (currently ~98%)
ruff check app tests
mypy --config-file mypy.ini app
python ../scripts/check_function_length.py app
```

Provider tests use fake boto3 clients and `respx`; they never call a real model or cloud API.
Real-model smoke tests are manual and need a budget cap.

See `docs/learn/llm-providers.md` and `docs/adr/0014-provider-layer.md`.
