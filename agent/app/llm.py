import json

import boto3

from app.config import settings


def bedrock_reply(system: str, user: str) -> str | None:
    if not settings.bedrock_model_id or settings.use_mock_llm:
        return None
    client = boto3.client("bedrock-runtime", region_name=settings.aws_region)
    try:
        response = client.invoke_model(
            modelId=settings.bedrock_model_id,
            contentType="application/json",
            accept="application/json",
            body=json.dumps(
                {
                    "anthropic_version": "bedrock-2023-05-31",
                    "max_tokens": 500,
                    "system": system,
                    "messages": [{"role": "user", "content": user}],
                }
            ),
        )
        payload = json.loads(response["body"].read())
        content = payload.get("content", [])
        if content and content[0].get("text"):
            return str(content[0]["text"])
    except Exception:
        return None
    return None
