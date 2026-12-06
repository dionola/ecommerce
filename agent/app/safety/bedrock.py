from __future__ import annotations

import asyncio
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.safety.types import SafetyError, SafetyResult, SafetySource


class BedrockGuardrailsSafety:
    name = "bedrock-guardrails"

    def __init__(
        self,
        *,
        guardrail_id: str,
        guardrail_version: str,
        region: str,
        timeout: float = 10.0,
        client: Any | None = None,
    ) -> None:
        if not guardrail_id:
            raise SafetyError("BEDROCK_GUARDRAIL_ID is required", self.name)
        self.guardrail_id = guardrail_id
        self.guardrail_version = guardrail_version or "DRAFT"
        self._client = client or boto3.client(
            "bedrock-runtime",
            region_name=region,
            config=Config(
                connect_timeout=timeout,
                read_timeout=timeout,
                retries={"max_attempts": 2, "mode": "standard"},
            ),
        )

    async def check(self, text: str, source: SafetySource) -> SafetyResult:
        try:
            response = await asyncio.to_thread(
                self._client.apply_guardrail,
                guardrailIdentifier=self.guardrail_id,
                guardrailVersion=self.guardrail_version,
                source="INPUT" if source == "input" else "OUTPUT",
                content=[{"text": {"text": text}}],
            )
        except (ClientError, BotoCoreError) as error:
            raise SafetyError("Bedrock Guardrails call failed", self.name) from error
        action = str(response.get("action") or "NONE")
        allowed = action != "GUARDRAIL_INTERVENED"
        return SafetyResult(
            allowed=allowed,
            provider=self.name,
            reason="" if allowed else str(response.get("actionReason") or "guardrail"),
        )
