# Channels and commerce: Meta, PayMongo and Lalamove

**Status:** implemented in Phase 9. The queue, human takeover and current API versions are
wired and tested with mocks. No real Meta, PayMongo or Lalamove sandbox call was made in this
checkout; the sandbox checklist is below.

## What it is

The external edges of the store:

- **Meta Messenger/Instagram** webhook → SQS → worker → agent → Graph Send API.
- **PayMongo** Checkout Session v2 for online payment, with a webhook that marks the order
  paid.
- **Lalamove v3** quotation and order for same-day delivery, with a flat-rate fallback.
- **Human takeover** as conversation state, not a separate bot toggle.

## Why it is used here

- Meta retries webhooks and expects a fast 200. A slow model call inside the webhook loses
  deliveries.
- A Page token in a query string leaks into logs and proxies; the Graph API accepts a Bearer
  header.
- PayMongo's v2 path is the recommended one for new integrations, and its webhook envelope
  differs from v1.
- Lalamove v3 requires a quotation before an order and a specific HMAC string; a direct order
  call cannot work.
- A failed delivery API must not block a paid order. The flat-rate fallback is deliberate.

## Meta flow

```text
Meta POST /api/webhooks/meta
  → verify X-Hub-Signature-256
  → create webhook-events row (processedAt = null)
  → SQS WEBHOOK_QUEUE_URL
       → worker long-polls
       → dedupe by message id
       → conversation open?  → agent /chat/sync → Graph Send (Bearer, v27.0)
       → conversation handoff? → record inbound only
       → mark processedAt, delete SQS message
```

- The Send API uses `POST /<version>/<page-id>/messages` with
  `Authorization: Bearer <page-token>`, `recipient.id`, `messaging_type: RESPONSE` and
  `message.text`.
- `WEBHOOK_QUEUE_URL` empty means inline processing. This is the local reference mode; the
  queue is the target.
- `webhook-events.eventId` is unique. The worker marks `processedAt` only after the
  conversation update succeeds; a failure leaves the SQS message for retry and the DLQ after
  five receives.

### Human takeover

- An inbound message in a `handoff` conversation is stored but does not call the agent.
- A Page-inbox echo with a message id the CMS has not recorded is a human reply. It is stored
  as `actor: human` and moves the conversation to `handoff` with `handoffReason:
  human_reply`.
- A bot echo is ignored because the bot stored the returned `message_id` when it sent the
  reply.
- Staff can also set the conversation status to `handoff` in the Payload admin. The
  `assignedTo` field records the owner.

## PayMongo v2

- Checkout: `POST https://api.paymongo.com/v2/checkout_sessions` with Basic auth
  (`secret:`) and `data.attributes.line_items`, `payment_method_types`,
  `success_url`, `cancel_url`, `reference_number` and `metadata`.
- Webhook signature: HMAC-SHA256 of `<timestamp>.<raw body>` using the endpoint secret;
  compare `te` for test mode and `li` for live mode.
- The parser accepts both shapes:
  - v1: `data.attributes.type` and `data.attributes.data`
  - v2: `data.type` and `data.data`
- The paid event is `checkout_session.payment.paid`. The order number comes from
  `reference_number` or `metadata.order_number`.
- Test keys (`sk_test_...`) use the same API base and create test-mode sessions.

## Lalamove v3

- Quote: `POST /v3/quotations` with two stops (store and destination), a service type and
  `en_PH`. The response carries `quotationId`, stop ids and `priceBreakdown.total`.
- Book: `POST /v3/orders` with `quotationId`, `sender.stopId/name/phone`,
  `recipients[].stopId/name/phone`.
- Every request:
  - `Authorization: hmac <key>:<timestamp>:<signature>`
  - `Market: PH` (or the configured market)
  - `Request-ID: <uuid>`
  - signature input: `<timestamp>\r\n<method>\r\n<path>\r\n\r\n<body>`
- The signature input has **two** CRLFs after the path. That is the most common integration
  bug.
- `ShippingAddress` may carry `lat`/`lng`. Without coordinates, `LALAMOVE_DESTINATION_LAT` /
  `LALAMOVE_DESTINATION_LNG` can provide a sandbox destination; production should geocode the
  address. Without coordinates, keys or an E.164 `LALAMOVE_STORE_PHONE`, checkout uses the
  flat rate.
- A failed quote or booking logs and falls back to the flat-rate mock; it does not fail the
  order.

## Sandbox checklist

Run these only with the user's approval and the provider's test credentials.

### Meta

1. Create a Meta app, Page and test user; subscribe the Page to `messages` and
   `messaging_postbacks`.
2. Set `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` and
   `META_GRAPH_VERSION=v27.0`.
3. Expose `/api/webhooks/meta` over HTTPS (ngrok is fine for a smoke test).
4. Send a DM; confirm the webhook 200, the SQS message, the worker log, the conversation
   transcript and the reply.
5. Reply from the Page inbox; confirm the echo is stored as `human` and the conversation
   becomes `handoff`. Send another DM; confirm no agent reply.
6. Send the same webhook twice; confirm one conversation message and one `webhook-events` row.

### PayMongo

1. Use `sk_test_...` and `PAYMENTS_MODE=live` (the provider still uses the test key).
2. Register `/api/webhooks/paymongo` and store `PAYMONGO_WEBHOOK_SECRET`.
3. Create a checkout session; pay with the test GCash/card flow; confirm the webhook marks the
   order paid and creates one `webhook-events` row.
4. Replay the webhook; confirm the idempotent 200.

### Lalamove

1. Get sandbox `pk_test_...` / `sk_test_...` keys from the Partner Portal.
2. Set `LALAMOVE_API_KEY`, `LALAMOVE_API_SECRET`, `LALAMOVE_STORE_PHONE`,
   `STORE_LAT/LNG`, `STORE_ADDRESS` and a destination coordinate pair.
3. Request a quotation; confirm `quotationId`, stop ids and a PHP total.
4. Place the order; confirm `orderId` and a tracking/share link.
5. Confirm the webhook moves the order to `shipped`/`delivered`; replay it and confirm one
   `webhook-events` row.

## AIP-C01 domains touched

- **Domain 1 — Foundation Model Integration, Data Management and Compliance (31%):** customer
  identity and transcript handling, provider data minimisation.
- **Domain 2 — Implementation and Integration (26%):** SQS producer/consumer, current Graph
  API, PayMongo v2, Lalamove v3.
- **Domain 3 — AI Safety, Security and Governance (20%):** signed webhooks, Bearer tokens,
  human takeover, no agent reply while a human owns the conversation.
- **Domain 4 — Operational Efficiency and Optimization (12%):** queue buffering, DLQ,
  fallbacks, retries.
- **Domain 5 — Testing, Validation and Troubleshooting (11%):** signature tests, duplicate
  handling, mock fetch tests, sandbox checklist.

## Interview questions

**Q: Why put SQS between Meta and the agent?**
Meta expects a fast 200 and retries on failure. A queue absorbs bursts, decouples the model
latency from the webhook, gives retries and a DLQ, and lets the worker scale separately.

**Q: How do you stop the bot from talking over a human?**
Conversation status is the switch. An inbound message in `handoff` is recorded but not sent to
the agent. A new human echo moves an open conversation to `handoff`. Bot echoes are ignored by
their recorded message id, so the bot's own replies do not trigger takeover.

**Q: Why PayMongo v2?**
PayMongo recommends it for new integrations and puts new features there. The cost is a
different webhook envelope, so the parser accepts both v1 and v2 shapes during the migration.

**Q: What was wrong with the old Lalamove call?**
It placed an order without a quotation, omitted `Market` and `Request-ID`, and signed with one
CRLF instead of the required empty line. The v3 flow is quotation → order, and the signature
input is `<timestamp>\r\n<method>\r\n<path>\r\n\r\n<body>`.

**Q: What happens when Lalamove is down?**
The quote or booking catches the error, logs it and returns the flat-rate fallback. The order
still completes; the delivery provider is visible on the order.
