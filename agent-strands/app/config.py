from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    cms_url: str = "https://cms.example.com"
    client_url: str = "https://shop.example.com"
    aws_region: str = "ap-southeast-1"
    region_name: str = "ap-southeast-1"
    bedrock_model_id: str = ""
    bedrock_guardrail_id: str = ""
    bedrock_guardrail_version: str = "DRAFT"
    agent_service_token: str = ""
    agent_identity_secret: str = ""
    use_mock_agent: bool = False
    max_history_turns: int = 10
    chat_enabled: bool = True
    # Meta SQS consumer (app/meta_consumer.py) talks to Payload over REST
    # as an admin user; credentials come from SSM parameters via CDK.
    payload_admin_email: str = ""
    payload_admin_password: str = ""
    meta_page_access_token: str = ""
    meta_graph_base: str = "https://graph.facebook.com"
    meta_graph_version: str = "v27.0"


def _bool(name: str, default: bool = False) -> bool:
    return os.environ.get(name, str(default)).lower() in ("1", "true", "yes")


def load_settings() -> Settings:
    region = os.environ.get("AWS_REGION", "ap-southeast-1")
    return Settings(
        cms_url=os.environ.get("CMS_URL", "https://cms.example.com"),
        client_url=os.environ.get("CLIENT_URL", "https://shop.example.com"),
        aws_region=region,
        region_name=region,
        bedrock_model_id=os.environ.get("BEDROCK_MODEL_ID", ""),
        bedrock_guardrail_id=os.environ.get("BEDROCK_GUARDRAIL_ID", ""),
        bedrock_guardrail_version=os.environ.get("BEDROCK_GUARDRAIL_VERSION", "DRAFT"),
        agent_service_token=os.environ.get("AGENT_SERVICE_TOKEN", ""),
        agent_identity_secret=os.environ.get("AGENT_IDENTITY_SECRET", ""),
        use_mock_agent=_bool("STRANDS_USE_MOCK"),
        chat_enabled=os.environ.get("CHAT_ENABLED", "true").lower() != "false",
        payload_admin_email=os.environ.get("PAYLOAD_ADMIN_EMAIL", ""),
        payload_admin_password=os.environ.get("PAYLOAD_ADMIN_PASSWORD", ""),
        meta_page_access_token=os.environ.get("META_PAGE_ACCESS_TOKEN", ""),
        meta_graph_base=os.environ.get("META_GRAPH_BASE", "https://graph.facebook.com"),
        meta_graph_version=os.environ.get("META_GRAPH_VERSION", "v27.0"),
    )
