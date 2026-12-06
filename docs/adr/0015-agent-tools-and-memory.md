# ADR 0015 — Model-chosen tools, Postgres memory and a verifier

**Status:** accepted; implemented in Phase 5
**Date:** 6 December 2026

## Context

The prototype used a keyword router, three tools and templates. The target is a real agent:
the model must decide when to search, check stock, add to cart, quote delivery, answer a
policy question, look up an order or hand off. Memory must survive restarts, prices and stock
must come from tool results, and the web client must receive real tokens and citations.

## Decision

- **Graph:** `guardrail → agent ⇄ tools → verifier`. The agent calls the provider with the 10
  tool schemas; the model emits tool calls; the tools node executes them and returns tool
  messages; the loop repeats until a final answer or a budget is hit.
- **Tool contract:** every tool input is a Pydantic model with `extra="forbid"`. The model
  never supplies `customer_id`, `channel`, `user_id` or a service token; those come from
  `ToolContext` injected server-side.
- **CMS boundary:** tools call `/api/store/agent/*` with `AGENT_SERVICE_TOKEN` and identity
  headers. The CMS owns carts, stock reservations, orders and conversations; the agent never
  writes business tables directly.
- **Memory:** LangGraph `AsyncPostgresSaver` with `thread_id = channel:user`. Checkpoint tables
  are created at startup. An empty/unreachable database falls back to `MemorySaver` and logs
  the fallback; `/health` reports `checkpoint`.
- **Budgets:** `MAX_TURNS` and `MAX_TOKENS_PER_THREAD`; exceeding either returns a clear budget
  message and asks for a human. (The daily spend budget and kill switch are Phase 6.)
- **Streaming:** the agent node streams provider events through LangGraph's custom stream.
  Citations are emitted before the answer text. The API maps them to SSE `citations`,
  `delta`, `replace` and `done` events.
- **Verifier:** every price in the final answer must appear in a tool result; stock claims must
  be consistent with `inStock`/`available`. A violation replaces the answer with a safe
  handoff message.
- **Identity:** the CMS signs a short-lived customer token with `AGENT_IDENTITY_SECRET`; the
  agent verifies it and injects `customer_id`. The model cannot choose whose orders to read.
- **Test double:** `USE_MOCK_LLM=true` uses a deterministic provider that does not choose
  tools; it is for graph/CI tests, not an agent eval. `/route` keeps the keyword router only as
  an offline test double.

## Alternatives

- **One-shot prompt with tools.** Simpler, but guardrail, tool loop, budget and verifier become
  one opaque step and are harder to test.
- **Hosted agent platform.** More managed, less control over provider portability and cost.
- **In-memory memory.** Fails the restart requirement and loses multi-turn context.
- **Let the model supply identity.** Unacceptable: it could read another customer's orders.
- **No verifier, rely on the prompt.** The eval can catch some errors, but a numeric price
  mismatch is a factual failure that must be blocked deterministically.

## Consequences

- The agent now needs a Postgres connection for production memory; local tests use
  `MemorySaver`.
- The CMS has a new internal API surface protected by a shared service token; it must not be
  exposed without that token.
- The mock provider cannot score RAG; the real agent eval is Phase 7.
- Tool calls are sequential; parallel tool execution and retries are future work.
- The checkout link is a redirect that sets the cart cookie for guests; signed-in cross-device
  checkout remains a follow-up.
