# LLM provider layer — Bedrock, Azure OpenAI, Vertex and OpenAI

**Status:** implemented in Phase 3 and used by the Phase 5 model-chosen-tool agent.

## What it is

A small async interface that hides the vendor-specific request shape:

```text
ChatRequest (system, messages, tools, limits)
        │
        ├── BedrockProvider         boto3 Converse / ConverseStream
        ├── OpenAICompatibleProvider
        │     ├── OpenAI            api.openai.com/v1
        │     ├── Azure OpenAI      <resource>.openai.azure.com/openai/v1
        │     └── Vertex AI         aiplatform.googleapis.com/.../endpoints/openapi
        └── MockProvider            deterministic, tests/CI only
        │
   RetryingProvider  (timeouts / 429 / 5xx, exponential backoff + jitter)
        │
   FallbackProvider  (primary → fallback; streams only before the first event)
```

Files: `agent/app/providers/` (`types.py`, `bedrock.py`, `openai_compatible.py`,
`factory.py`, `retry.py`, `fallback.py`, `metrics.py`, `mock.py`, `vertex.py`).

The interface returns text, tool calls and token usage. A stream emits `text_delta`,
`tool_call`, `usage` and `done` events. The tool-call arguments are parsed JSON objects, never
raw strings.

## Why it is used here

- The same agent must run on AWS, Azure, GCP and a startup stack. A vendor SDK per target would
  fork the business code.
- The eval must compare providers on the same cases, not on four different implementations.
- Provider failures must be visible. The old code caught every exception and returned a
  template; this layer records the failure and raises a user-safe error instead.
- Bedrock streaming is used by the live target; Azure/Vertex/OpenAI use the same transport so
  the test surface stays small.

## Current configuration

| Provider | Default model | Auth | Endpoint |
| --- | --- | --- | --- |
| Bedrock | `global.anthropic.claude-haiku-5-5` | AWS IAM / Lambda role | `bedrock-runtime` in `AWS_REGION` |
| Azure OpenAI | the deployment name (GPT-5-mini class) | API key (Key Vault in Azure) | `<resource>.openai.azure.com/openai/v1` |
| Vertex AI | `google/gemini-3.5-flash-lite` | Application Default Credentials | `aiplatform.googleapis.com/.../endpoints/openapi` |
| OpenAI | `gpt-5-mini` | API key | `api.openai.com/v1` |

`USE_MOCK_LLM=true` forces the mock provider and is the default locally. Set
`LLM_PROVIDER` and `LLM_FALLBACK_PROVIDER` for real runs. The provider is built once and
cached per process; `reset_provider()` exists for tests.

## Alternatives

- **One SDK per vendor.** Better typed APIs, four dependency trees and four retry models.
- **A hosted AI gateway (LiteLLM, OpenRouter, Portkey).** Useful at scale for routing,
  budgets and caching, but another service and another cost for the demo. It is a good
  scale-stage answer.
- **Anthropic SDK on Vertex for Claude.** The OpenAI-compatible Vertex endpoint already lets
  the same adapter use Gemini. A Claude-on-Vertex adapter can be added behind the interface.
- **Keep the silent template fallback.** Cheaper to write, but it hides outages and corrupts
  the eval numbers.

## AWS ↔ Azure ↔ GCP equivalents

| Concern | AWS | Azure | GCP |
| --- | --- | --- | --- |
| Chat/tool API | Bedrock Converse / ConverseStream | Azure OpenAI Chat Completions (`/openai/v1`) | Vertex AI `generateContent` / OpenAI-compatible endpoint |
| Auth | IAM role, SigV4 | API key / Entra ID | Application Default Credentials |
| Secrets | SSM Parameter Store / Secrets Manager | Key Vault + managed identity | Secret Manager |
| Safety layer | Bedrock Guardrails | Azure AI Content Safety | Vertex safety settings |
| Retry signals | `ThrottlingException`, 5xx, timeouts | 429 / 5xx / timeouts | 429 / 5xx / timeouts |
| Observability | CloudWatch + OTel | App Insights + OTel | Cloud Logging + OTel |
| Embeddings | Titan Text Embeddings v2 | Azure OpenAI embeddings | Vertex embeddings (Phase 4) |

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** model
  choice, request parameters, inference profiles, model availability by region.
- **Domain 2 — Implementation and Integration (26%):** async integration, streaming, tool
  schemas, error mapping.
- **Domain 3 — AI Safety, Security and Governance (20%):** API keys and IAM, no secrets in
  code, provider safety layers (Phase 6).
- **Domain 4 — Operational Efficiency and Optimization (12%):** retries, fallback, cheap
  defaults, token accounting, latency.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** fakes, fault injection,
  provider metrics, reproducible failure tests.

## Interview questions

**Q: Why a provider interface instead of calling Bedrock directly?**
Because the deployment target is a configuration detail, not a product requirement. One
interface lets the same agent run on Bedrock, Azure OpenAI, Vertex or OpenAI, and lets the eval
compare them on identical cases. The trade-off is a small abstraction and two transports to
test.

**Q: Why use Bedrock Converse rather than InvokeModel?**
Converse gives one message/tool/streaming shape across models, so the agent does not encode
Claude-specific JSON. It also exposes tool use and streaming consistently. The cost is a
slightly higher-level API; model-specific parameters can still go through
`additionalModelRequestFields`.

**Q: How do retries and fallback avoid duplicate side effects?**
Retries apply to reads and to the model call itself, not to a completed tool side effect. A
stream can only fall back before the first event; after that, replaying would duplicate text.
Tool writes such as add-to-cart will need idempotency keys in Phase 5, independent of the
provider retry.

**Q: How can Azure, Vertex and OpenAI share one adapter?**
Their current endpoints expose the same Chat Completions request and SSE chunk shape. The
differences are configuration: base URL, deployment/model name, auth header and whether the
model accepts temperature or `max_completion_tokens`. Bedrock is different enough to need its
own adapter.

**Q: How do you test provider failures without spending money?**
Fake transports (a fake boto3 client, `respx` for HTTP), an injected sleep/jitter function, and
a deterministic mock provider. The tests assert attempts, delays, metrics, fallback order, and
that a stream is not retried after partial output. Real-model smoke tests are manual and
budget-capped.
