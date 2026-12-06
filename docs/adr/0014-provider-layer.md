# ADR 0014 — One provider interface, two transports

**Status:** accepted
**Date:** 6 December 2026

## Context

The agent must run on four targets with different model providers: Bedrock on AWS, Azure
OpenAI/Foundry on Azure, Vertex AI on GCP, and OpenAI for the cross-provider comparison. The
current code calls Bedrock synchronously only to paraphrase an FAQ hit and silently falls back
to a template on any error (`agent/app/llm.py` at `ac2f2c4`). That is not portable and hides
failures.

The current vendor interfaces support streaming and tool use:

- Bedrock **Converse / ConverseStream** with `toolConfig` and content-block events;
- Azure OpenAI's **`/openai/v1/`** Chat Completions endpoint (model = deployment name);
- Vertex AI's **OpenAI-compatible endpoint** under
  `/v1/projects/{project}/locations/{location}/endpoints/openapi`;
- OpenAI Chat Completions with streaming tool-call deltas.

## Decision

- Define one async `ChatProvider` protocol with `complete()` and `stream()`, shared message,
  tool, usage and stream-event types (`agent/app/providers/types.py`).
- Implement **two transports**:
  1. `BedrockProvider` using boto3 `converse` / `converse_stream`, run in a worker thread for
     the synchronous boto3 calls.
  2. `OpenAICompatibleProvider` used by OpenAI, Azure OpenAI and Vertex. Azure and Vertex
     share the current OpenAI-compatible request shape; Vertex authenticates with Application
     Default Credentials.
- Wrap each provider in `RetryingProvider`: retry only timeouts, 429 and 5xx, with exponential
  backoff and jitter. Do not retry validation/auth errors.
- Wrap the primary and optional fallback in `FallbackProvider`. A non-streaming request can
  fall back at any point; a stream can only fall back **before the first event**, otherwise a
  partial answer would be replayed.
- Record every failure in `ProviderMetrics` and log provider/kind/status without secrets. If
  every provider fails, raise `ProviderUnavailable` with a clear user-facing message; never
  silently substitute a template in a real-model path.
- Keep `MockProvider` deterministic and available only for tests/CI. `USE_MOCK_LLM=true`
  forces it.
- Defaults: Bedrock `global.anthropic.claude-haiku-5-5` (Singapore uses a global inference
  profile), Azure a GPT-5-mini deployment, Vertex `google/gemini-3.5-flash-lite`, OpenAI
  `gpt-5-mini`. The eval decides whether the cheap defaults are good enough.

## Alternatives considered

- **One SDK per vendor.** More type help, four dependency trees, and a larger surface to test.
  The HTTP/Converse shapes are stable enough for two transports.
- **A hosted AI gateway.** Good at scale (routing, budgets, caching), but another service and
  another cost for a demo. Revisit at the "growing shop" stage.
- **Anthropic SDK on Vertex for Claude.** Viable, but the OpenAI-compatible Vertex endpoint
  already lets the same adapter use Gemini and keeps one request shape. A Claude-on-Vertex
  variant can be added behind the same interface if the eval needs it.
- **Keep silent template fallback.** Cheaper, but hides provider outages and makes eval
  numbers dishonest.

## Consequences

- Provider failures are visible and counted; the FAQ path now returns a clear "assistant is
  temporarily unavailable" message when the provider is configured and fails.
- The full model-chosen-tool loop still lands in Phase 5. This ADR builds the transport it
  will use.
- Bedrock streaming runs boto3 in a thread and forwards events through an asyncio queue; this
  keeps the event loop free but is more complex than a native async client.
- Vertex uses ADC in production and supports an explicit `VERTEX_ACCESS_TOKEN` for local
  smoke tests. No service-account JSON is committed.
- Real-model smoke tests cost money and need approval; CI uses fakes/mocks.
