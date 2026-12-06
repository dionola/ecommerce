# Phase 4 — Agent, RAG, chat

> **Status (6 Dec 2026):** this note documents the deterministic prototype, not the target
> Phase 4. It does not meet the acceptance criteria in `PLAN.md`: keyword routing instead of
> model-chosen tools, 3 of 10 tools, template answers, in-memory memory, simulated streaming,
> 8/20 eval cases, no Turnstile, no Langfuse/Sentry. See `docs/GAP_AUDIT.md`.

## What was built

- FastAPI service in `agent/` with `/health`, `/chat` (SSE), `/chat/sync`, and `/route`.
- A LangGraph graph with explicit guardrail, router, tools, answer and handoff nodes.
- Tools for product search, FAQ/policy RAG, order status, checkout link, and handoff.
- RAG over `search.content_chunks` with citations and a confidence threshold.
- A storefront chat widget with streaming text, citation links and handoff state.
- Deterministic local answers; optional Claude on Bedrock when configured.
- Agent evals: RAG citation/groundedness and tool-choice accuracy.

## Key code paths

### Graph

`agent/app/graph.py`:

```
START → guardrail ──blocked──→ END
            │
          router ──handoff──→ handoff → END
            │
          tools → answer → END
```

The router is rule-based for predictable, testable intent selection. Tools are async HTTP
calls to the CMS; the answer node only formats facts returned by tools. This is deliberate:
the model must not invent prices or stock.

### RAG

`/api/store/rag` embeds the query with the same adapter as indexing and retrieves the
closest FAQ/policy/page chunks. The agent returns the top chunk, a citation, and a
confidence score. Below the threshold it offers a human handoff instead of guessing.

### Safety

`agent/app/guardrail.py` blocks prompt injection, card numbers, CVV, OTPs and passwords.
The output guard repeats the card-number check. The agent never asks for payment details;
checkout links go to the secure storefront.

### Streaming

`POST /chat` returns `text/event-stream`. The current implementation streams a completed
template answer word-by-word; the transport and widget are ready for token streaming when
Bedrock is enabled. The response ends with citations, confidence and handoff metadata.

### Evals

- `evals/rag/dataset.json`: 8 policy questions, including Taglish.
- `evals/tools/dataset.json`: 20 messages with expected intents.
- `pnpm eval:agent` stores results in `evals/results/latest-agent.json`.

Latest local run: citation accuracy 1.00, groundedness 1.00, tool-choice 1.00.

## Decisions/trade-offs

| Decision | Alternative | Why |
| --- | --- | --- |
| Rule router first | LLM router | Deterministic, cheap, testable; can be replaced per intent |
| Template answers locally | Require Bedrock | Demo works offline; Bedrock is opt-in |
| Citations from chunks | Free-form LLM answer | Grounded policy answers are auditable |
| Handoff on low confidence | Always answer | Better than inventing a policy |
| In-memory history | Postgres checkpointer | Enough for local; Postgres/LangGraph checkpointer is the deployed step |

## Interview questions

**Q: Why LangGraph instead of one prompt?**
Routing, tool calls, guardrails and handoff are separate steps with different failure modes.
A graph makes them explicit and testable; a single prompt hides them.

**Q: How do you stop the agent from inventing prices?**
Product prices come from the search tool. The answer formatter only reads tool output. The
future LLM answer path receives tool results as context and is constrained by a system
prompt, with the eval set checking for unsupported claims.

**Q: What happens when RAG is not confident?**
The answer node sees the top score below threshold and returns a handoff offer. The UI marks
it as a human handoff.

**Q: Why SSE instead of WebSockets?**
The chat is one-way streaming from server to browser. SSE is simpler, works through
Function URLs/proxies, and reconnects easily.
