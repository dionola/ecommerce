# ADR 0007 — The model chooses tools; the router becomes a test double

**Status:** accepted; implemented in Phase 5 (see ADR 0015); supersedes ADR 0005
**Date:** 6 December 2026

## Context

The current agent (`agent/app/graph.py`, `agent/app/router.py`) classifies a message with
substring matching and then runs one of three tools. The model never chooses a tool, answers
are templates, and memory is process-local. The target version is a real agent: the model must
decide when to search, check stock, add to cart, quote delivery, answer a policy question,
look up an order or hand off.

## Decision

- Keep LangGraph, but replace the fixed `router → one tool → answer` path with an
  `agent (LLM with tools) ⇄ tool node` loop.
- The model chooses from **10 tools**, each with a Pydantic input schema (`extra="forbid"`)
  and a server-injected identity/session. The model never supplies a customer id, channel id,
  order token or service credential.
- All tools call the CMS internal API with a service token. The agent never writes business
  tables directly.
- The keyword router stays only as an offline test double and for fast unit tests. It is not
  on the production path.
- A Postgres checkpointer stores memory per `channel:user` thread.
- An output verifier checks that every price and stock figure in the answer appears in a tool
  result, and that policy answers carry a citation.
- The model streams tokens; citations are sent before the text.

## Alternatives considered

- **Keep the keyword router.** Cheap, but it cannot handle paraphrase, multi-turn requests or
  tool composition, and it produces the false positives in the audit (`cod` inside "code").
- **One-shot prompt with all tools and no graph.** Harder to test guardrails, retries and
  handoff separately.
- **Hosted agent platform.** Less control over provider portability and cost.

## Consequences

- Tool-choice accuracy must be measured from actual tool calls, not `/route`.
- The mock provider remains for CI; real-model runs are manual and budget-capped.
- Every tool needs a schema, a CMS contract, an eval case and a learn note; this is more work
  than adding a branch to the router.
- ADR 0005 is superseded for the target. The current code still matches 0005 until the agent
  phase lands.
