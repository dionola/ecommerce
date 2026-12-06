from __future__ import annotations

import logging

from app.providers import (
    ChatRequest,
    Message,
    ProviderConfigError,
    ProviderUnavailable,
    get_provider,
)

logger = logging.getLogger(__name__)

FALLBACK_MESSAGE = (
    "The assistant is temporarily unavailable. Please try again in a moment, "
    "or ask for a human."
)


async def paraphrase(system: str, user: str, *, max_tokens: int = 500) -> str:
    """Ask the configured provider to phrase an answer. Raises on failure."""
    request = ChatRequest(
        system=system,
        messages=[Message(role="user", content=user)],
        max_tokens=max_tokens,
    )
    try:
        response = await get_provider().complete(request)
    except ProviderConfigError as error:
        logger.error(
            "provider_config_error",
            extra={"provider": error.provider, "kind": error.kind},
        )
        raise ProviderUnavailable(str(error), provider=error.provider) from error
    text = response.text.strip()
    if not text:
        raise ProviderUnavailable("provider returned an empty answer", provider=response.provider)
    return text
