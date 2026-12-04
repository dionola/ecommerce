from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    cms_url: str = "http://localhost:3000"
    client_url: str = "http://localhost:5174"
    bedrock_model_id: str = ""
    aws_region: str = "ap-southeast-1"
    use_mock_llm: bool = True
    langfuse_public_key: str = ""
    langfuse_secret_key: str = ""
    langfuse_host: str = "https://cloud.langfuse.com"
    request_timeout_seconds: float = 12.0
    max_message_length: int = 2000


settings = Settings()
