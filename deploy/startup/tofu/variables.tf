variable "shop_name" {
  type        = string
  description = "Shop slug used for resource names, e.g. \"my-shop\" (from the portal's shop-config.json)."
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*$", var.shop_name))
    error_message = "shop_name must be lowercase letters, digits, and hyphens."
  }
}

variable "cloudflare_account_id" {
  type        = string
  description = "Cloudflare account ID (dashboard: Workers & Pages > Account ID)."
  sensitive   = true
}

variable "cloudflare_api_token" {
  type        = string
  description = "Cloudflare API token with Pages, R2, and Turnstile write permissions. Prefer the CLOUDFLARE_API_TOKEN env var in CI and leave this unset there."
  sensitive   = true
  default     = null
}

variable "neon_region_id" {
  type        = string
  default     = "aws-ap-southeast-1"
  description = "Neon region closest to the shop's customers."
}

variable "chatbot_enabled" {
  type        = bool
  default     = false
  description = "Deploy the LangGraph agent Fly app and enable the storefront chat widget. The portal's master chatbot toggle."
}

variable "meta_messenger" {
  type        = bool
  default     = false
  description = "Messenger channel selected (only meaningful with chatbot_enabled)."
}

variable "meta_instagram" {
  type        = bool
  default     = false
  description = "Instagram DM channel selected (only meaningful with chatbot_enabled)."
}

variable "turnstile_enabled" {
  type        = bool
  default     = false
  description = "Create a Cloudflare Turnstile widget for the web chat widget."
}

variable "daily_ai_budget_usd" {
  type        = number
  default     = 1
  description = "Hard daily AI spend cap passed to the agent (USD). The agent rests when reached; the shop keeps working."
}

variable "custom_domain" {
  type        = string
  default     = ""
  description = "Optional custom storefront domain. Empty uses the *.pages.dev subdomain."
}

locals {
  cms_app        = "${var.shop_name}-cms"
  agent_app      = var.chatbot_enabled ? "${var.shop_name}-agent" : null
  client_project = "${var.shop_name}-client"
  media_bucket   = "${var.shop_name}-media"
  client_url     = var.custom_domain != "" ? "https://${var.custom_domain}" : "https://${var.shop_name}-client.pages.dev"
  turnstile_domains = distinct(compact([
    var.custom_domain,
    "${var.shop_name}-client.pages.dev",
  ]))
}
