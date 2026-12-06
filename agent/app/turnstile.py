from __future__ import annotations

import httpx

TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


async def _siteverify(
    token: str, remote_ip: str, secret: str, timeout: float
) -> dict[str, object] | None:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                TURNSTILE_URL,
                data={"secret": secret, "response": token, "remoteip": remote_ip},
            )
    except httpx.HTTPError:
        return None
    if response.status_code >= 400:
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


async def verify_turnstile(
    token: str | None,
    remote_ip: str,
    secret: str,
    *,
    timeout: float = 5.0,
) -> bool:
    """Verify a Turnstile token. No secret means the local/CI check is disabled."""
    if not secret:
        return True
    if not token:
        return False
    body = await _siteverify(token, remote_ip, secret, timeout)
    return bool(body is not None and body.get("success") is True)
