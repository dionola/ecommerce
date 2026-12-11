terraform {
  required_version = ">= 1.8"

  required_providers {
    neon = {
      source  = "neondatabase/neon"
      version = "0.19.0-beta.5"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}

provider "neon" {
  # NEON_API_KEY environment variable
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

provider "random" {}
