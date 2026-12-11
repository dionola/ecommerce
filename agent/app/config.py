from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    cms_url: str = "http://localhost:3000"
    client_url: str = "http://localhost:5173"
    aws_region: str = "ap-southeast-1"
    use_mock_llm: bool = True
    # v3 IaC: false when the shop disabled the chatbot feature. The agent
    # service normally is not deployed at all in that case; this is the
    # belt-and-braces gate if it ever is. Unset/true keeps legacy behaviour.
    chat_enabled: bool = True
    llm_provider: str = "bedrock"
    llm_fallback_provider: str = ""
    llm_timeout_seconds: float = 20.0
    llm_max_attempts: int = 3
    llm_retry_base_seconds: float = 0.25
    llm_retry_max_seconds: float = 2.0
    bedrock_model_id: str = ""
    azure_openai_endpoint: str = ""
    azure_openai_api_key: str = ""
    azure_openai_deployment: str = ""
    vertex_project: str = ""
    vertex_location: str = "asia-southeast1"
    vertex_model: str = "google/gemini-3.5-flash-lite"
    vertex_access_token: str = ""
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-5-mini"
    app_env: str = "local"
    app_version: str = "0.3.0"
    langfuse_public_key: str = ""
    langfuse_secret_key: str = ""
    langfuse_host: str = "https://cloud.langfuse.com"
    otel_exporter_otlp_endpoint: str = ""
    otel_traces_sample_rate: float = 1.0
    sentry_dsn: str = ""
    sentry_traces_sample_rate: float = 0.1
    request_timeout_seconds: float = 12.0
    max_message_length: int = 2000
    agent_service_token: str = ""
    agent_identity_secret: str = ""
    checkpoint_database_url: str = ""
    max_turns: int = 12
    max_tokens_per_thread: int = 20000
    max_tool_rounds: int = 6
    abuse_database_url: str = ""
    rate_limit_ip_per_minute: int = 20
    rate_limit_session_per_minute: int = 10
    daily_ai_budget_usd: float = 1.0
    input_usd_per_million: float = 0.10
    output_usd_per_million: float = 0.50
    usd_to_php: float = 58.0
    admin_token: str = ""
    eval_debug_token: str = ""
    turnstile_secret: str = ""
    safety_provider: str = "none"
    safety_region: str = ""
    bedrock_guardrail_id: str = ""
    bedrock_guardrail_version: str = "DRAFT"
    azure_content_safety_endpoint: str = ""
    azure_content_safety_key: str = ""
    azure_content_safety_threshold: int = 4
    model_armor_template: str = ""
    model_armor_location: str = "asia-southeast1"


settings = Settings()
