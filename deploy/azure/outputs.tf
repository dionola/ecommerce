output "resource_group" {
  value = azurerm_resource_group.main.name
}

output "cms_url" {
  value = "https://${azurerm_container_app.cms.latest_revision_fqdn}"
}

output "agent_url" {
  # try() keeps this valid when enable_agent=false (count = 0, no [0] instance).
  value = try("https://${azurerm_container_app.agent[0].latest_revision_fqdn}", "")
}

output "client_default_hostname" {
  value = azurerm_static_web_app.client.default_host_name
}

output "static_web_app_api_key" {
  value     = azurerm_static_web_app.client.api_key
  sensitive = true
}

output "database_fqdn" {
  value = azurerm_postgresql_flexible_server.main.fqdn
}

output "database_name" {
  value = azurerm_postgresql_flexible_server_database.main.name
}

output "key_vault_uri" {
  value = azurerm_key_vault.main.vault_uri
}

output "storage_account" {
  value = azurerm_storage_account.main.name
}

output "content_safety_endpoint" {
  value = try(azurerm_cognitive_account.content_safety[0].endpoint, "")
}

output "azure_openai_endpoint" {
  value = try(azurerm_cognitive_account.openai[0].endpoint, "")
}
