variable "prefix" {
  description = "Short resource-name prefix."
  type        = string
  default     = "dionola"
}

variable "environment" {
  description = "Deployment environment suffix."
  type        = string
  default     = "startup"
}

variable "location" {
  description = "Azure region for most resources."
  type        = string
  default     = "southeastasia"
}

variable "static_web_app_location" {
  description = "Static Web Apps region (not every region supports it)."
  type        = string
  default     = "eastasia"
}

variable "cms_image" {
  description = "CMS container image, for example ghcr.io/owner/repo-cms:sha."
  type        = string
  default     = "ghcr.io/dionola/ecommerce-cms:latest"
}

variable "agent_image" {
  description = "Agent container image, for example ghcr.io/owner/repo-agent:sha."
  type        = string
  default     = "ghcr.io/dionola/ecommerce-agent:latest"
}

variable "client_public_url" {
  description = "Public storefront URL. Empty uses the Static Web App hostname."
  type        = string
  default     = ""
}

variable "cms_public_url" {
  description = "Public CMS URL. Set after the first apply, then re-apply."
  type        = string
  default     = "https://cms.example.com"
}

variable "agent_public_url" {
  description = "Public agent URL. Set after the first apply, then re-apply."
  type        = string
  default     = "https://agent.example.com"
}

variable "postgres_version" {
  type    = string
  default = "16"
}

variable "postgres_sku" {
  type    = string
  default = "B_Standard_B1ms"
}

variable "postgres_storage_mb" {
  type    = number
  default = 32768
}

variable "postgres_admin_login" {
  type    = string
  default = "payload"
}

variable "postgres_database" {
  type    = string
  default = "phcommerce"
}

variable "key_vault_allowed_cidrs" {
  description = "Operator/Container Apps egress CIDRs allowed to reach Key Vault. Set before apply."
  type        = list(string)
  default     = []
}

variable "enable_azure_openai" {
  description = "Create an Azure OpenAI account and model deployment. Requires quota/model access."
  type        = bool
  default     = false
}

variable "azure_openai_model" {
  type    = string
  default = "gpt-5-mini"
}

variable "azure_openai_model_version" {
  type    = string
  default = "2025-08-07"
}

variable "azure_openai_deployment" {
  type    = string
  default = "gpt-5-mini"
}

variable "azure_openai_sku" {
  type    = string
  default = "GlobalStandard"
}

variable "enable_content_safety" {
  description = "Create an Azure AI Content Safety F0 resource."
  type        = bool
  default     = true
}

variable "content_safety_sku" {
  type    = string
  default = "F0"
}

# v3 portal feature toggles (see portal/generate.mjs `toAzureTfvars`).
# Chatbot defaults OFF: no agent Container App is created at all.
variable "enable_agent" {
  description = "Deploy the LangGraph agent Container App (chatbot). Off = storefront + CMS only."
  type        = bool
  default     = false
}

variable "enable_messenger" {
  description = "Recorded for the portal checklist; per-channel on/off also lives in Payload Store settings."
  type        = bool
  default     = false
}

variable "enable_instagram" {
  description = "Recorded for the portal checklist; per-channel on/off also lives in Payload Store settings."
  type        = bool
  default     = false
}

variable "payments_mode" {
  description = "CMS PAYMENTS_MODE: mock for learning/demo, live once PayMongo/Stripe keys are set in Key Vault."
  type        = string
  default     = "mock"
}

variable "daily_ai_budget_usd" {
  description = "Hard daily cap for chatbot LLM spend (agent env DAILY_AI_BUDGET_USD)."
  type        = number
  default     = 1
}

variable "tags" {
  type = map(string)
  default = {
    project = "dionola"
    phase   = "azure-startup"
    managed = "terraform"
  }
}
