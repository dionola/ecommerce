"""Agent identity-token verification.

Shared contract with the LangGraph agent (agent/app/identity.py) and the
CMS signer: token is ``<payload_b64>.<signature_b64>`` where the signature
is HMAC-SHA256 over the payload segment. The customer id only ever comes
from this verified token — never from the model's arguments.
"""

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
        secret.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256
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


def verify_agent_identity(
    token: str, secret: str, *, now: int | None = None
) -> int | None:
    if not secret or not token:
        return None
    parts = token.split(".")
    if len(parts) != 2:
        return None
    payload_b64, signature_b64 = parts
    if not _signature_valid(payload_b64, signature_b64, secret):
        return None
    try:
        payload = json.loads(_b64decode(payload_b64).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    expires = payload.get("exp")
    if not isinstance(expires, (int, float)) or expires < (
        now if now is not None else int(time.time())
    ):
        return None
    return _customer_id(payload.get("sub"))
