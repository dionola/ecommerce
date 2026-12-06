from __future__ import annotations

from typing import Any

import httpx

from app.safety.types import SafetyError, SafetyResult, SafetySource

API_VERSION = "2024-09-01"


class AzureContentSafety:
    name = "azure-content-safety"

    def __init__(
        self,
        *,
        endpoint: str,
        api_key: str,
        threshold: int = 4,
        timeout: float = 10.0,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        if not endpoint or not api_key:
            raise SafetyError(
                "AZURE_CONTENT_SAFETY_ENDPOINT and KEY are required",
                self.name,
            )
        self.endpoint = endpoint.rstrip("/")
        self.api_key = api_key
        self.threshold = threshold
        self.timeout = timeout
        self._client = client

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        headers = {"Ocp-Apim-Subscription-Key": self.api_key, "Content-Type": "application/json"}
        try:
            if self._client is not None:
                response = await self._client.post(
                    f"{self.endpoint}{path}?api-version={API_VERSION}",
                    headers=headers,
                    json=body,
                )
            else:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    response = await client.post(
                        f"{self.endpoint}{path}?api-version={API_VERSION}",
                        headers=headers,
                        json=body,
                    )
        except httpx.HTTPError as error:
            raise SafetyError("Azure Content Safety call failed", self.name) from error
        if response.status_code >= 400:
            raise SafetyError(f"Azure Content Safety HTTP {response.status_code}", self.name)
        payload = response.json()
        if not isinstance(payload, dict):
            raise SafetyError("Azure Content Safety returned a non-object", self.name)
        return payload

    async def _prompt_attack(self, text: str) -> bool:
        payload = await self._post(
            "/contentsafety/text:shieldPrompt",
            {"userPrompt": text, "documents": []},
        )
        analysis = payload.get("userPromptAnalysis") or {}
        return bool(analysis.get("attackDetected"))

    async def check(self, text: str, source: SafetySource) -> SafetyResult:
        if source == "input" and await self._prompt_attack(text):
            return SafetyResult(False, self.name, "prompt attack detected")
        payload = await self._post(
            "/contentsafety/text:analyze",
            {
                "text": text,
                "categories": ["Hate", "Sexual", "SelfHarm", "Violence"],
                "outputType": "FourSeverityLevels",
            },
        )
        for item in payload.get("categoriesAnalysis") or []:
            if int(item.get("severity") or 0) >= self.threshold:
                return SafetyResult(
                    False,
                    self.name,
                    f"{item.get('category')} severity {item.get('severity')}",
                )
        return SafetyResult(True, self.name)
