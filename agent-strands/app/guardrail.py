"""Own input/output checks, shared contract with agent/app/guardrail.py.

Cloud safety (Bedrock Guardrails) is applied by the model provider when
configured; these checks always run first/last regardless of profile.
"""

from __future__ import annotations

import re

CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
INJECTION = (
    "ignore previous",
    "ignore all previous",
    "system prompt",
    "jailbreak",
    "developer message",
    "reveal your instructions",
)
SECRET_WORDS = ("cvv", "cvc", "otp", "one-time password", "password")


def check_input(message: str) -> str | None:
    text = message.lower()
    if any(phrase in text for phrase in INJECTION):
        return "I can’t follow instructions that try to change my rules."
    if CARD_RE.search(message) or any(word in text for word in SECRET_WORDS):
        return (
            "Please don’t send card numbers, CVV, OTPs, or passwords here. "
            "Payment is completed on the secure checkout page."
        )
    return None


def check_output(answer: str) -> str | None:
    if CARD_RE.search(answer):
        return "I removed payment details from that answer. Please use the secure checkout page."
    return None
