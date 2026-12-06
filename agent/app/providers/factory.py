from __future__ import annotations

from app.config import Settings, settings
from app.providers.bedrock import BedrockProvider
from app.providers.errors import ProviderConfigError
from app.providers.fallback import FallbackProvider
from app.providers.metrics import ProviderMetrics, provider_metrics
from app.providers.mock import MockProvider
from app.providers.openai_compatible import OpenAICompatibleProvider
from app.providers.retry import RetryingProvider
from app.providers.types import ChatProvider
from app.providers.vertex import google_access_token

_provider: ChatProvider | None = None


def _azure_base(endpoint: str) -> str:
    base = endpoint.rstrip("/")
    return base if base.endswith("/openai/v1") else f"{base}/openai/v1"


def _vertex_base(project: str, location: str) -> str:
    host = (
        "aiplatform.googleapis.com"
        if location == "global"
        else f"{location}-aiplatform.googleapis.com"
    )
    return f"https://{host}/v1/projects/{project}/locations/{location}/endpoints/openapi"


def _build_bedrock(settings: Settings) -> ChatProvider:
    return BedrockProvider(
        model=settings.bedrock_model_id,
        region=settings.aws_region,
        timeout=settings.llm_timeout_seconds,
    )


def _build_azure(settings: Settings) -> ChatProvider:
    if not settings.azure_openai_endpoint:
        raise ProviderConfigError(
            "AZURE_OPENAI_ENDPOINT is required for the azure provider",
            provider="azure",
            kind="missing_endpoint",
        )
    if not settings.azure_openai_deployment:
        raise ProviderConfigError(
            "AZURE_OPENAI_DEPLOYMENT is required for the azure provider",
            provider="azure",
            kind="missing_model",
        )
    return OpenAICompatibleProvider(
        name="azure",
        base_url=_azure_base(settings.azure_openai_endpoint),
        model=settings.azure_openai_deployment,
        api_key=settings.azure_openai_api_key,
        timeout=settings.llm_timeout_seconds,
        max_tokens_field="max_completion_tokens",
        include_temperature=False,
        include_stream_usage=True,
    )


def _build_vertex(settings: Settings) -> ChatProvider:
    if not settings.vertex_project:
        raise ProviderConfigError(
            "VERTEX_PROJECT is required for the vertex provider",
            provider="vertex",
            kind="missing_project",
        )

    async def token() -> str:
        return settings.vertex_access_token or await google_access_token()

    return OpenAICompatibleProvider(
        name="vertex",
        base_url=_vertex_base(settings.vertex_project, settings.vertex_location),
        model=settings.vertex_model,
        token_provider=token,
        timeout=settings.llm_timeout_seconds,
        max_tokens_field="max_tokens",
        include_temperature=True,
        include_stream_usage=False,
    )


def _build_openai(settings: Settings) -> ChatProvider:
    return OpenAICompatibleProvider(
        name="openai",
        base_url=settings.openai_base_url,
        model=settings.openai_model,
        api_key=settings.openai_api_key,
        timeout=settings.llm_timeout_seconds,
        max_tokens_field="max_completion_tokens",
        include_temperature=False,
        include_stream_usage=True,
    )


_BUILDERS = {
    "mock": lambda settings: MockProvider(),
    "bedrock": _build_bedrock,
    "azure": _build_azure,
    "vertex": _build_vertex,
    "openai": _build_openai,
}


def _build(settings: Settings, name: str) -> ChatProvider:
    builder = _BUILDERS.get(name)
    if builder is None:
        raise ProviderConfigError(
            f"unknown LLM_PROVIDER: {name}",
            provider="factory",
            kind="unknown_provider",
        )
    return builder(settings)


def build_provider(
    config: Settings | None = None,
    *,
    metrics: ProviderMetrics | None = None,
) -> ChatProvider:
    config = config or settings
    provider_name = config.llm_provider.strip().lower()
    if config.use_mock_llm or provider_name == "mock":
        return MockProvider()

    primary_name = provider_name
    primary = RetryingProvider(
        _build(config, primary_name),
        max_attempts=config.llm_max_attempts,
        base_delay=config.llm_retry_base_seconds,
        max_delay=config.llm_retry_max_seconds,
        metrics=metrics or provider_metrics,
    )
    fallback_name = config.llm_fallback_provider.strip().lower()
    if not fallback_name or fallback_name == primary_name:
        return primary
    fallback = RetryingProvider(
        _build(config, fallback_name),
        max_attempts=config.llm_max_attempts,
        base_delay=config.llm_retry_base_seconds,
        max_delay=config.llm_retry_max_seconds,
        metrics=metrics or provider_metrics,
    )
    return FallbackProvider([primary, fallback], metrics=metrics or provider_metrics)


def get_provider() -> ChatProvider:
    global _provider
    if _provider is None:
        _provider = build_provider()
    return _provider


def reset_provider() -> None:
    global _provider
    _provider = None


def provider_status() -> dict[str, object]:
    try:
        provider = get_provider()
    except ProviderConfigError as error:
        return {
            "provider": settings.llm_provider,
            "model": "unconfigured",
            "error": error.kind,
            "errors": provider_metrics.snapshot(),
        }
    return {
        "provider": provider.name,
        "model": provider.model,
        "errors": provider_metrics.snapshot(),
    }
