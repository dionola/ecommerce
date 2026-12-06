---
name: add-endpoint
description: Add a CMS store endpoint (or webhook) with Payload registration, access control, validation, idempotency and tests. Use when the storefront or agent needs a new /api/store or /api/webhooks route.
---

# Add a CMS endpoint

Use this for a new `/api/store/*` or `/api/webhooks/*` route. The CMS owns every business
write; the agent and storefront call it over HTTP.

## Read first

- `cms/src/payload.config.ts` — endpoint registration pattern
- `cms/src/endpoints/` — existing handlers and helpers
- `cms/src/commerce/` — money, reservations, payments
- `cms/src/lib/` — cookies, customer session, sanitisation
- `CLAUDE.md` — non-negotiables and gates

## Rules

1. **Register in `payload.config.ts`** next to the existing `{ path, method, handler }`
   entries. Do not create a second Express server.
2. **Access control is explicit.** Public read, authenticated customer, staff-only and
   webhook routes are different. Never rely on the client to send a customer id.
3. **Validate every input.** Reject unknown fields, non-integer centavos, negative quantities,
   oversized strings and invalid state transitions with a 400 and a safe message.
4. **Idempotency for writes.** Checkout and webhook handlers must be safe to retry; use the
   existing `webhook-events` / idempotency-key pattern.
5. **Money is integer centavos.** Reuse `cms/src/commerce/money.ts`; never use floats.
6. **Stock is checked server-side** against unexpired reservations, not a cached flag.
7. **No secrets in responses or logs.** Do not echo provider tokens, cookies or full PII.
8. **No UI/catalog changes.** An endpoint change must not alter product content, images, the
   image proxy, brand, copy or titles.
9. **Agent identity is server-side.** If the endpoint is for the agent, require the service
   token and take the customer/channel from the trusted caller, not the body.

## Steps

1. Add the handler in `cms/src/endpoints/<area>Endpoints.ts` (or a new file for a new area).
2. Register it in `cms/src/payload.config.ts`.
3. Add shared helpers to `cms/src/lib` or `cms/src/commerce`; do not duplicate money/stock
   logic.
4. Add Vitest tests:
   - success;
   - validation failure (extra field, bad type, out of range);
   - unauthenticated/forbidden;
   - idempotent retry;
   - stock/promo/price revalidation where relevant.
5. Add a Playwright flow only if the user-visible behaviour changes. Do not change copy.
6. Document the endpoint in the README's Store API table.
7. Run `pnpm lint`, `pnpm typecheck`, `pnpm --filter cms test:coverage`, and the relevant
   Playwright spec.
8. If the endpoint is used by an agent tool, add the tool with `add-tool` and an eval case.

## Do not

- Bypass Payload access control with `overrideAccess: true` unless the handler has already
  authenticated the caller and the reason is commented.
- Return Payload's raw error object to the client.
- Put a page access token in a URL.
- Add a route that writes business tables from the agent.
