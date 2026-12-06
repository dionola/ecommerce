from __future__ import annotations


class ProviderError(Exception):
    """A provider failure that the retry/fallback layer can classify."""

    def __init__(
        self,
        message: str,
        *,
        provider: str,
        kind: str = "provider_error",
        retryable: bool = False,
        status_code: int | None = None,
    ) -> None:
        super().__init__(message)
        self.provider = provider
        self.kind = kind
        self.retryable = retryable
        self.status_code = status_code

    def __str__(self) -> str:
        return f"{self.provider}: {self.kind}: {super().__str__()}"


class ProviderConfigError(ProviderError):
    """The selected provider is missing configuration; this is not retryable."""


class ProviderUnavailable(ProviderError):
    """Every configured provider failed. Carries a user-safe message."""

    user_message = (
        "The assistant is temporarily unavailable. Please try again in a moment, "
        "or ask for a human."
    )

    def __init__(self, message: str = "all providers failed", *, provider: str = "router") -> None:
        super().__init__(message, provider=provider, kind="unavailable", retryable=False)
