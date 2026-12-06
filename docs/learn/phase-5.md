# Phase 5 — Messenger and Instagram

> **Status (6 Dec 2026):** the webhook is implemented and signature-verified, but it calls the
> agent synchronously, has not run against real Meta test users, and does not use the SQS
> queue/DLQ. The token is still sent in the Graph API URL, and the API version is `v21.0`
> (current is `v27.0`; v21 expires 21 Jan 2027). See `docs/GAP_AUDIT.md`.

## What was built

- Meta webhook verification (`GET /api/webhooks/meta`) and signature verification
  (`X-Hub-Signature-256`) for POST.
- Idempotency by Meta message id in `webhook-events`.
- Conversations collection with channel, external user, status, assigned staff, and a
  message timeline.
- Automatic agent replies through the same `/chat/sync` graph used by the web widget.
- Human takeover: setting a conversation to `handoff` stops automated replies; inbound
  messages are still recorded.
- Channel switches and tone in Store settings.
- Mock sending when no Page token exists; Graph API send when configured.
- Non-technical setup guide: `docs/facebook-page-guide.md`.

## Key code paths

`cms/src/channels/metaWebhook.ts` verifies the app secret, parses Messenger/Instagram
messaging events, deduplicates the message id, upserts the conversation, and either stops at
handoff or calls the agent. The reply is written to the conversation before the Graph API
send, so a send failure leaves a visible record instead of losing the response.

`cms/src/endpoints/metaEndpoints.ts` exposes the GET challenge and POST webhook.

`Conversations` is a normal Payload collection, so the admin inbox is the same UI staff
already use for orders and products.

## Trade-offs and next steps

- Local processing is synchronous. The AWS target routes Meta → SQS → worker (or API Gateway →
  SQS if a public HTTP front door is needed) so bursts are buffered and retried; the handler
  logic is unchanged.
- No Page token locally means sends are logged, which is intentional for tests.
- Staff replies still happen in Meta's Page Inbox; an in-admin send is a future addition.
- Instagram uses the same messaging shape; production requires the Instagram product to be
  connected and the app reviewed for the relevant permissions.

## Interview questions

**Q: Why deduplicate by message id?**
Meta retries deliveries. A unique webhook event row makes the handler idempotent, so a retry
does not create duplicate replies.

**Q: How does human takeover work?**
The conversation status is the source of truth. The webhook checks it before calling the
agent; `handoff` records inbound messages and skips automation. It is reversible from the
admin.

**Q: Why store the outbound message before sending?**
The conversation transcript is the audit trail. If the Graph API fails, staff can see what
the agent intended to send and recover rather than losing it.
