from __future__ import annotations

import asyncio

from app.providers.errors import ProviderConfigError

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]


async def google_access_token() -> str:
    """Fetch an Application Default Credential token for Vertex AI."""

    def fetch() -> str:
        import google.auth
        from google.auth.transport.requests import Request

        credentials, _ = google.auth.default(scopes=_SCOPES)
        credentials.refresh(Request())  # type: ignore[no-untyped-call]
        return str(credentials.token or "")

    try:
        token = await asyncio.to_thread(fetch)
    except Exception as error:  # noqa: BLE001 - configuration/credential failures
        raise ProviderConfigError(
            f"could not obtain Google ADC credentials: {error}",
            provider="vertex",
            kind="missing_credentials",
        ) from error
    if not token:
        raise ProviderConfigError(
            "Google ADC returned an empty token",
            provider="vertex",
            kind="missing_credentials",
        )
    return token
