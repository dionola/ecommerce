from typing import Any

import pytest

from app.config import Settings
from app.providers.errors import ProviderConfigError
from app.providers.factory import (
    _azure_base,
    _vertex_base,
    build_provider,
    get_provider,
    provider_status,
    reset_provider,
)
from app.providers.fallback import FallbackProvider
from app.providers.mock import MockProvider
from app.providers.retry import RetryingProvider
from app.providers.vertex import google_access_token


def _config(**overrides: Any) -> Settings:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "use_mock_llm": False,
        "llm_provider": "bedrock",
        "bedrock_model_id": "test-model",
        "azure_openai_endpoint": "https://example.openai.azure.com",
        "azure_openai_api_key": "azure-key",
        "azure_openai_deployment": "deployment",
        "vertex_project": "project",
        "vertex_access_token": "vertex-token",
        "openai_api_key": "openai-key",
    }
    defaults.update(overrides)
    return Settings(**defaults)


def test_mock_mode_forces_the_mock_provider() -> None:
    provider = build_provider(_config(use_mock_llm=True))

    assert isinstance(provider, MockProvider)


def test_bedrock_provider_is_wrapped_for_retry() -> None:
    provider = build_provider(_config())

    assert isinstance(provider, RetryingProvider)
    assert provider.name == "bedrock"
    assert provider.model == "test-model"


def test_azure_openai_provider() -> None:
    provider = build_provider(_config(llm_provider="azure"))

    assert isinstance(provider, RetryingProvider)
    assert provider.name == "azure"
    assert provider.model == "deployment"


def test_vertex_provider() -> None:
    provider = build_provider(_config(llm_provider="vertex"))

    assert isinstance(provider, RetryingProvider)
    assert provider.name == "vertex"
    assert provider.model == "google/gemini-3.5-flash-lite"


def test_openai_provider() -> None:
    provider = build_provider(_config(llm_provider="openai"))

    assert isinstance(provider, RetryingProvider)
    assert provider.name == "openai"


def test_fallback_composes_two_providers() -> None:
    provider = build_provider(
        _config(llm_provider="bedrock", llm_fallback_provider="openai")
    )

    assert isinstance(provider, FallbackProvider)
    assert provider.name == "bedrock|openai"
    assert len(provider.providers) == 2


def test_same_primary_and_fallback_does_not_nest() -> None:
    provider = build_provider(
        _config(llm_provider="bedrock", llm_fallback_provider="bedrock")
    )

    assert isinstance(provider, RetryingProvider)


def test_missing_bedrock_model_is_a_config_error() -> None:
    with pytest.raises(ProviderConfigError):
        build_provider(_config(bedrock_model_id=""))


def test_azure_requires_an_endpoint() -> None:
    with pytest.raises(ProviderConfigError):
        build_provider(_config(llm_provider="azure", azure_openai_endpoint=""))


def test_azure_requires_a_deployment() -> None:
    with pytest.raises(ProviderConfigError):
        build_provider(_config(llm_provider="azure", azure_openai_deployment=""))


def test_vertex_requires_a_project() -> None:
    with pytest.raises(ProviderConfigError):
        build_provider(_config(llm_provider="vertex", vertex_project=""))


def test_provider_names_are_normalized() -> None:
    provider = build_provider(_config(llm_provider=" OpenAI "))

    assert provider.name == "openai"


def test_unknown_provider_is_a_config_error() -> None:
    with pytest.raises(ProviderConfigError):
        build_provider(_config(llm_provider="mystery"))


def test_base_url_helpers() -> None:
    assert _azure_base("https://example.test") == "https://example.test/openai/v1"
    assert (
        _azure_base("https://example.test/openai/v1/")
        == "https://example.test/openai/v1"
    )
    assert "aiplatform.googleapis.com" in _vertex_base("project", "global")
    assert "asia-southeast1-aiplatform.googleapis.com" in _vertex_base(
        "project", "asia-southeast1"
    )


def test_provider_status_for_mock(monkeypatch: Any) -> None:
    from app.providers import factory

    monkeypatch.setattr(factory.settings, "use_mock_llm", True)
    reset_provider()

    status = provider_status()

    assert status["provider"] == "mock"
    assert status["model"] == "mock-deterministic"
    reset_provider()


def test_provider_status_reports_configuration_errors(monkeypatch: Any) -> None:
    from app.providers import factory

    monkeypatch.setattr(factory.settings, "use_mock_llm", False)
    monkeypatch.setattr(factory.settings, "llm_provider", "bedrock")
    monkeypatch.setattr(factory.settings, "bedrock_model_id", "")
    reset_provider()

    status = provider_status()

    assert status["model"] == "unconfigured"
    assert status["error"] == "missing_model"
    reset_provider()


def test_get_provider_caches_until_reset(monkeypatch: Any) -> None:
    from app.providers import factory

    monkeypatch.setattr(factory.settings, "use_mock_llm", True)
    reset_provider()

    first = get_provider()
    second = get_provider()

    assert first is second
    reset_provider()
    assert get_provider() is not first
    reset_provider()


async def test_google_access_token_uses_to_thread(monkeypatch: Any) -> None:
    from app.providers import vertex

    async def fake_to_thread(func: Any, *args: Any, **kwargs: Any) -> str:
        return "token"

    monkeypatch.setattr(vertex.asyncio, "to_thread", fake_to_thread)

    assert await google_access_token() == "token"


async def test_google_access_token_failure_and_empty(monkeypatch: Any) -> None:
    from app.providers import vertex

    async def fail(func: Any, *args: Any, **kwargs: Any) -> str:
        raise RuntimeError("no credentials")

    monkeypatch.setattr(vertex.asyncio, "to_thread", fail)
    with pytest.raises(ProviderConfigError):
        await google_access_token()

    async def empty(func: Any, *args: Any, **kwargs: Any) -> str:
        return ""

    monkeypatch.setattr(vertex.asyncio, "to_thread", empty)
    with pytest.raises(ProviderConfigError):
        await google_access_token()
