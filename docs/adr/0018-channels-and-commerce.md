# ADR 0018 — Queue-based channels and current payment/delivery APIs

**Status:** accepted; implemented in Phase 9
**Date:** 6 December 2026

## Context

The Meta webhook was synchronous: a slow agent call or Graph send held the webhook request,
and a burst could time out. The Graph send put the page token in the query string and used
`v21.0`, which expires on 21 January 2027. The PayMongo adapter still used the v1 checkout
session endpoint even though PayMongo recommends v2 for new integrations, and its webhook
parser only understood the v1 envelope. The Lalamove adapter called `/v3/orders` directly
without a quotation, omitted `Market` and `Request-ID`, and used a single CRLF in the HMAC
string where Lalamove requires an empty line (two CRLFs). The human-takeover path ignored
Page-inbox echoes, so a staff reply was not recorded.

## Decision

- **Meta Graph v27.0** by default (`META_GRAPH_VERSION`), and the Page token goes in
  `Authorization: Bearer`. The Send API body includes `messaging_type: RESPONSE`.
- **Queue-first webhook.** The CMS verifies the signature, records a `webhook-events` row with
  `processedAt: null`, and publishes a small JSON event to `WEBHOOK_QUEUE_URL` (SQS). The
  webhook returns quickly. Without a queue URL it processes inline, which keeps local
  development and the reference handler working.
- **Worker.** `cms/src/channels/worker.ts` long-polls SQS, processes each event, marks the
  `webhook-events` row processed and deletes the message. A processing error leaves the
  message for SQS retry; the existing DLQ catches five failures.
- **Human takeover.** A Page-inbox echo whose message id is not already recorded is a human
  reply: it is stored as an outbound `human` message and moves the conversation to `handoff`.
  Bot echoes are ignored because their message id was stored when the bot sent the reply.
  Inbound messages in a `handoff` conversation are still recorded and do not call the agent.
- **PayMongo v2.** Checkout sessions use `POST /v2/checkout_sessions`. The webhook parser
  accepts both the v1 envelope and the v2 `data.type` / `data.data` shape, and deduplicates by
  the event id or the paid payment id.
- **Lalamove v3.** A booking first requests `/v3/quotations` with pickup/destination
  coordinates, then places `/v3/orders` with the returned `quotationId` and stop ids. Every
  request sends `Market: PH` (configurable), a unique `Request-ID`, and the HMAC over
  `<timestamp>\r\n<method>\r\n<path>\r\n\r\n<body>`. Without keys or coordinates, the
  deterministic flat-rate fallback is used.
- **No silent live failure.** A failed Lalamove call logs and falls back; a failed Meta send
  leaves the conversation message visible and the queue event unprocessed for retry.

## Alternatives

- **Keep the webhook synchronous.** Simpler, but a slow model or Graph call causes Meta
  timeouts and lost retries.
- **API Gateway → Lambda → SQS.** Useful at scale, but the CMS webhook already has the
  signature and raw body; adding another hop does not help the lean target.
- **A separate queue service (Redis/SQS-compatible).** SQS is already provisioned and has a
  DLQ alarm.
- **Keep PayMongo v1.** Works today, but new PayMongo features are v2-only and the v2 webhook
  shape is already the documented one.
- **Place Lalamove orders without a quotation.** The v3 API requires the quotation id and stop
  ids; the old direct call could not work.
- **Geocode inside this phase.** A new provider/account and address-quality work; instead the
  address may carry `lat`/`lng`, or a sandbox fallback pair is configured. Production
  geocoding remains a deployment task.

## Consequences

- The CMS needs `sqs:SendMessage` on the queue; the worker needs `sqs:ReceiveMessage`,
  `sqs:DeleteMessage` and `sqs:GetQueueAttributes`.
- `webhook-events.processedAt` is the processing marker; `eventId` is unique, so retries and
  duplicate Meta deliveries are safe.
- The worker is a long-running process in the reference setup. A Phase 10 deployment can run
  the same code as a container/Lambda; the queue contract does not change.
- Lalamove live booking needs validated pickup/destination coordinates and an E.164 sender
  phone. Without them, checkout deliberately falls back to the flat rate rather than sending
  an invalid request.
- Real Meta, PayMongo and Lalamove sandbox calls were not made in this checkout; the adapters
  are covered by deterministic fetch mocks and the sandbox checklist in
  `docs/learn/channels-and-commerce.md`.
