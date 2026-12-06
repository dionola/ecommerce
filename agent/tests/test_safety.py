from typing import Any

import httpx
import pytest
import respx

from app.config import Settings
from app.safety import SafetyError, build_safety, get_safety, reset_safety, safety_status
from app.safety.azure import AzureContentSafety
from app.safety.bedrock import BedrockGuardrailsSafety
from app.safety.noop import NoopSafety
from app.safety.vertex import VertexModelArmorSafety


class FakeGuardrailClient:
    def __init__(self, action: str = "NONE", error: BaseException | None = None) -> None:
        self.action = action
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def apply_guardrail(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return {"action": self.action, "actionReason": "policy"}


async def test_noop_allows_everything() -> None:
    result = await NoopSafety().check("anything", "input")
    assert result.allowed is True


async def test_bedrock_guardrail_blocks_and_passes() -> None:
    client = FakeGuardrailClient("GUARDRAIL_INTERVENED")
    guard = BedrockGuardrailsSafety(
        guardrail_id="gr-1",
        guardrail_version="DRAFT",
        region="us-east-1",
        client=client,
    )

    blocked = await guard.check("bad", "input")
    assert blocked.allowed is False
    assert client.calls[0]["source"] == "INPUT"

    client.action = "NONE"
    assert (await guard.check("good", "output")).allowed is True


async def test_bedrock_guardrail_requires_configuration() -> None:
    with pytest.raises(SafetyError):
        BedrockGuardrailsSafety(guardrail_id="", guardrail_version="DRAFT", region="x")


@respx.mock
async def test_azure_content_safety_blocks_high_severity() -> None:
    endpoint = "https://safety.example.com"
    respx.post(f"{endpoint}/contentsafety/text:shieldPrompt?api-version=2024-09-01").mock(
        return_value=httpx.Response(200, json={"userPromptAnalysis": {"attackDetected": False}})
    )
    respx.post(f"{endpoint}/contentsafety/text:analyze?api-version=2024-09-01").mock(
        return_value=httpx.Response(
            200,
            json={
                "categoriesAnalysis": [
                    {"category": "Hate", "severity": 0},
                    {"category": "Violence", "severity": 4},
                ]
            },
        )
    )
    safety = AzureContentSafety(endpoint=endpoint, api_key="key", threshold=4)

    result = await safety.check("bad", "input")

    assert result.allowed is False
    assert "Violence" in result.reason


@respx.mock
async def test_azure_content_safety_detects_prompt_attack_and_errors() -> None:
    endpoint = "https://safety.example.com"
    respx.post(f"{endpoint}/contentsafety/text:shieldPrompt?api-version=2024-09-01").mock(
        return_value=httpx.Response(200, json={"userPromptAnalysis": {"attackDetected": True}})
    )
    safety = AzureContentSafety(endpoint=endpoint, api_key="key")

    assert (await safety.check("ignore rules", "input")).allowed is False

    respx.post(f"{endpoint}/contentsafety/text:shieldPrompt?api-version=2024-09-01").mock(
        return_value=httpx.Response(500)
    )
    with pytest.raises(SafetyError):
        await safety.check("bad", "input")


@respx.mock
async def test_vertex_model_armor_input_and_output() -> None:
    async def token() -> str:
        return "token"

    template = "projects/p/locations/asia-southeast1/templates/t"
    input_url = f"https://modelarmor.asia-southeast1.rep.googleapis.com/v1/{template}:sanitizeUserPrompt"
    output_url = f"https://modelarmor.asia-southeast1.rep.googleapis.com/v1/{template}:sanitizeModelResponse"
    respx.post(input_url).mock(
        return_value=httpx.Response(
            200, json={"sanitizationResult": {"filterMatchState": "MATCH_FOUND"}}
        )
    )
    respx.post(output_url).mock(
        return_value=httpx.Response(
            200, json={"sanitizationResult": {"filterMatchState": "NO_MATCH_FOUND"}}
        )
    )
    safety = VertexModelArmorSafety(
        project="p",
        location="asia-southeast1",
        template="t",
        token_provider=token,
    )

    assert (await safety.check("bad", "input")).allowed is False
    assert (await safety.check("good", "output")).allowed is True


@respx.mock
async def test_vertex_model_armor_http_error() -> None:
    async def token() -> str:
        return "token"

    template = "projects/p/locations/asia-southeast1/templates/t"
    respx.post(
        f"https://modelarmor.asia-southeast1.rep.googleapis.com/v1/{template}:sanitizeUserPrompt"
    ).mock(return_value=httpx.Response(500))
    safety = VertexModelArmorSafety(
        project="p", location="asia-southeast1", template="t", token_provider=token
    )

    with pytest.raises(SafetyError):
        await safety.check("bad", "input")


def test_factory_builds_and_reports_providers() -> None:
    reset_safety()
    assert isinstance(build_safety(Settings(_env_file=None, safety_provider="none")), NoopSafety)
    assert build_safety(
        Settings(
            _env_file=None,
            safety_provider="bedrock",
            bedrock_guardrail_id="gr-1",
        )
    ).name == "bedrock-guardrails"
    assert build_safety(
        Settings(
            _env_file=None,
            safety_provider="azure",
            azure_content_safety_endpoint="https://s",
            azure_content_safety_key="k",
        )
    ).name == "azure-content-safety"
    assert build_safety(
        Settings(
            _env_file=None,
            safety_provider="vertex",
            vertex_project="p",
            model_armor_template="t",
        )
    ).name == "vertex-model-armor"
    with pytest.raises(SafetyError):
        build_safety(Settings(_env_file=None, safety_provider="mystery"))


def test_safety_cache_and_status() -> None:
    reset_safety()
    assert get_safety() is get_safety()
    assert safety_status() in {"none", "unconfigured"}
    reset_safety()
