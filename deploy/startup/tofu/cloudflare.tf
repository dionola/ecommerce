# Cloudflare Pages project for the static storefront. Builds are deployed
# by the GitHub Actions workflow (`wrangler pages deploy`); this resource
# owns the project identity (name/subdomain) as code.
resource "cloudflare_pages_project" "client" {
  account_id        = var.cloudflare_account_id
  name              = local.client_project
  production_branch = "main"
}

# Product media (Payload S3 adapter pointed at R2).
resource "cloudflare_r2_bucket" "media" {
  account_id    = var.cloudflare_account_id
  name          = local.media_bucket
  location      = "apac"
  storage_class = "Standard"
}

# Optional bot protection for the web chatbot widget. Only created when the
# portal's Turnstile toggle is on; the site key goes into the storefront
# config.js, the secret key into the agent's Fly secrets.
resource "cloudflare_turnstile_widget" "chat" {
  count = var.turnstile_enabled && var.chatbot_enabled ? 1 : 0

  account_id = var.cloudflare_account_id
  name       = "${var.shop_name} chat"
  domains    = local.turnstile_domains
  mode       = "managed"
}
