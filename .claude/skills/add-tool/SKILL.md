---
name: add-tool
description: Add or change an agent tool with a Pydantic schema, server-injected identity, CMS service-token calls, tests and an eval case. Use when the agent needs a new capability in agent/app/tools.py.
---

# Add an agent tool

Use this when the model needs a new capability (for example `check_stock`, `add_to_cart`,
`get_delivery_quote`). The target is a model-chosen-tool agent; the keyword router is only a
test double.

## Read first

- `docs/adr/0007-model-driven-agent.md`
- `agent/app/tools.py` — current HTTP tools
- `agent/app/graph.py` — current state/flow
- `cms/src/endpoints/` — the CMS API the tool will call
- `CLAUDE.md` — non-negotiables and gates

## Rules

1. **The model never supplies identity or authority.** Customer id, channel id, session id,
   order token and service token are injected server-side. The schema must not contain fields
   the model could use to act as another customer.
2. **The tool calls the CMS internal API**, not Payload's business tables directly. The agent
   never writes `orders`, `payments`, `carts` or `stock` tables.
3. **Pydantic input and output models**, `model_config = ConfigDict(extra="forbid")`.
   Validate ranges (quantity ≥ 1, limit ≤ 10, money as integer centavos).
4. **No fabricated values.** A price, stock count, delivery quote or order status must come
   from a tool response. Return structured data, not a prose answer the model can embellish.
5. **Explicit errors.** Timeouts, 4xx and 5xx become typed tool errors with a user-safe
   message. Log and count them; never `except Exception: return None`.
6. **Idempotency where it matters.** Add-to-cart and checkout-link tools must be safe to retry.
7. **Budget.** One tool call is one span; record latency and result count in the trace.

## Steps

1. Define the CMS contract first. If the endpoint does not exist, use `add-endpoint`.
2. Add the Pydantic request/result models in `agent/app/tools.py` (or a new module under
   `agent/app/tools/` if the file grows).
3. Implement the async call with `httpx.AsyncClient`, an explicit timeout, a retry policy for
   idempotent reads only, and a typed error.
4. Register the tool schema with the graph/provider layer. Do not add a router branch.
5. Inject identity from the graph state, never from the model arguments.
6. Add tests:
   - schema rejects extra fields and out-of-range values;
   - success path with a mocked CMS response;
   - timeout/4xx/5xx path returns a typed error and is counted;
   - identity is the server value, not a client-supplied one.
7. Add an eval case with `add-eval-case` (tool-choice + argument validity).
8. Add/refresh the learn note if the tool introduces a new service (for example Lalamove).
9. Run `ruff check app tests`, `mypy --config-file mypy.ini app`, `pytest -q`.
10. Update `README.md` only if the public behaviour changed; update `docs/GAP_AUDIT.md` if a
    gap closes.

## Do not

- Add a keyword branch as the production path.
- Return a price/stock string that did not come from the CMS.
- Put a token in a URL or in the model's schema.
- Change catalog content or UI copy to make a demo work.
