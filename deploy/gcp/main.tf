locals {
  name         = "${var.prefix}-${var.environment}"
  registry     = "${var.region}-docker.pkg.dev/${var.project_id}/${var.artifact_repository}"
  cms_image    = var.cms_image != "" ? var.cms_image : "${local.registry}/cms:${var.image_tag}"
  agent_image  = var.agent_image != "" ? var.agent_image : "${local.registry}/agent:${var.image_tag}"
  cms_url      = var.cms_public_url != "" ? var.cms_public_url : "https://cms.example.com"
  agent_url    = var.agent_public_url != "" ? var.agent_public_url : "https://agent.example.com"
  database_url = "postgresql://${var.database_user}:${urlencode(random_password.db.result)}@localhost/${var.database_name}?host=/cloudsql/${google_sql_database_instance.main.connection_name}"
}

resource "google_project_service" "services" {
  for_each = toset([
    "run.googleapis.com",
    "sqladmin.googleapis.com",
    "storage.googleapis.com",
    "pubsub.googleapis.com",
    "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com",
    "aiplatform.googleapis.com",
    "modelarmor.googleapis.com",
    "iam.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "main" {
  location      = var.region
  repository_id = var.artifact_repository
  format        = "DOCKER"
  description   = "dionola CMS and agent images"
  labels        = var.tags
  depends_on    = [google_project_service.services]
}

resource "google_service_account" "runtime" {
  account_id   = substr("${var.prefix}-run", 0, 30)
  display_name = "dionola Cloud Run runtime"
}

resource "google_project_iam_member" "runtime_roles" {
  for_each = toset([
    "roles/cloudsql.client",
    "roles/secretmanager.secretAccessor",
    "roles/aiplatform.user",
    "roles/logging.logWriter",
    "roles/monitoring.metricWriter",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_project_iam_member" "runtime_model_armor" {
  count   = var.enable_model_armor ? 1 : 0
  project = var.project_id
  role    = "roles/modelarmor.user"
  member  = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_sql_database_instance" "main" {
  name                = "dionola-pg"
  region              = var.region
  database_version    = var.database_version
  deletion_protection = false

  settings {
    tier = var.database_tier
    ip_configuration {
      ipv4_enabled = false
    }
    backup_configuration {
      enabled = true
    }
  }

  depends_on = [google_project_service.services]
}

resource "google_sql_database" "main" {
  name     = var.database_name
  instance = google_sql_database_instance.main.name
}

resource "random_password" "db" {
  length           = 32
  special          = true
  override_special = "!#$%&*()-_=+[]{}<>:?"
}

resource "google_sql_user" "main" {
  name     = var.database_user
  instance = google_sql_database_instance.main.name
  password = random_password.db.result
}

resource "random_password" "payload" {
  length  = 48
  special = true
}

resource "random_password" "session" {
  length  = 48
  special = true
}

resource "random_password" "admin" {
  length  = 40
  special = true
}

resource "random_password" "service" {
  length  = 48
  special = true
}

resource "random_password" "identity" {
  length  = 48
  special = true
}

resource "random_password" "turnstile" {
  length  = 32
  special = false
}

resource "random_password" "eval" {
  length  = 32
  special = false
}

resource "random_password" "jobs" {
  length  = 32
  special = true
}

locals {
  secrets = {
    database-url          = local.database_url
    payload-secret        = random_password.payload.result
    customer-session      = random_password.session.result
    admin-token           = random_password.admin.result
    agent-service-token   = random_password.service.result
    agent-identity-secret = random_password.identity.result
    turnstile-secret      = random_password.turnstile.result
    eval-debug-token      = random_password.eval.result
    jobs-secret           = random_password.jobs.result
  }
}

resource "google_secret_manager_secret" "app" {
  for_each  = local.secrets
  secret_id = each.key
  replication {
    auto {}
  }
  depends_on = [google_project_service.services]
}

resource "google_secret_manager_secret_version" "app" {
  for_each    = local.secrets
  secret      = google_secret_manager_secret.app[each.key].id
  secret_data = each.value
}

resource "google_secret_manager_secret_iam_member" "runtime" {
  for_each  = local.secrets
  secret_id = google_secret_manager_secret.app[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_storage_bucket" "media" {
  name                        = "${var.project_id}-dionola-media"
  location                    = var.region
  force_destroy               = true
  uniform_bucket_level_access = true
  labels                      = var.tags

  cors {
    origin          = [var.client_public_url]
    method          = ["GET", "HEAD", "PUT", "POST"]
    response_header = ["*"]
    max_age_seconds = 3600
  }

  depends_on = [google_project_service.services]
}

resource "google_storage_bucket_iam_member" "runtime_media" {
  bucket = google_storage_bucket.media.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_pubsub_topic" "webhook" {
  name       = "webhook"
  labels     = var.tags
  depends_on = [google_project_service.services]
}

resource "google_pubsub_subscription" "webhook" {
  name                       = "webhook"
  topic                      = google_pubsub_topic.webhook.name
  ack_deadline_seconds       = 120
  message_retention_duration = "604800s"
}

resource "google_pubsub_topic_iam_member" "runtime_publisher" {
  topic  = google_pubsub_topic.webhook.name
  role   = "roles/pubsub.publisher"
  member = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_pubsub_subscription_iam_member" "runtime_subscriber" {
  subscription = google_pubsub_subscription.webhook.name
  role         = "roles/pubsub.subscriber"
  member       = "serviceAccount:${google_service_account.runtime.email}"
}

resource "google_model_armor_template" "main" {
  count       = var.enable_model_armor ? 1 : 0
  project     = var.project_id
  location    = var.model_armor_location
  template_id = "dionola-agent"

  filter_config {
    rai_settings {
      rai_filters {
        filter_type      = "HATE_SPEECH"
        confidence_level = "MEDIUM_AND_ABOVE"
      }
      rai_filters {
        filter_type      = "HARASSMENT"
        confidence_level = "MEDIUM_AND_ABOVE"
      }
      rai_filters {
        filter_type      = "DANGEROUS"
        confidence_level = "MEDIUM_AND_ABOVE"
      }
      rai_filters {
        filter_type      = "SEXUALLY_EXPLICIT"
        confidence_level = "MEDIUM_AND_ABOVE"
      }
    }
    sdp_settings {
      basic_config {
        filter_enforcement = "ENABLED"
      }
    }
    pi_and_jailbreak_filter_settings {
      filter_enforcement = "ENABLED"
      confidence_level   = "HIGH"
    }
    malicious_uri_filter_settings {
      filter_enforcement = "ENABLED"
    }
  }

  template_metadata {
    enforcement_type = "INSPECT_AND_BLOCK"
    multi_language_detection {
      enable_multi_language_detection = true
    }
  }

  depends_on = [google_project_service.services]
}

resource "google_cloud_run_v2_service" "cms" {
  name                = "dionola-cms"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  labels              = var.tags
  client              = "terraform"

  template {
    service_account = google_service_account.runtime.email

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.main.connection_name]
      }
    }

    containers {
      image = local.cms_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "2Gi"
        }
      }

      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["database-url"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "PAYLOAD_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["payload-secret"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "CUSTOMER_SESSION_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["customer-session"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "AGENT_SERVICE_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["agent-service-token"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "AGENT_IDENTITY_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["agent-identity-secret"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "JOBS_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["jobs-secret"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name  = "MEDIA_STORAGE"
        value = "gcs"
      }
      env {
        name  = "GCS_BUCKET"
        value = google_storage_bucket.media.name
      }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "PUBSUB_TOPIC"
        value = google_pubsub_topic.webhook.name
      }
      env {
        name  = "PUBSUB_SUBSCRIPTION"
        value = google_pubsub_subscription.webhook.name
      }
      env {
        name  = "NEXT_PUBLIC_SERVER_URL"
        value = local.cms_url
      }
      env {
        name  = "CLIENT_URL"
        value = var.client_public_url
      }
      env {
        name  = "AGENT_URL"
        value = local.agent_url
      }
      env {
        name  = "PAYMENTS_MODE"
        value = "mock"
      }
      env {
        name  = "EMBEDDING_PROVIDER"
        value = "local"
      }
      env {
        name  = "APP_ENV"
        value = "gcp"
      }

      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }

      startup_probe {
        http_get {
          path = "/api/health"
          port = 3000
        }
        initial_delay_seconds = 20
        period_seconds        = 10
        failure_threshold     = 6
      }
      liveness_probe {
        http_get {
          path = "/api/health"
          port = 3000
        }
        period_seconds    = 15
        failure_threshold = 3
      }
    }
  }

  depends_on = [
    google_project_service.services,
    google_secret_manager_secret_version.app,
    google_sql_database.main,
  ]
}

resource "google_cloud_run_v2_service" "agent" {
  name                = "dionola-agent"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  labels              = var.tags
  client              = "terraform"

  template {
    service_account = google_service_account.runtime.email

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    volumes {
      name = "cloudsql"
      cloud_sql_instance {
        instances = [google_sql_database_instance.main.connection_name]
      }
    }

    containers {
      image = local.agent_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "2Gi"
        }
      }

      env {
        name  = "PORT"
        value = "8080"
      }
      env {
        name  = "APP_ENV"
        value = "gcp"
      }
      env {
        name  = "APP_VERSION"
        value = "0.3.0"
      }
      env {
        name  = "USE_MOCK_LLM"
        value = "false"
      }
      env {
        name  = "LLM_PROVIDER"
        value = "vertex"
      }
      env {
        name  = "VERTEX_PROJECT"
        value = var.project_id
      }
      env {
        name  = "VERTEX_LOCATION"
        value = var.region
      }
      env {
        name  = "VERTEX_MODEL"
        value = var.vertex_model
      }
      env {
        name  = "SAFETY_PROVIDER"
        value = var.enable_model_armor ? "vertex" : "none"
      }
      env {
        name  = "MODEL_ARMOR_LOCATION"
        value = var.model_armor_location
      }
      env {
        name  = "MODEL_ARMOR_TEMPLATE"
        value = try(google_model_armor_template.main[0].name, "")
      }
      env {
        name  = "CMS_URL"
        value = google_cloud_run_v2_service.cms.uri
      }
      env {
        name  = "CLIENT_URL"
        value = var.client_public_url
      }
      env {
        name = "CHECKPOINT_DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["database-url"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "ABUSE_DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["database-url"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "ADMIN_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["admin-token"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "AGENT_SERVICE_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["agent-service-token"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "AGENT_IDENTITY_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["agent-identity-secret"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "TURNSTILE_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["turnstile-secret"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "EVAL_DEBUG_TOKEN"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.app["eval-debug-token"].secret_id
            version = "latest"
          }
        }
      }
      env {
        name  = "DAILY_AI_BUDGET_USD"
        value = "1"
      }

      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }

      startup_probe {
        http_get {
          path = "/health"
          port = 8080
        }
        initial_delay_seconds = 10
        period_seconds        = 10
        failure_threshold     = 6
      }
      liveness_probe {
        http_get {
          path = "/health"
          port = 8080
        }
        period_seconds    = 15
        failure_threshold = 3
      }
    }
  }

  depends_on = [
    google_project_service.services,
    google_secret_manager_secret_version.app,
    google_cloud_run_v2_service.cms,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "cms_public" {
  name     = google_cloud_run_v2_service.cms.name
  location = google_cloud_run_v2_service.cms.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "agent_public" {
  name     = google_cloud_run_v2_service.agent.name
  location = google_cloud_run_v2_service.agent.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
