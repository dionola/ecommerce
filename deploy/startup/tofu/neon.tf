# Neon Postgres (pgvector + pg_trgm are enabled by the Payload migrations /
# neon.sql at first boot). The connection URI (contains the password) is
# deliberately NOT stored in OpenTofu state: the deploy workflow fetches it
# from the Neon API with the owner's NEON_API_KEY secret at deploy time
# (see deploy/startup/scripts/neon-connection-uri.sh).

resource "neon_project" "shop" {
  name       = var.shop_name
  region_id  = var.neon_region_id
  pg_version = 17

  primary_compute = {
    autoscaling_limit_min_cu = 0.25
    autoscaling_limit_max_cu = 1
    suspend_timeout_seconds  = 300
  }
}

resource "neon_role" "app" {
  project_id = neon_project.shop.id
  branch_id  = neon_project.shop.branch.id
  name       = "shop_app"
}
