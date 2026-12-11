# Strands agent (AWS profile)

The AWS-native chatbot runtime: [Strands Agents SDK](https://strandsagents.com/)
on Lambda, Bedrock Converse as the model. It shares tool contracts, the
verifier, guardrails, and identity-token verification with the LangGraph
agent in `../agent/` (which serves the Startup Stack on Fly) — see
`app/handler.py` for the request/response contract.

- `app/tools.py` — the 10 store tools (Payload internal APIs), sync httpx
- `app/agent.py` — Strands runner (lazy SDK import) + deterministic mock
- `app/handler.py` — Lambda entry: identity → guardrail → agent → verifier
- `app/meta_consumer.py` — SQS event-source handler for Meta webhooks
  (mirrors `cms/src/channels/metaQueue.ts:processMetaEvent` over the
  Payload REST API; dispatched from `handler.py` when `Records` present)
- Deployed only when the portal manifest has `chatbot.enabled=true`
  (CDK context `chatEnabled=true`, resources in `infra/lib/agent-stack.ts`)

Local test (no AWS, no SDK needed):

```bash
python3.12 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest -q
STRANDS_USE_MOCK=true .venv/bin/python -c \
  "from app.config import load_settings; from app.handler import run_turn; print(run_turn({'message':'hello'}, {}, load_settings())[1])"
```
