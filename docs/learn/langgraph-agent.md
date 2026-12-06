# LangGraph agent — tools, memory and streaming

**Status:** implemented in Phase 5. The mock provider does not choose tools; a real-model
agent eval is Phase 7.

## What it is

A LangGraph state machine around a model that chooses tools:

```text
START → guardrail ──blocked──→ END
            │
          agent (LLM + 10 tools) ⇄ tools (CMS internal API)
            │
         verifier (prices/stock/citations) → END
```

State: `messages`, `citations`, `tool_results`, `turns`, token counts, `handoff`, `answer`,
`confidence`, `identity`.

Files: `agent/app/graph.py`, `agent/app/tools.py`, `agent/app/checkpointer.py`,
`agent/app/verifier.py`, `agent/app/identity.py`, `agent/app/main.py`.

## The 10 tools

| Tool | Data source |
| --- | --- |
| `search_products` | storefront search API |
| `get_product` | `/api/store/agent/products/:slug` |
| `check_stock` | `/api/store/agent/stock` (on-hand minus reservations) |
| `add_to_cart` | `/api/store/agent/cart/items` |
| `get_cart` | `/api/store/agent/cart` |
| `create_checkout_link` | `/api/store/agent/checkout-link` |
| `get_delivery_quote` | `/api/store/agent/shipping-quote` |
| `get_order_status` | `/api/store/agent/orders/:orderNumber` (customer id injected) |
| `answer_faq` | `/api/store/rag` |
| `handoff_to_human` | `/api/store/agent/handoff` |

Every input is a Pydantic model with `extra="forbid"`. Identity, channel and the service token
are never model inputs.

## Memory and budgets

`AsyncPostgresSaver` (LangGraph) stores checkpoints in the CMS Postgres database, keyed by
`thread_id = channel:user`. `setup()` creates the checkpoint tables. If the URL is empty or
unreachable, the agent falls back to `MemorySaver` and logs it; `/health` reports the backend.

Turn and token budgets are state fields, so they persist across messages. When exceeded, the
agent returns a clear budget message and asks for a human.

## Streaming and the verifier

The agent node calls the provider's streaming interface and forwards `text_delta` events
through LangGraph's custom stream. Citations from the last tool result are sent **before** the
answer text. The verifier then checks every price and stock claim against tool results; if it
cannot verify one, it emits a replacement answer and handoff.

This is a deliberate trade-off: a token stream cannot be retracted, so the API sends a
`replace` event when the verifier rejects the answer. The client replaces the message text.

## Identity

The CMS signs `{sub: customerId, exp}` with `AGENT_IDENTITY_SECRET`. The agent verifies the
HMAC and injects `customer_id` into `ToolContext`. The model cannot choose an identity, so
`get_order_status` can only read the signed-in shopper's orders.

## Alternatives

- **Keyword router.** Predictable but cannot handle paraphrase, multi-turn or tool
  composition; it remains only as the `/route` test double.
- **One-shot prompt with all tools.** Harder to test guardrails, budgets and handoff.
- **In-memory memory.** Fails restarts and multi-instance Lambda.
- **Model-supplied identity.** Unsafe; never.
- **No verifier.** A prompt can reduce but not eliminate hallucinated prices.

## AWS ↔ Azure ↔ GCP equivalents

| Concern | AWS | Azure | GCP |
| --- | --- | --- | --- |
| Agent runtime | Lambda container + Function URL | Container Apps | Cloud Run |
| State store | Aurora/Postgres | Postgres Flexible | Cloud SQL/AlloyDB |
| Queue | SQS | Storage Queue | Pub/Sub |
| Secrets | SSM Parameter Store | Key Vault + managed identity | Secret Manager |
| Traces | CloudWatch + OTel | App Insights + OTel | Cloud Logging + OTel |

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** tool
  schemas, model choice, context limits.
- **Domain 2 — Implementation and Integration (26%):** LangGraph orchestration, internal API,
  streaming SSE, checkpointer.
- **Domain 3 — AI Safety, Security and Governance (20%):** injected identity, service token,
  prompt-injection guard, payment-detail blocking, output verifier.
- **Domain 4 — Operational Efficiency and Optimization (12%):** turn/token budgets, tool
  latency, provider fallback.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** graph tests, tool contract
  tests, verifier tests, checkpoint fallback tests.

## Interview questions

**Q: Why does the model choose the tool instead of a router?**
Because shoppers paraphrase, combine requests and change their mind mid-conversation. A fixed
router cannot compose `search → check stock → add to cart`; a tool-calling model can. The
router remains only for deterministic tests.

**Q: How does the Postgres checkpointer change the design?**
Memory becomes durable per `channel:user`, so a Lambda restart does not lose the conversation.
It also makes turn/token budgets persistent. The cost is a database dependency and checkpoint
tables to manage.

**Q: How do you stop the agent from inventing a price?**
The tools are the only source of prices and stock, and a deterministic verifier checks every
number in the final answer against tool results. If it cannot verify one, it replaces the
answer and hands off.

**Q: How is identity kept out of the model's control?**
The CMS signs a customer token; the agent verifies it and injects `customer_id` into the tool
context. The model only sees product ids, order numbers and quantities. It cannot choose
another customer's id.

**Q: Why stream before the verifier finishes?**
First-token latency matters. The trade-off is that a rejected answer may already be visible, so
the API sends a `replace` event. The alternative is buffering the whole answer, which loses
streaming.
