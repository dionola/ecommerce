from typing import Any

import pytest

from app import llm
from app.providers import ProviderConfigError, ProviderResponse, ProviderUnavailable, Usage


class FakeProvider:
    name = "fake"
    model = "fake-model"

    def __init__(self, text: str = "hello", error: BaseException | None = None) -> None:
        self.text = text
        self.error = error
        self.requests: list[Any] = []

    async def complete(self, request: Any) -> ProviderResponse:
        self.requests.append(request)
        if self.error:
            raise self.error
        return ProviderResponse(
            text=self.text,
            tool_calls=[],
            usage=Usage(input_tokens=3, output_tokens=2),
            provider=self.name,
            model=self.model,
        )


async def test_paraphrase_returns_provider_text(monkeypatch: Any) -> None:
    provider = FakeProvider("Paraphrased answer.")
    monkeypatch.setattr(llm, "get_provider", lambda: provider)

    result = await llm.paraphrase("system", "policy text")

    assert result == "Paraphrased answer."
    assert provider.requests[0].system == "system"


async def test_paraphrase_rejects_an_empty_answer(monkeypatch: Any) -> None:
    monkeypatch.setattr(llm, "get_provider", lambda: FakeProvider("   "))

    with pytest.raises(ProviderUnavailable):
        await llm.paraphrase("system", "policy text")


async def test_paraphrase_converts_config_errors(monkeypatch: Any) -> None:
    def broken() -> Any:
        raise ProviderConfigError("missing key", provider="bedrock", kind="missing_credentials")

    monkeypatch.setattr(llm, "get_provider", broken)

    with pytest.raises(ProviderUnavailable):
        await llm.paraphrase("system", "policy text")


async def test_paraphrase_propagates_provider_unavailable(monkeypatch: Any) -> None:
    error = ProviderUnavailable("all providers failed", provider="router")
    monkeypatch.setattr(llm, "get_provider", lambda: FakeProvider(error=error))

    with pytest.raises(ProviderUnavailable):
        await llm.paraphrase("system", "policy text")
