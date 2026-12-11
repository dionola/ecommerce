# Self-hosting guide — create and run your own shop

This guide shows what the creation portal produces, how to deploy it on
either hosting track, and how the shop is used day to day. Everything is
**infrastructure-as-code (IaC)**: the portal only collects your choices in
your browser — no servers are wired up by hand, and the portal never sees
your API keys or credentials.

- **Startup Stack setup:** [startup-stack.md](startup-stack.md)
- **AWS setup:** [aws.md](aws.md)
- **Self-hosted setup (own machine + Cloudflare Tunnel):** [self-hosted.md](self-hosted.md)
- Technical reference for the portal/generator: [`../v3-portal.md`](../v3-portal.md)
  (runtime config + feature gates still apply; its track tables predate
  ADR 0024 — this folder is canonical).
- Design record: [ADR 0024](../adr/0024-selfhost-two-profiles.md)

> **Honest status (11 December 2026):** portal, IaC conditionals, runtime
> config, Startup Stack OpenTofu/workflows, the AWS Strands agent + CMS
> edge proxy + Meta consumer, and the self-hosted Compose stack are
> implemented and tested locally (`tofu validate`, `cdk synth` both modes,
> unit suites). **No shop has been deployed to a real cloud account from
> this repo yet** — see the "still owed" list in [aws.md](aws.md). Treat
> your first deploy as a trial and work the verify checklist below.

## 1. What you are choosing

One codebase, a feature manifest, then one of two hosting tracks. Both run
in accounts **you** own, with the same Postgres database shape and the same
S3-compatible media, so moving tracks later is a redeploy, not a rewrite.

| | Startup Stack (recommended first) | AWS (your own account) | Self-hosted (own machine) |
|---|---|---|---|
| Storefront | Cloudflare Pages | Amplify Hosting (static) | Caddy container on your machine |
| Admin/CMS | Fly.io container (Singapore, scale-to-zero) | Amplify `WEB_COMPUTE` app (spike-gated) | Docker container, loopback only |
| Chatbot | LangGraph service on Fly — **only if enabled** | Strands agent on Lambda + Bedrock — **only if enabled** | LangGraph agent container (Compose profile) — **only if enabled** |
| Database | Neon Postgres + pgvector (free tier) | Neon by default; Aurora Serverless v2 optional (see gate in aws.md) | Postgres + pgvector container on your machine |
| Media | Cloudflare R2 | S3 | Local volume (or R2/S3 via env) |
| Public access | Fly/Cloudflare HTTPS | AWS HTTPS | **Cloudflare Tunnel** (outbound only, no open ports) |
| AI model | Your OpenAI-compatible API key | Bedrock via IAM — no key | Your OpenAI-compatible API key |
| You need accounts for | Fly, Neon, Cloudflare (+ optional Resend/PayMongo…, Meta, AI provider) | AWS only (+ the same optional providers) | Cloudflare (free, for the tunnel/DNS) + optional providers as above |
| Idle cost | ≈ $0 (scale-to-zero + free tiers)* | ≈ $0–2/mo* | Your electricity/server only* |

\*Estimates, not quotes — verify current list prices before publishing any
number. The metered items are AI usage (hard-capped by the daily budget you
set in the portal) and, on AWS, Aurora only if you choose it.

In the portal you choose **features**, not infrastructure:

- **Hosting track:** Startup Stack or AWS — this also picks the AI provider
  (API key on Startup, Bedrock on AWS; the portal rejects mismatches).
- **Payments:** COD (cash on delivery — a complete shop on its own),
  PayMongo (GCash/Maya/cards), Stripe. At least one required.
- **Delivery:** flat rate (you set the fee) or Lalamove live quotes.
- **Customer accounts:** guest checkout, or also Google sign-in.
- **Email receipts:** none (orders still appear in admin) or Resend.
- **Reviews / promo codes:** on/off, no extra accounts.
- **Chatbot:** **off by default.** Off = no agent service is deployed, no
  AI costs, no chat button. On = pick platforms — website widget,
  Messenger, Instagram DMs (WhatsApp is shown as planned, not selectable) —
  plus Turnstile bot check, AI provider, and a daily spend cap.

## 2. Using the portal (worked example)

Open `portal/index.html` from any static host, or locally:

```bash
python3 -m http.server --directory portal   # then http://localhost:8000
```

**Example A — a simple shop, no chatbot (the default).** Leave COD
checked, flat-rate delivery, guest checkout, chatbot **unchecked**, press
*Generate my deployment*.

![Portal step 1 — shop basics and hosting choice](../assets/selfhost-portal-step1.png)

The results show:

- Cost bands for both tracks (chatbot off ⇒ no AI line at all)
- **Startup:** your Fly app names (`<shop>-cms`, Cloudflare Pages project
  `<shop>-client`), the secret *names* the workflow will set (values never
  pass through the portal), and a downloadable `startup.tfvars`
- **AWS:** a Launch Stack link with non-secret parameters prefilled
  (`chatEnabled=false`, `agentRuntime=strands`, budget alarm included)
- Downloads: `shop-config.json` (your manifest, keep it) and the
  storefront `config.js` whose preview reads `"chatEnabled":false`

Deployed, the store has **no chat button** — that is correct behaviour for
this example.

**Example B — shop + chatbot with Messenger.** Tick *Turn on the shopping
assistant* and **Facebook Messenger**: the "How to connect" panel expands
immediately (Meta app → App Secret, verify token, callback
`https://<cms>/api/webhooks/meta`, Page token — the full steps are in
[startup-stack.md §6](startup-stack.md#6-connecting-the-chatbot-platforms)
and [aws.md](aws.md)). Generated outputs now include the agent app
(`<shop>-agent` on Startup; `chatEnabled=true, metaEnabled=true` on AWS),
`chatEnabled:true` in `config.js`, and — if you ticked it — Turnstile
steps. Deployed, the store shows the chat button; the widget answers
product/shipping questions from store data with citations, and the agent
rests for the day once your daily budget cap is hit (the shop never does).

![Portal with chatbot on (self-hosted selected) — platform choices and connect steps](../assets/selfhost-portal-chatbot.png)

![Generated deployment results for all three tracks](../assets/selfhost-portal-results.png)

Screenshots captured locally from the current portal (Swiss redesign);
the older `v3-*` captures in [`../assets/`](../assets/) show the earlier
build and are kept for history only.

## 3. Verify your shop (after every deploy or feature change)

- [ ] Storefront loads, shows products; a misspelled/Taglish search finds
      a product.
- [ ] `/admin` logs in; editing a product appears on the storefront.
- [ ] A COD (or test-payment) order completes end-to-end, appears in admin
      with correct totals, and the receipt PDF downloads.
- [ ] Chatbot **off**: no chat button; Meta DMs (if connected anyway) are
      recorded in Support → Conversations with no auto-reply.
- [ ] Chatbot **on**: the widget answers a shipping question *with a
      citation* and a product question from live data (price/stock), and
      the agent status shows today's spend against your daily cap.
- [ ] Messenger/Instagram: test DM is answered or handed off; Meta console
      shows webhook deliveries returning 200.
- [ ] Cost guardrails: Startup — Fly/Neon usage pages look right; AWS —
      budget alarm email received/configured.

## 4. Day to day

- **Turn the chatbot on/off later:** re-run the portal, then re-apply IaC
  (Startup: re-run the deploy workflow with the changed inputs; AWS:
  update the stack with the new parameters). Turning it off removes the
  agent service — not just the button: no agent app/Lambda, no queue, no
  AI keys needed. Instant toggles that need no redeploy: Messenger/
  Instagram on/off, tone, handoff message (Payload Store settings),
  the agent kill switch, flat-rate fee.
- **Backups:** Neon point-in-time restore (Startup/AWS-Neon path) or
  Aurora retained backups; export orders from admin before any teardown.
  Media lives in R2/S3 — include it in the export.
- **Import your catalog from a spreadsheet:** export products as CSV with
  headers `title, slug, description, price, compare_at, cost, stock, sku,
  category, brand, image_url, tags` (aliases accepted; `price` is pesos
  unless the header is `price_centavos`; `tags` is semicolon-separated;
  `image_url` becomes an external image). Dry-run first, then import:

  ```bash
  pnpm --dir cms import:csv -- --file products.csv --dry-run
  pnpm --dir cms import:csv -- --file products.csv --publish
  ```

  Without `--publish` rows land as drafts. Re-importing the same slug
  updates price/stock/sku and keeps uploaded media. Categories/brands are
  found-or-created by slug. Then run `pnpm --dir cms search:index` so
  search/chat see the new products.
- **Teardown:** Startup — workflow action `destroy` (also destroys the Fly
  apps; the state bucket and media contents are deliberately left for you
  to delete in Cloudflare). AWS — delete the CloudFormation stack, then
  confirm in Cost Explorer that nothing billable remains.
- **Troubleshooting:** per-track tables in
  [startup-stack.md](startup-stack.md#8-troubleshooting) and
  [aws.md](aws.md#troubleshooting). First check is always
  `<cms-url>/api/health`.

## 5. Where secrets live (never in the portal, never in git)

| Secret kind | Startup Stack | AWS |
|---|---|---|
| Infra-generated (`PAYLOAD_SECRET`, agent tokens) | Fly secrets, set once by the workflow | SSM SecureString parameters read by CDK |
| Provider keys (PayMongo, Meta, LLM, Resend…) | Repo secrets in your fork → Fly secrets at deploy | SSM parameters / Payload settings after deploy |
| Database URI | Fetched from Neon API by the workflow (not stored in OpenTofu state) | SSM parameter (Neon URI) or Aurora generated secret |

Only non-secret choices (`shop-config.json`, `startup.tfvars`) are files
you download and keep.
