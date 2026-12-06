import base64
import hashlib
import hmac
import json
import time

from app.config import settings
from app.identity import identity_from_token, verify_agent_identity

SECRET = "agent-identity-secret-at-least-32-characters"


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _token(subject: str = "7", expires_in: int = 3600, secret: str = SECRET) -> str:
    payload = _b64(json.dumps({"sub": subject, "exp": int(time.time()) + expires_in}).encode())
    signature = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()
    return f"{payload}.{_b64(signature)}"


def test_valid_token_returns_the_customer_id() -> None:
    assert verify_agent_identity(_token(), SECRET) == 7


def test_tampered_expired_and_malformed_tokens_are_rejected() -> None:
    assert verify_agent_identity(_token() + "x", SECRET) is None
    assert verify_agent_identity(_token(expires_in=-1), SECRET) is None
    assert verify_agent_identity("not-a-token", SECRET) is None
    wrong = _token(secret="wrong-secret-at-least-32-characters")
    assert verify_agent_identity(wrong, SECRET) is None
    assert verify_agent_identity(_token(subject="not-a-number"), SECRET) is None


def test_identity_from_settings(monkeypatch) -> None:
    monkeypatch.setattr(settings, "agent_identity_secret", SECRET)
    assert identity_from_token(_token()) == 7
    assert identity_from_token(None) is None
