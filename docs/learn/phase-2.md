# Phase 2 — Checkout, payments, delivery, orders

**Status:** first slice complete locally; live provider sessions, Stripe, and the AWS profile remain.

## 1. What works

- PSGC region → province → city → barangay picker, with NCR handled as a province-less region.
- Guest and signed-in checkout. One idempotency key per attempt.
- VAT-inclusive totals in centavos; flat-rate delivery with a free-shipping threshold.
- Stock reservations with a 30-minute expiry; a protected job releases expired reservations.
- Mock PayMongo checkout and a local “Pay with GCash (mock)” confirmation.
- COD with a configurable ceiling (default PHP 5,000).
- Order state machine and timeline; customer cancellation/refund before preparation.
- Order history, reorder, saved addresses, PDF receipt.
- Notification outbox with Resend when configured, console delivery otherwise.
- Lalamove quote/booking adapter with flat-rate fallback; signed webhook updates shipped/delivered.
- PayMongo webhook signature verification and idempotency.
- Admin dashboard: revenue, order counts, top products, low stock.
- Playwright guest checkout e2e (browse → cart → PSGC → mock payment).

## 2. Key code paths

### Checkout transaction

`client/src/pages/Checkout.tsx` sends one request with an idempotency key.
`cms/src/commerce/checkout.ts`:

1. validates email, address, consent, payment method;
2. returns an existing order if the idempotency key was already used;
3. loads the cart and re-reads each product/variant (never trusts client prices);
4. subtracts active reservations from on-hand stock;
5. validates the promo and computes subtotal → discount → shipping → total → VAT;
6. creates the order and either reserves stock (online) or decrements it (COD);
7. marks the cart `converted`;
8. signs a 30-day order token for guest access.

**Why reserve instead of decrement?** A pending PayMongo session should not permanently
remove stock. The reservation is converted on payment and released by the expiry job.

**Why re-read the product?** The client could be stale or malicious. The order line stores a
price snapshot, but the snapshot is created from the current variant price at checkout time.

### Payment provider abstraction

`cms/src/commerce/payments.ts` defines `PaymentProvider` (`createCheckout`, `refund`).
`paymentProvider()` returns a mock for PayMongo/Stripe in local mode and a COD provider.
`markOrderPaid()` is shared by the mock endpoint and the PayMongo webhook, so both paths
convert reservations, decrement stock, book delivery, and notify in the same order.

### Delivery

`cms/src/commerce/delivery.ts` books with Lalamove when keys exist and otherwise creates a
deterministic mock booking. A mock booking still gives the order a tracking number, which
lets the UI exercise the real status path.

`/api/webhooks/lalamove` verifies `x-lalamove-signature`, records the event id in
`webhook-events`, maps `PICKED_UP`/`ON_GOING` to shipped and `COMPLETED` to delivered, and
notifies the customer.

### Notifications and receipts

`cms/src/commerce/notifications.ts` writes an outbox row before sending. Resend is used when
`RESEND_API_KEY` exists; otherwise the message is logged and marked sent. This gives the
admin a visible failure trail instead of fire-and-forget email.

`cms/src/commerce/receipt.ts` builds a PDF from the order record with `pdf-lib`. The receipt
endpoint authorizes by guest order token or customer session before returning the file.

### Admin dashboard

`cms/src/components/Dashboard.tsx` replaces the default Payload dashboard. It is a server
component: it queries orders/products through Payload and renders revenue, orders by status,
top products, and low-stock variants. No extra API or client state is needed.

## 3. Decisions and trade-offs

| Decision | Alternative | Why |
| --- | --- | --- |
| Reserve stock, convert on payment | Decrement at order creation | Prevents lost stock from abandoned checkouts |
| Signed order token for guests | Require an account | Guest checkout is a requirement; token gives scoped access |
| Mock providers behind interfaces | Build only live PayMongo | Local demo works without keys; live swap is isolated |
| Order-level refunds only | Partial line-item refunds | Simpler and matches the current admin flow; partials later |
| Outbox-first email | Direct send in request | Visible failures, retry path, no lost notifications |
| Server-side dashboard component | Separate analytics service | Small scale; Payload queries are enough and stay in one deploy |
| PSGC via public API with cache | Vendor the full dataset | Fast to build; vendoring is a Phase 6 hardening item |

## 4. Interview questions

**Q: How do you prevent overselling?**
Availability is `variant.stock - sum(active reservations)` checked inside checkout. The
reservation row is created in the same request; payment converts it and expiry releases it.
The remaining race window (two requests reading before either writes) needs a database-level
constraint or row lock; that is a documented hardening step, not hidden.

**Q: Why use an idempotency key instead of trusting the UI?**
Double-clicks, retries, and webhook replays are normal. The key is unique on the order, so a
retry returns the same order rather than creating a second one.

**Q: Where is the stock decremented?**
Not at order creation. Online orders reserve; `markOrderPaid` converts the reservation and
decrements the variant. COD decrements immediately because there is no payment session.

**Q: How does a guest see their order later?**
Checkout returns a signed 30-day token scoped to the order id. `authorizeOrder` accepts that
token or a signed-in customer who owns the order.

**Q: How are prices kept consistent between client and server?**
The client only displays. Checkout reloads each variant and recomputes the subtotal,
discount, shipping, VAT, and total. The order stores the resulting centavos and per-line
snapshots.

**Q: What makes webhook handling safe to retry?**
Signature verification happens first; the provider event id is inserted into
`webhook-events` with a unique index; a duplicate returns 200 without repeating the state
change.

**Q: Why is the dashboard a server component?**
It has no interactive state. Running the aggregation inside the admin server keeps the
query close to Payload and avoids shipping order data to a separate client bundle.

## 5. Open questions / next steps

- Real PayMongo checkout session creation (webhook handling is already there).
- Stripe session + webhook parity.
- Admin refund button that calls the provider and restores stock (endpoint/logic exists in
  cancellation; the admin UI trigger is still to come).
- Playwright: add signed-in order history and Messenger later.
- AWS profile: Amplify Hosting + Amplify Postgres spike, Neon fallback, S3 media, SES email.
- Replace the public PSGC API with a pinned dataset for offline/reproducible builds.
