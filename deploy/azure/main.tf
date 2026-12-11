data "azurerm_client_config" "current" {}

locals {
  name         = "${var.prefix}-${var.environment}"
  compact_name = substr(lower(replace(local.name, "-", "")), 0, 24)
  client_url = var.client_public_url != "" ? var.client_public_url : (
    "https://${azurerm_static_web_app.client.default_host_name}"
  )
}

resource "azurerm_resource_group" "main" {
  name     = "rg-${local.name}"
  location = var.location
  tags     = var.tags
}

resource "azurerm_log_analytics_workspace" "main" {
  name                = "log-${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  sku                 = "PerGB2018"
  retention_in_days   = 30
  tags                = var.tags
}

resource "azurerm_container_app_environment" "main" {
  name                       = "cae-${local.name}"
  location                   = azurerm_resource_group.main.location
  resource_group_name        = azurerm_resource_group.main.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  tags                       = var.tags
}

resource "azurerm_storage_account" "main" {
  name                            = local.compact_name
  resource_group_name             = azurerm_resource_group.main.name
  location                        = azurerm_resource_group.main.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  account_kind                    = "StorageV2"
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  tags                            = var.tags
}

resource "azurerm_storage_container" "media" {
  name                  = "media"
  storage_account_name  = azurerm_storage_account.main.name
  container_access_type = "private"
}

resource "azurerm_storage_queue" "webhook" {
  name                 = "webhook"
  storage_account_name = azurerm_storage_account.main.name
}

resource "random_password" "db" {
  length           = 32
  special          = true
  override_special = "!#$%&*()-_=+[]{}<>:?"
}

resource "azurerm_postgresql_flexible_server" "main" {
  name                   = "pg-${local.name}"
  resource_group_name    = azurerm_resource_group.main.name
  location               = azurerm_resource_group.main.location
  version                = var.postgres_version
  administrator_login    = var.postgres_admin_login
  administrator_password = random_password.db.result
  sku_name               = var.postgres_sku
  storage_mb             = var.postgres_storage_mb
  backup_retention_days  = 7

  public_network_access_enabled = true
  tags                          = var.tags
}

resource "azurerm_postgresql_flexible_server_firewall_rule" "azure_services" {
  name             = "AllowAzureServices"
  server_id        = azurerm_postgresql_flexible_server.main.id
  start_ip_address = "0.0.0.0"
  end_ip_address   = "0.0.0.0"
}

resource "azurerm_postgresql_flexible_server_configuration" "extensions" {
  name      = "azure.extensions"
  server_id = azurerm_postgresql_flexible_server.main.id
  value     = "vector,pg_trgm"
}

resource "azurerm_postgresql_flexible_server_database" "main" {
  name      = var.postgres_database
  server_id = azurerm_postgresql_flexible_server.main.id
  charset   = "UTF8"
  collation = "en_US.utf8"
}

resource "azurerm_key_vault" "main" {
  name                       = substr("kv-${local.compact_name}", 0, 24)
  location                   = azurerm_resource_group.main.location
  resource_group_name        = azurerm_resource_group.main.name
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  soft_delete_retention_days = 7
  purge_protection_enabled   = false
  rbac_authorization_enabled = true
  network_acls {
    default_action = "Deny"
    bypass         = "AzureServices"
    ip_rules       = var.key_vault_allowed_cidrs
  }
  tags = var.tags
}

resource "azurerm_role_assignment" "kv_deployer" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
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
  database_url = "postgresql://${var.postgres_admin_login}:${urlencode(random_password.db.result)}@${azurerm_postgresql_flexible_server.main.fqdn}:5432/${var.postgres_database}?sslmode=require"
}

resource "azurerm_key_vault_secret" "database_url" {
  name         = "database-url"
  value        = local.database_url
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "payload_secret" {
  name         = "payload-secret"
  value        = random_password.payload.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "customer_session_secret" {
  name         = "customer-session-secret"
  value        = random_password.session.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "admin_token" {
  name         = "admin-token"
  value        = random_password.admin.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "agent_service_token" {
  name         = "agent-service-token"
  value        = random_password.service.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "agent_identity_secret" {
  name         = "agent-identity-secret"
  value        = random_password.identity.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "turnstile_secret" {
  name         = "turnstile-secret"
  value        = random_password.turnstile.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "eval_debug_token" {
  name         = "eval-debug-token"
  value        = random_password.eval.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "jobs_secret" {
  name         = "jobs-secret"
  value        = random_password.jobs.result
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "storage_connection" {
  name         = "storage-connection"
  value        = azurerm_storage_account.main.primary_connection_string
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_cognitive_account" "content_safety" {
  count                 = var.enable_content_safety ? 1 : 0
  name                  = "${local.name}-cs"
  location              = azurerm_resource_group.main.location
  resource_group_name   = azurerm_resource_group.main.name
  kind                  = "ContentSafety"
  sku_name              = var.content_safety_sku
  custom_subdomain_name = "${local.name}-cs"
  tags                  = var.tags
}

resource "azurerm_cognitive_account" "openai" {
  count                 = var.enable_azure_openai ? 1 : 0
  name                  = "${local.name}-openai"
  location              = azurerm_resource_group.main.location
  resource_group_name   = azurerm_resource_group.main.name
  kind                  = "OpenAI"
  sku_name              = "S0"
  custom_subdomain_name = "${local.name}-openai"
  tags                  = var.tags
}

resource "azurerm_cognitive_deployment" "openai" {
  count                = var.enable_azure_openai ? 1 : 0
  name                 = var.azure_openai_deployment
  cognitive_account_id = azurerm_cognitive_account.openai[0].id

  model {
    format  = "OpenAI"
    name    = var.azure_openai_model
    version = var.azure_openai_model_version
  }

  sku {
    name = var.azure_openai_sku
  }
}

resource "azurerm_key_vault_secret" "content_safety_key" {
  name         = "content-safety-key"
  value        = try(azurerm_cognitive_account.content_safety[0].primary_access_key, "unused")
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_key_vault_secret" "azure_openai_key" {
  name         = "azure-openai-key"
  value        = try(azurerm_cognitive_account.openai[0].primary_access_key, "unused")
  key_vault_id = azurerm_key_vault.main.id
  depends_on   = [azurerm_role_assignment.kv_deployer]
}

resource "azurerm_user_assigned_identity" "apps" {
  name                = "id-${local.name}"
  location            = azurerm_resource_group.main.location
  resource_group_name = azurerm_resource_group.main.name
  tags                = var.tags
}

resource "azurerm_role_assignment" "kv_apps" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.apps.principal_id
}

resource "azurerm_static_web_app" "client" {
  name                = "swa-${local.name}"
  resource_group_name = azurerm_resource_group.main.name
  location            = var.static_web_app_location
  sku_tier            = "Free"
  sku_size            = "Free"
  tags                = var.tags
}

resource "azurerm_container_app" "cms" {
  name                         = "cms-${local.name}"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  tags                         = var.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.apps.id]
  }

  secret {
    name                = "database-url"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.database_url.versionless_id
  }
  secret {
    name                = "payload-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.payload_secret.versionless_id
  }
  secret {
    name                = "customer-session-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.customer_session_secret.versionless_id
  }
  secret {
    name                = "agent-service-token"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.agent_service_token.versionless_id
  }
  secret {
    name                = "agent-identity-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.agent_identity_secret.versionless_id
  }
  secret {
    name                = "jobs-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.jobs_secret.versionless_id
  }
  secret {
    name                = "storage-connection"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.storage_connection.versionless_id
  }

  template {
    min_replicas = 0
    max_replicas = 1

    container {
      name   = "cms"
      image  = var.cms_image
      cpu    = 1
      memory = "2Gi"

      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name        = "PAYLOAD_SECRET"
        secret_name = "payload-secret"
      }
      env {
        name        = "CUSTOMER_SESSION_SECRET"
        secret_name = "customer-session-secret"
      }
      env {
        name        = "AGENT_SERVICE_TOKEN"
        secret_name = "agent-service-token"
      }
      env {
        name        = "AGENT_IDENTITY_SECRET"
        secret_name = "agent-identity-secret"
      }
      env {
        name        = "JOBS_SECRET"
        secret_name = "jobs-secret"
      }
      env {
        name        = "AZURE_STORAGE_CONNECTION_STRING"
        secret_name = "storage-connection"
      }
      env {
        name  = "AZURE_STORAGE_ACCOUNT"
        value = azurerm_storage_account.main.name
      }
      env {
        name  = "AZURE_STORAGE_BASE_URL"
        value = "https://${azurerm_storage_account.main.name}.blob.core.windows.net"
      }
      env {
        name  = "AZURE_STORAGE_CONTAINER"
        value = "media"
      }
      env {
        name  = "AZURE_STORAGE_QUEUE_NAME"
        value = "webhook"
      }
      env {
        name  = "MEDIA_STORAGE"
        value = "azure"
      }
      env {
        name  = "NEXT_PUBLIC_SERVER_URL"
        value = var.cms_public_url
      }
      env {
        name  = "CLIENT_URL"
        value = local.client_url
      }
      env {
        name  = "AGENT_URL"
        value = var.enable_agent ? var.agent_public_url : ""
      }
      env {
        name  = "CHAT_ENABLED"
        value = var.enable_agent ? "true" : "false"
      }
      env {
        name  = "PAYMENTS_MODE"
        value = var.payments_mode
      }
      env {
        name  = "EMBEDDING_PROVIDER"
        value = "local"
      }
      env {
        name  = "APP_ENV"
        value = "azure"
      }

      liveness_probe {
        transport               = "HTTP"
        path                    = "/api/health"
        port                    = 3000
        initial_delay           = 30
        interval_seconds        = 15
        failure_count_threshold = 3
      }
      readiness_probe {
        transport               = "HTTP"
        path                    = "/api/health"
        port                    = 3000
        interval_seconds        = 15
        failure_count_threshold = 3
      }
    }
  }

  ingress {
    external_enabled           = true
    target_port                = 3000
    transport                  = "auto"
    allow_insecure_connections = false
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  depends_on = [azurerm_role_assignment.kv_apps]
}

resource "azurerm_container_app" "agent" {
  count                        = var.enable_agent ? 1 : 0
  name                         = "agent-${local.name}"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  tags                         = var.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.apps.id]
  }

  secret {
    name                = "database-url"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.database_url.versionless_id
  }
  secret {
    name                = "admin-token"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.admin_token.versionless_id
  }
  secret {
    name                = "agent-service-token"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.agent_service_token.versionless_id
  }
  secret {
    name                = "agent-identity-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.agent_identity_secret.versionless_id
  }
  secret {
    name                = "turnstile-secret"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.turnstile_secret.versionless_id
  }
  secret {
    name                = "eval-debug-token"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.eval_debug_token.versionless_id
  }
  secret {
    name                = "content-safety-key"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.content_safety_key.versionless_id
  }
  secret {
    name                = "azure-openai-key"
    identity            = azurerm_user_assigned_identity.apps.id
    key_vault_secret_id = azurerm_key_vault_secret.azure_openai_key.versionless_id
  }

  template {
    min_replicas = 0
    max_replicas = 1

    container {
      name   = "agent"
      image  = var.agent_image
      cpu    = 1
      memory = "2Gi"

      env {
        name  = "PORT"
        value = "8080"
      }
      env {
        name  = "APP_ENV"
        value = "azure"
      }
      env {
        name  = "APP_VERSION"
        value = "0.3.0"
      }
      env {
        name  = "USE_MOCK_LLM"
        value = var.enable_azure_openai ? "false" : "true"
      }
      env {
        name  = "LLM_PROVIDER"
        value = "azure"
      }
      env {
        name  = "AZURE_OPENAI_ENDPOINT"
        value = try(azurerm_cognitive_account.openai[0].endpoint, "")
      }
      env {
        name  = "AZURE_OPENAI_DEPLOYMENT"
        value = var.azure_openai_deployment
      }
      env {
        name        = "AZURE_OPENAI_API_KEY"
        secret_name = "azure-openai-key"
      }
      env {
        name  = "SAFETY_PROVIDER"
        value = var.enable_content_safety ? "azure" : "none"
      }
      env {
        name  = "AZURE_CONTENT_SAFETY_ENDPOINT"
        value = try(azurerm_cognitive_account.content_safety[0].endpoint, "")
      }
      env {
        name        = "AZURE_CONTENT_SAFETY_KEY"
        secret_name = "content-safety-key"
      }
      env {
        name  = "AZURE_CONTENT_SAFETY_THRESHOLD"
        value = "4"
      }
      env {
        name  = "CMS_URL"
        value = "https://${azurerm_container_app.cms.latest_revision_fqdn}"
      }
      env {
        name  = "CLIENT_URL"
        value = local.client_url
      }
      env {
        name        = "CHECKPOINT_DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name        = "ABUSE_DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name        = "ADMIN_TOKEN"
        secret_name = "admin-token"
      }
      env {
        name        = "AGENT_SERVICE_TOKEN"
        secret_name = "agent-service-token"
      }
      env {
        name        = "AGENT_IDENTITY_SECRET"
        secret_name = "agent-identity-secret"
      }
      env {
        name        = "TURNSTILE_SECRET"
        secret_name = "turnstile-secret"
      }
      env {
        name        = "EVAL_DEBUG_TOKEN"
        secret_name = "eval-debug-token"
      }
      env {
        name  = "DAILY_AI_BUDGET_USD"
        value = tostring(var.daily_ai_budget_usd)
      }
      env {
        name  = "CHAT_ENABLED"
        value = "true"
      }

      liveness_probe {
        transport               = "HTTP"
        path                    = "/health"
        port                    = 8080
        initial_delay           = 15
        interval_seconds        = 15
        failure_count_threshold = 3
      }
      readiness_probe {
        transport               = "HTTP"
        path                    = "/health"
        port                    = 8080
        interval_seconds        = 15
        failure_count_threshold = 3
      }
    }
  }

  ingress {
    external_enabled           = true
    target_port                = 8080
    transport                  = "auto"
    allow_insecure_connections = false
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  depends_on = [azurerm_role_assignment.kv_apps]
}
