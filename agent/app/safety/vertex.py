from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from app.providers.vertex import google_access_token
from app.safety.types import SafetyError, SafetyResult, SafetySource

TokenProvider = Callable[[], Awaitable[str]]


class VertexModelArmorSafety:
    name = "vertex-model-armor"

    def __init__(
        self,
        *,
        project: str,
        location: str,
        template: str,
        timeout: float = 10.0,
        token_provider: TokenProvider | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        if not template:
            raise SafetyError("MODEL_ARMOR_TEMPLATE is required", self.name)
        self.location = location or "asia-southeast1"
        self.template = (
            template
            if template.startswith("projects/")
            else f"projects/{project}/locations/{self.location}/templates/{template}"
        )
        self.timeout = timeout
        self._token_provider = token_provider or google_access_token
        self._client = client

    async def _post(self, action: str, body: dict[str, Any]) -> dict[str, Any]:
        token = await self._token_provider()
        url = (
            f"https://modelarmor.{self.location}.rep.googleapis.com/v1/"
            f"{self.template}:{action}"
        )
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        try:
            if self._client is not None:
                response = await self._client.post(url, headers=headers, json=body)
            else:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    response = await client.post(url, headers=headers, json=body)
        except httpx.HTTPError as error:
            raise SafetyError("Model Armor call failed", self.name) from error
        if response.status_code >= 400:
            raise SafetyError(f"Model Armor HTTP {response.status_code}", self.name)
        payload = response.json()
        if not isinstance(payload, dict):
            raise SafetyError("Model Armor returned a non-object", self.name)
        return payload

    async def check(self, text: str, source: SafetySource) -> SafetyResult:
        action = "sanitizeUserPrompt" if source == "input" else "sanitizeModelResponse"
        field = "userPromptData" if source == "input" else "modelResponseData"
        payload = await self._post(action, {field: {"text": text}})
        result = payload.get("sanitizationResult") or {}
        state = str(result.get("filterMatchState") or "NO_MATCH_FOUND")
        allowed = state != "MATCH_FOUND"
        return SafetyResult(
            allowed=allowed,
            provider=self.name,
            reason="" if allowed else str(result.get("invocationResult") or "filter match"),
        )
