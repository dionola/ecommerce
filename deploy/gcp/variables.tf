variable "project_id" {
  description = "Google Cloud project id."
  type        = string
}

variable "region" {
  description = "Cloud Run / Cloud SQL / Artifact Registry region."
  type        = string
  default     = "asia-southeast1"
}

variable "prefix" {
  type    = string
  default = "dionola"
}

variable "environment" {
  type    = string
  default = "startup"
}

variable "artifact_repository" {
  type    = string
  default = "dionola"
}

variable "image_tag" {
  type    = string
  default = "latest"
}

variable "cms_image" {
  description = "Optional full CMS image override."
  type        = string
  default     = ""
}

variable "agent_image" {
  description = "Optional full agent image override."
  type        = string
  default     = ""
}

variable "client_public_url" {
  description = "Firebase Hosting URL. Set after the first deploy, then re-apply."
  type        = string
  default     = "https://example.web.app"
}

variable "cms_public_url" {
  description = "Public CMS URL. Empty uses the Cloud Run URI in outputs."
  type        = string
  default     = ""
}

variable "agent_public_url" {
  description = "Public agent URL. Set after the first apply, then re-apply."
  type        = string
  default     = "https://agent.example.com"
}

variable "database_version" {
  type    = string
  default = "POSTGRES_16"
}

variable "database_tier" {
  type    = string
  default = "db-f1-micro"
}

variable "database_name" {
  type    = string
  default = "phcommerce"
}

variable "database_user" {
  type    = string
  default = "payload"
}

variable "vertex_model" {
  type    = string
  default = "google/gemini-3.5-flash-lite"
}

variable "enable_model_armor" {
  type    = bool
  default = true
}

variable "model_armor_location" {
  type    = string
  default = "asia-southeast1"
}

variable "tags" {
  type = map(string)
  default = {
    project = "dionola"
    phase   = "gcp-startup"
    managed = "terraform"
  }
}
