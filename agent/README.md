# Tindahan agent

FastAPI + LangGraph shopping assistant. Local mode uses deterministic routing and template
answers, so it runs without Bedrock credentials. Set `BEDROCK_MODEL_ID` and
`USE_MOCK_LLM=false` to use Claude on Bedrock.

```bash
cd agent
pyenv local 3.12.13
python -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```

Endpoints: `GET /health`, `POST /chat/sync`, `POST /chat` (SSE), `POST /route`.
