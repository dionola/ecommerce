# Startup Stack setup — Fly + Neon + Cloudflare (OpenTofu IaC)

The default track: three small-vendor accounts you own, everything
provisioned by code, apps deployed by a GitHub Actions workflow in **your
fork** of the template repo. No servers to patch, machines scale to zero
when idle, HTTPS is automatic.

Architecture: Cloudflare Pages (storefront) → Fly app `<shop>-cms`
(Payload admin + store API + Meta webhooks) → Neon Postgres (pgvector);
optional Fly app `<shop>-agent` (LangGraph chatbot, only when enabled);
media in Cloudflare R2 via the Payload S3 adapter.

## 1. Accounts and tokens you need

Create free accounts first (you own billing on each):

| Account | Token you will create | Used for |
|---|---|---|
| Cloudflare | API token: Pages, R2, Turnstile write | OpenTofu + Pages deploy + state bucket creation |
| Neon | API key (Account settings → API keys) | OpenTofu project + fetching the DB URI at deploy |
| Fly.io | API token (Fly dashboard → Tokens; used as `FLY_API_TOKEN`) | Deploying `<shop>-cms` / `<shop>-agent` |
| GitHub | — (your fork holds the workflow + secrets) | Running the deploy workflow |

Plus only the optional providers you selected in the portal: PayMongo,
Stripe, Resend, Lalamove, Google OAuth, Meta (Messenger/Instagram),
OpenAI-compatible LLM key (required only if the chatbot is on), and an
R2 access key pair for media uploads (R2 → Manage API tokens, bucket-scoped).

## 2. Fork and configure the repo

1. Fork this repo to your GitHub account.
2. In the fork: **Settings → Secrets and variables → Actions**
   - Variables: `CLOUDFLARE_ACCOUNT_ID` (Cloudflare dashboard →
     Workers & Pages → Account ID), `TFSTATE_BUCKET` (next step),
     `FLY_ORG` (optional; defaults to your personal org)
   - Secrets: `CLOUDFLARE_API_TOKEN`, `NEON_API_KEY`, `FLY_API_TOKEN`,
     `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (state-bucket token),
     and the optional provider keys listed in §5.
3. Create the state bucket once (holds OpenTofu state in *your* Cloudflare
   account — never commit state):

   ```bash
   CLOUDFLARE_ACCOUNT_ID=<id> deploy/startup/scripts/bootstrap-state.sh <shop-slug>
   ```

   Then set the repo variable `TFSTATE_BUCKET=<shop-slug>-tfstate`.

## 3. Generate your config in the portal

Open `portal/index.html`, choose **Startup Stack**, your features, and
chatbot on/off (§2 of the [overview](README.md)). Download:

- `startup.tfvars` → save as `deploy/startup/tofu/terraform.tfvars` in
  your fork and commit it (it contains **no secrets** — only the shop
  slug, toggles, budget, optional custom domain)
- `shop-config.json` → keep for your records (the workflow inputs below
  must match it)

## 4. Run the workflow

**Actions → Startup Stack deploy → Run workflow**, with inputs mirroring
the portal (action, shop slug, chatbot + channels + Turnstile toggles,
daily budget, custom domain):

1. `action=plan` first. The job summary lists what will be created/
   changed/destroyed in plain counts — read it before applying.
2. `action=apply`. The workflow then, in order:
   - OpenTofu apply: Neon project (Singapore, auto-suspending compute),
     Cloudflare Pages project, R2 media bucket, optional Turnstile widget
   - Creates the Fly apps (`<shop>-cms`, plus `<shop>-agent` **only if**
     chatbot is on), fetches the Neon connection URI from the Neon API
     (passwords never enter OpenTofu state), and sets Fly secrets —
     generated secrets (`PAYLOAD_SECRET`, session secrets, shared agent
     tokens) are created **once** and preserved on later runs; provider
     keys are copied from your repo secrets when present
   - Runs Payload migrations against Neon, deploys both Fly apps
     (chatbot app only when enabled), builds the storefront with
     `config.js` (`chatEnabled` per your inputs), and deploys it to
     Cloudflare Pages
   - Optional: tick `run_seed_index` on the first apply to load the demo
     catalog + search index
3. Open your storefront URL (from the Pages project subdomain or your
   custom domain) and `<cms>/admin`; Payload's first-visit flow creates
   the owner account (use the admin email from the portal).

Custom domain later: attach it in Cloudflare (Pages project → Custom
domains), set the `custom_domain` workflow input/env to the same value
(Turnstile widget domains and `CLIENT_URL` derive from it), re-run apply.

## 5. Secrets reference (Startup Stack)

Repo secrets → workflow → Fly secrets (via `flyctl secrets set`):

| Repo secret | Goes to | Needed when |
|---|---|---|
| `OPENAI_API_KEY` | agent app | chatbot on (workflow fails clearly if missing) |
| `PAYMONGO_SECRET_KEY`, `PAYMONGO_WEBHOOK_SECRET` | cms app | PayMongo selected |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | cms app | Stripe selected |
| `LALAMOVE_APP_KEY`, `LALAMOVE_APP_SECRET` | cms app | Lalamove selected (plus market/sender values in `cms/.env.example`) |
| `GOOGLE_CLIENT_ID` | cms app (+ storefront `config.js`) | Google sign-in selected |
| `RESEND_API_KEY`, `EMAIL_FROM` | cms app | Email receipts selected |
| `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | cms app | Messenger/Instagram selected (see §6) |
| `TURNSTILE_SECRET` | agent app | Turnstile on |
| `R2_MEDIA_ACCESS_KEY_ID`, `R2_MEDIA_SECRET_ACCESS_KEY` | cms app (`S3_*`) | Always recommended (media uploads) |

Provider keys are read from repo secrets on every apply; rotating a key =
update the repo secret, re-run apply. Never put provider keys in
`terraform.tfvars` or `shop-config.json`.

## 6. Connecting the chatbot platforms

**Website widget:** nothing to connect — it appears when the chatbot is
enabled. With Turnstile on, the widget's site key is written into
`config.js` by the workflow (`turnstile_site_key` output) and the secret
goes to the agent via `TURNSTILE_SECRET`.

**Messenger / Instagram (Meta)** — after the first deploy (the CMS URL is
needed):

1. developers.facebook.com/apps → Create app → **Business**; add the
   Messenger and/or Instagram products.
2. App settings → Basic → copy the **App Secret** → repo secret
   `META_APP_SECRET`, re-run apply (or set it directly:
   `flyctl secrets set META_APP_SECRET=… -a <shop>-cms`).
3. Invent a long random verify token (`openssl rand -hex 16`) → repo
   secret `META_VERIFY_TOKEN`, same value in step 4.
4. Messenger → Settings → Webhooks: callback
   `https://<shop>-cms.fly.dev/api/webhooks/meta`, verify token from
   step 3, subscribe to `messages` + `messaging_postbacks`, Verify and
   save. Repeat the callback in the Instagram product if enabled.
5. Messenger → Settings → Access Tokens → connect your Page → copy the
   Page Access Token → `META_PAGE_ACCESS_TOKEN`.
6. Payload Admin → Store settings → Chatbot: enable the channel(s), set
   tone and **Meta Page ID**. (Per-channel toggles here are instant —
   no redeploy.)
7. Send a test DM: it lands in Admin → Support → Conversations with an
   automated reply or a handoff; a human takeover from that screen
   silences the bot for that conversation.

Going from test Page admins to the general public requires Meta app
review — separate from this setup. With the chatbot **off**,
`CHAT_ENABLED=false` is baked into the CMS app env: Meta events are still
recorded for the human inbox, never auto-replied.

Webhooks on this track are processed inline by the CMS (no queue service);
fine at personal-shop volume. The AWS track adds SQS buffering.

## 7. Change features, upgrades, teardown

- **Toggle the chatbot:** re-run the portal, update
  `deploy/startup/tofu/terraform.tfvars`, re-run the workflow with the
  matching inputs (`action=apply`; run `plan` first to review). Off
  removes the agent Fly app and hides the widget; on creates them.
- **Code updates:** push/pull template changes in your fork, re-run apply
  (migrations run automatically). Generated Fly secrets are preserved.
- **Destroy:** workflow with `action=destroy` — destroys OpenTofu
  resources (Neon project, Pages project, R2 bucket handle, Turnstile)
  and both Fly apps. Deliberately left behind: the state bucket itself
  and bucket *contents* (media) — export first, then delete leftovers in
  the Cloudflare dashboard.
- **Backups:** Neon point-in-time restore for the database; R2 contents
  for media; `shop-config.json` + this fork are your rebuild recipe.

## 8. Troubleshooting

| Symptom | Fix |
|---|---|
| Workflow fails at `OPENAI_API_KEY missing` | Chatbot on but key not set — add the repo secret (§5) or re-run with chatbot off. |
| Storefront “Failed to fetch” | CMS app down or URL stale — check `https://<shop>-cms.fly.dev/api/health`. |
| No chat button but chatbot should be on | Workflow inputs had chatbot off, or Pages still serves an old `config.js` — re-apply and hard-refresh. |
| Chat answers “resting” | Agent env/day budget: check `https://<shop>-agent.fly.dev/health` (`chat_enabled`, spend) — the daily cap pauses chat only. |
| Messenger DM, no reply | Verify-token mismatch, missing Meta secrets (re-apply after setting repo secrets), channel off in Store settings, or `CHAT_ENABLED=false`. Check Meta console delivery log for 200s to `/api/webhooks/meta`. |
| Media uploads fail | R2 media key pair missing/wrong scope — set `R2_MEDIA_*` repo secrets and re-apply. |
| `tofu` state locked | A previous workflow run didn't finish; the R2 lock expires — re-run plan/apply. |

Local validation of the IaC without deploying:

```bash
cd deploy/startup/tofu && tofu init -backend=false && tofu validate && tofu fmt -check
```
