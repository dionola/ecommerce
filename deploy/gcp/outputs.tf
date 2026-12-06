output "cms_url" {
  value = google_cloud_run_v2_service.cms.uri
}

output "agent_url" {
  value = google_cloud_run_v2_service.agent.uri
}

output "artifact_registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${var.artifact_repository}"
}

output "database_connection_name" {
  value = google_sql_database_instance.main.connection_name
}

output "database_name" {
  value = google_sql_database.main.name
}

output "media_bucket" {
  value = google_storage_bucket.media.name
}

output "pubsub_topic" {
  value = google_pubsub_topic.webhook.name
}

output "pubsub_subscription" {
  value = google_pubsub_subscription.webhook.name
}

output "model_armor_template" {
  value = try(google_model_armor_template.main[0].name, "")
}

output "runtime_service_account" {
  value = google_service_account.runtime.email
}
