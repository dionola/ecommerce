# ADR 0006 — Meta webhooks with conversation takeover

**Status:** accepted; implemented in Phase 9

## Context

Messenger and Instagram DMs arrive through Meta webhooks. Deliveries retry, can arrive out
of order, and staff need to take over a conversation without the bot talking over them.

## Decision

- Verify `X-Hub-Signature-256` against `META_APP_SECRET` on every POST.
- Deduplicate by Meta message id in `webhook-events`.
- Store the transcript in a staff-only `conversations` collection.
- Let the conversation status decide automation: `open` calls the agent, `handoff` records
  inbound messages only.
- Write the outbound message before calling the Graph API; a send failure is visible and
  recoverable.
- Local runs log sends when no Page token exists; the same handler uses the Graph API when
  configured.

The target replaces the synchronous local processing with an SQS queue and worker (an API
Gateway front door is optional) so bursts are buffered and retried.

## Phase 9 implementation

- Graph API `v27.0`; the Page token is sent as `Authorization: Bearer`, not in the query.
- The webhook creates a `webhook-events` row and publishes to SQS when `WEBHOOK_QUEUE_URL` is
  set; otherwise it processes inline. `cms/src/channels/worker.ts` is the queue consumer.
- Page-inbox echoes are handled: a new human message moves the conversation to `handoff`;
  bot echoes are ignored by their recorded message id.
- The queue message is a small JSON event, not the raw Meta body; the normalized event stays
  in the `webhook-events` payload for audit.

## Consequences

- Human takeover is a state change, not a separate bot toggle.
- Conversations are auditable in the same admin as orders.
- The local CMS webhook is a reference implementation; the SQS hop is infrastructure, not a
  business-logic fork.
