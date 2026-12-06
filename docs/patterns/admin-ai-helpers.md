# Admin AI helpers

## What is implemented

The Payload dashboard now includes a read-only **Assistant status** card
(`cms/src/components/AgentStatus.tsx`). It calls the agent's `/admin/status` with
`ADMIN_TOKEN` and shows:

- provider and model,
- today's spend vs the daily budget,
- kill-switch state,
- safety provider and checkpoint backend,
- Langfuse/Sentry on/off.

If `AGENT_URL` or `ADMIN_TOKEN` is missing or the agent is down, the card says so without
exposing secrets. It is a server component; no token reaches the browser.

## Why this shape

- The admin already has orders, inventory and conversations; a spend/kill-switch card was the
  highest-value missing admin view.
- It is read-only. No product or catalog content is generated or overwritten.
- It reuses the existing `/admin/status` contract instead of adding a second admin API.

## Safe next helpers (not implemented)

1. **Conversation draft reply** — an admin-only action that asks the agent for a draft, shows
   it in a text area, and requires a human to send it. Never auto-send.
2. **Review summary** — summarize approved reviews into a draft field; keep it admin-only and
   require an explicit publish action.
3. **Product Q&A suggestions** — draft an FAQ answer from the product's own fields; do not
   write it into product content without review.

Guardrails for any of these:

- admin-only endpoint with `staffOnly`,
- no automatic publish/write to catalog fields,
- budget check before the model call,
- no PII or order data in the prompt,
- record the model/provider and prompt version with the draft.

## Why not generate product copy automatically

The brief freezes the catalog, product copy, images, brand and titles. An admin draft is
acceptable only as a human-reviewed suggestion; automatically rewriting product fields would
violate that constraint.
