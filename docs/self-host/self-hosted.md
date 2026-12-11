# Self-hosted setup — your own machine + Cloudflare Tunnel

Everything runs on a computer you own (a spare PC, a mini-PC, a small VPS,
or a home server). Docker Compose runs the shop; a **Cloudflare Tunnel**
publishes it — an outbound-only connection from your machine to
Cloudflare, so you open **no ports on your router**, need no public/static
IP, and get HTTPS hostnames for free. Your domain must use Cloudflare DNS
for stable hostnames (see the demo caveat in §3).

```
customers ──► Cloudflare edge ──(existing outbound tunnel)──► your machine
                              shop.YOUR_DOMAIN  ─► Caddy :8080   (storefront)
                              cms.YOUR_DOMAIN   ─► Payload :3000 (admin + API)
                              agent.YOUR_DOMAIN ─► agent :8002   (only if chatbot on)

postgres : internal to the containers only — never published, never exposed.
All services bind to 127.0.0.1; the tunnel is the only way in.
```

Stack (`deploy/self-hosted/docker-compose.yml`): Postgres 17 + pgvector →
Payload CMS (full image, runs migrations on boot) → Caddy-served
storefront → optional LangGraph agent (Compose profile `chatbot`).

> **Honest status:** templates + portal generation are implemented and the
> portal/compose files are validated (YAML, generator tests). **Boot-tested
> locally 2026-12-12** (Colima VM, 6 GB): `docker compose build` for client
> + CMS, boot with migrations-on-start, `/api/health` 200 (database up),
> demo seed (12 products) + search index, products + Taglish search APIs,
> storefront/admin HTTP 200, the `chatbot` profile agent `/health` 200
> with Postgres checkpointer, first-admin registration (`name` field
> required), and a mock chat turn answered over Postgres abuse/checkpoint
> tables, seeded-admin **login** (`POST /api/users/login` → token), agent
> `/chat/sync` (graceful “temporarily unavailable” with no API key;
> deterministic answer with `USE_MOCK_LLM=true`), and a **quick tunnel**
> (`cloudflared tunnel --url http://127.0.0.1:8080`) serving the storefront
> at a public `*.trycloudflare.com` URL with no ports opened, a guest
> **COD checkout** end-to-end over the API and through the browser UI
> (`docs/assets/selfhost-checkout-form.jpg`,
> `docs/assets/selfhost-order-confirmed.jpg` — order confirmed, totals
> verified), **reboot persistence** (VM stop/start → all containers
> returned automatically, data intact), and a **backup/restore drill**
> (`pg_dump | gzip` → `down -v` → fresh boot → restore; products, order,
> and admin login all verified after restore). Not yet
> proven: a named tunnel on your own domain (needs a Cloudflare account)
> and Meta/PayMongo live calls.

## 1. What you need

- A Linux machine that stays on (Windows/macOS Docker Desktop works for
  trying it; a small Linux server/mini-PC is the durable setup).
  Minimums: **build** ≈ 2 vCPU / 4 GB RAM (Next build is hungry),
  **runtime** ≈ 2 GB. More disk than you think for product images.
- Docker Engine + Compose plugin (`docker --version` should answer).
- A domain on Cloudflare DNS (any registrar; move DNS to Cloudflare free).
  Subdomains used: `shop.`, `cms.`, and `agent.` (chatbot only).
- Optional: OpenAI-compatible API key (chatbot), PayMongo/Meta/etc. keys
  for the connectors you enabled in the portal.

## 2. Generate your configuration in the portal

In `portal/index.html` choose **Self-hosted**, your features, chatbot
on/off. Download `.env` and (optionally) `config.js`. The `.env` contains
only `CHANGE_ME` placeholders — fill it on your machine:

```bash
cd deploy/self-hosted
cp /path/to/downloaded/.env .env
# generate each secret (repeat per variable, paste the output):
openssl rand -hex 32
chmod 600 .env
```

Fill `POSTGRES_PASSWORD`, `PAYLOAD_SECRET`, `CUSTOMER_SESSION_SECRET`
(and the agent pair + `OPENAI_API_KEY` if the chatbot is on). Set
`SHOP_DOMAIN`/`NEXT_PUBLIC_SERVER_URL`/`CLIENT_URL` to your real
hostnames from §3 — **these must exactly match the public URLs** or
sign-in loops and CORS errors follow (see Troubleshooting).

For the storefront's runtime config, either place the portal's
`config.js` at `client/public/config.js` before building (it ships in
`dist/`), or rely on the `VITE_*` build args already wired in
`docker-compose.yml` from the same `.env` values.

## 3. Create the Cloudflare Tunnel

Two supported modes. **Dashboard mode (recommended):**

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create** →
   name it (e.g. `shop`), choose **Docker** as connector.
2. Copy the connector command/token it shows. On your machine either run
   it directly:

   ```bash
   docker run -d --restart unless-stopped --network host \
     cloudflare/cloudflared tunnel --no-autoupdate run --token <TOKEN>
   ```

   or uncomment-style override in Compose: use the `tunnel` service but
   replace its `command:` with
   `tunnel --no-autoupdate run --token ${CLOUDFLARE_TUNNEL_TOKEN}`
   (store the token in `.env`) and drop `network_mode` concerns by
   keeping `network_mode: host` (Linux).
3. In the tunnel's **Public hostnames**, add routes:
   `shop.YOUR_DOMAIN → http://localhost:8080`,
   `cms.YOUR_DOMAIN → http://localhost:3000`, and if the chatbot is on
   `agent.YOUR_DOMAIN → http://localhost:8002`.
   Dashboard routes create the DNS records for you.

**Config-file mode (no dashboard):** `cloudflared tunnel login`,
`cloudflared tunnel create shop`, copy
[`cloudflared/config.yml.example`](../../deploy/self-hosted/cloudflared/config.yml.example)
to `cloudflared/config.yml` with your tunnel id/credentials, create DNS
with `cloudflared tunnel route dns shop shop.YOUR_DOMAIN` (repeat for
`cms.`, `agent.`), then `docker compose --profile tunnel up -d`
(Linux host networking) or run `cloudflared` on the host with the same
config (macOS/Windows).

> **No domain yet?** `cloudflared tunnel --url http://localhost:8080`
> gives a random `*.trycloudflare.com` URL that changes on every restart.
> Fine for a 10-minute demo; unusable for a real shop (Meta webhooks,
> Google sign-in, and customer bookmarks all need stable URLs).

**Protect the admin page (recommended):** Zero Trust → Access →
Applications → add a self-hosted app for `cms.YOUR_DOMAIN` with path
`/admin`, policy = allow only your email (one-time PIN). Scope it to the
`/admin` path only — putting Access in front of the whole `cms.` hostname
breaks storefront API calls (checkout/search) from visitors' browsers.
Payload's own login remains the real gate; Access is a second lock on the
door page.

## 4. First boot

```bash
cd deploy/self-hosted          # contains docker-compose.yml + your .env
docker compose build           # first build takes a while
docker compose up -d           # add: --profile chatbot  (agent, if enabled)
docker compose logs -f cms     # watch migrations run, then Ctrl-C
```

Then open `https://cms.YOUR_DOMAIN/admin` and create the first owner
account (Payload's first-visit flow). If you skipped the tunnel for a
first local check, the same pages answer on `http://localhost:3000/admin`
and `http://localhost:8080` on the machine itself.

Useful commands: `docker compose ps`, `docker compose logs -f agent`,
`docker compose restart cms`, `docker compose down` (keeps data volumes).

## 5. Connecting providers (all are `.env` values here)

There is no dashboard secret store on your own machine — the filled
`.env` *is* the secret store (`chmod 600`, back it up encrypted, never
commit it). After changing keys: `docker compose up -d` to recreate
affected containers. Provider list (fill only what the portal enabled):

| Key(s) | For |
|---|---|
| `PAYMONGO_SECRET_KEY`, `PAYMONGO_WEBHOOK_SECRET`, `PAYMENTS_MODE=live` | PayMongo — webhook `https://cms.YOUR_DOMAIN/api/webhooks/paymongo` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe — webhook `…/api/webhooks/stripe` |
| `LALAMOVE_APP_KEY/SECRET` (+ sender settings in `cms/.env.example`) | Lalamove — webhook `…/api/webhooks/lalamove` |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email receipts (verify your sending domain in Resend) |
| `GOOGLE_CLIENT_ID` | Google sign-in (allow `https://shop.YOUR_DOMAIN` as JS origin) |
| `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | Messenger/Instagram — full steps in [startup-stack.md §6](startup-stack.md#6-connecting-the-chatbot-platforms), callback `https://cms.YOUR_DOMAIN/api/webhooks/meta` |
| `OPENAI_API_KEY`, `DAILY_AI_BUDGET_USD` | Chatbot model + daily cap (agent container) |
| `VITE_TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET` | Turnstile (site key is a client *build* arg — rebuild `client` after changing) |

## 6. Day to day

- **Chatbot on/off:** set `CHAT_ENABLED` in `.env`, then
  `docker compose --profile chatbot up -d agent` (on) or
  `docker compose stop agent` + set `false` (off), and rebuild the client
  (`docker compose build client && docker compose up -d client`) so the
  widget appears/disappears. Add the `agent.` tunnel route when enabling.
- **Updates:** `git pull` in your checkout, `docker compose build`,
  `docker compose up -d` (CMS entrypoint re-runs idempotent migrations).
  Back up first (§7).
- **Backups:** database — `docker compose exec -T postgres pg_dump -U shop shop | gzip > backup-$(date +%F).sql.gz`
  (schedule with cron; copy off-box). Media — the `cms-media` Docker
  volume (or switch `MEDIA_STORAGE=s3` to R2). Plus the `.env` file and
  the Cloudflare tunnel token/credentials. Test a restore before trusting
  it — restore into a freshly booted stack with
  `gzip -dc backup.sql.gz | docker compose exec -T postgres psql -U shop shop`
  (boot migrations create the schema first; harmless “constraint already
  exists” errors during restore are expected — verify data via the API
  afterwards, as the 2026-12-12 drill did).
- **Teardown:** export orders from admin, `docker compose down -v`
  (**deletes** database + media volumes), remove the tunnel/routes in
  Cloudflare. No cloud bill remains — the tunnel costs nothing.

## 7. Verify

- [ ] `https://shop.YOUR_DOMAIN` loads products; search works (CMS reachable).
- [ ] `https://cms.YOUR_DOMAIN/admin` logs in; a test edit shows on the store.
- [ ] COD test order completes; receipt PDF downloads.
- [ ] Chatbot off: no chat button, `agent` container not running.
      On: ask a shipping question (cited) and a product question; spend
      shows against the daily cap at `https://agent.YOUR_DOMAIN/admin/status`
      (that hostname is public via tunnel — it requires your admin token).
- [ ] Messenger/Instagram test DM answered or handed off (Support inbox).
- [ ] Machine reboot test: containers + tunnel come back on their own
      (`restart: unless-stopped`).

## 8. Security notes

- Nothing is port-forwarded: the tunnel initiates outbound connections
  only. Postgres publishes no ports at all.
- Keep the host patched (Docker Engine updates matter — the CMS container
  is the exposed surface). Strong admin password; optional Access on
  `/admin` (§3).
- `.env` is the crown jewels (DB password, Payload secret, provider
  keys): `chmod 600`, encrypted backup, rotate if leaked. Changing
  `POSTGRES_PASSWORD` after first init does **not** change the database
  password (volume already initialized) — use
  `ALTER USER shop PASSWORD '…'` via `docker compose exec postgres psql`
  or reset the volume (data loss).

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Tunnel hostname shows 502 | Container down or wrong loopback port — `docker compose ps`, tunnel logs (`docker compose logs tunnel` or cloudflared journal), confirm the public-hostname port matches §3 (8080/3000/8002). |
| Admin login loops / “origin not allowed” | `NEXT_PUBLIC_SERVER_URL` / `CLIENT_URL` in `.env` don't match the tunnel hostnames exactly (scheme+nothing else). Fix, `docker compose up -d cms`. |
| Storefront loads, API fails in console (CORS) | Client was built with a different `VITE_CMS_URL` — rebuild: `docker compose build client`. |
| Chat button missing but agent runs | Client built with `CHAT_ENABLED=false` or stale `config.js` — rebuild client; check `https://agent.YOUR_DOMAIN/health`. |
| Meta webhook verification fails | Callback hostname must be the stable tunnel `cms.` hostname; verify token must match `.env` exactly; channel enabled in Payload Store settings. |
| Build OOM/killed on the server | Build on a bigger machine/CI and ship images, add swap, or build with `docker compose build --parallel` off-peak — runtime needs far less than build. |
| Everything down after power cut | Check `docker compose ps`; volumes survive, containers restart — if Postgres is crash-looping, restore from backup (§6). |
| `trycloudflare.com` name won't resolve on your machine | Local DNS lag on a brand-new quick-tunnel hostname. Confirm with `dig @1.1.1.1 <name>`; wait a minute or two, or test with `curl --resolve <name>:443:<ip-from-1.1.1.1> https://<name>/`. Named tunnels on your own domain don't have this problem. |
