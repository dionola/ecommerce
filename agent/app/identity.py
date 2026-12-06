from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time


def _b64decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def _signature_valid(payload_b64: str, signature_b64: str, secret: str) -> bool:
    expected = hmac.new(
        secret.encode("utf-8"),
        payload_b64.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    try:
        provided = _b64decode(signature_b64)
    except Exception:  # noqa: BLE001 - malformed base64 is an invalid token
        return False
    return hmac.compare_digest(expected, provided)


def _customer_id(subject: object) -> int | None:
    if not isinstance(subject, str):
        return None
    try:
        customer_id = int(subject)
    except ValueError:
        return None
    return customer_id if customer_id > 0 else None


def _payload_value(payload_b64: str, now: int) -> int | None:
    try:
        payload = json.loads(_b64decode(payload_b64).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    expires = payload.get("exp")
    if not isinstance(expires, (int, float)) or expires < now:
        return None
    return _customer_id(payload.get("sub"))


def verify_agent_identity(
    token: str,
    secret: str,
    *,
    now: int | None = None,
) -> int | None:
    if not secret or not token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    payload_b64, signature_b64 = parts
    if not _signature_valid(payload_b64, signature_b64, secret):
        return None
    return _payload_value(payload_b64, now if now is not None else int(time.time()))


def identity_from_token(token: str | None) -> int | None:
    from app.config import settings

    return verify_agent_identity(token or "", settings.agent_identity_secret)
