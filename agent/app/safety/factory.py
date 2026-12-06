from __future__ import annotations

from app.config import Settings, settings
from app.safety.azure import AzureContentSafety
from app.safety.bedrock import BedrockGuardrailsSafety
from app.safety.noop import NoopSafety
from app.safety.types import SafetyError, SafetyProvider
from app.safety.vertex import VertexModelArmorSafety

_cached: SafetyProvider | None = None


def build_safety(config: Settings | None = None) -> SafetyProvider:
    config = config or settings
    provider = config.safety_provider.strip().lower()
    if provider in {"", "none", "local"}:
        return NoopSafety()
    region = config.safety_region or config.aws_region
    if provider == "bedrock":
        return BedrockGuardrailsSafety(
            guardrail_id=config.bedrock_guardrail_id,
            guardrail_version=config.bedrock_guardrail_version,
            region=region,
            timeout=config.llm_timeout_seconds,
        )
    if provider == "azure":
        return AzureContentSafety(
            endpoint=config.azure_content_safety_endpoint,
            api_key=config.azure_content_safety_key,
            threshold=config.azure_content_safety_threshold,
            timeout=config.llm_timeout_seconds,
        )
    if provider == "vertex":
        return VertexModelArmorSafety(
            project=config.vertex_project,
            location=config.model_armor_location or config.vertex_location,
            template=config.model_armor_template,
            timeout=config.llm_timeout_seconds,
        )
    raise SafetyError(f"unknown SAFETY_PROVIDER: {provider}", "factory")


def get_safety() -> SafetyProvider:
    global _cached
    if _cached is None:
        _cached = build_safety()
    return _cached


def reset_safety() -> None:
    global _cached
    _cached = None


def safety_status() -> str:
    try:
        return get_safety().name
    except SafetyError:
        return "unconfigured"
