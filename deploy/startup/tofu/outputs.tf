output "shop_name" {
  value = var.shop_name
}

output "client_url" {
  value = local.client_url
}

output "pages_project" {
  value = cloudflare_pages_project.client.name
}

output "pages_subdomain" {
  value = cloudflare_pages_project.client.subdomain
}

output "media_bucket" {
  value = cloudflare_r2_bucket.media.name
}

output "neon_project_id" {
  value = neon_project.shop.id
}

output "neon_branch_id" {
  value = neon_project.shop.branch.id
}

output "neon_database_name" {
  value = neon_project.shop.database_name
}

output "neon_database_user" {
  value = neon_project.shop.database_user
}

output "neon_app_role" {
  value = neon_role.app.name
}

# Pooled hostname only (no password). The deploy workflow fetches the full
# pooled connection URI from the Neon API; see neon.tf header comment.
output "neon_host_pooler" {
  value = neon_project.shop.primary_compute.host_pooler
}

output "fly_cms_app" {
  value = local.cms_app
}

output "fly_agent_app" {
  value = local.agent_app
}

output "chatbot_enabled" {
  value = var.chatbot_enabled
}

output "daily_ai_budget_usd" {
  value = var.daily_ai_budget_usd
}

output "turnstile_site_key" {
  value = var.turnstile_enabled && var.chatbot_enabled ? cloudflare_turnstile_widget.chat[0].sitekey : null
}
