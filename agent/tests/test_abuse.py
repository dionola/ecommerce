from typing import Any

import httpx
import respx

from app import abuse
from app.config import settings
from app.turnstile import verify_turnstile


def test_memory_rate_limit_counts_per_window() -> None:
    store = abuse.MemoryAbuseStore()

    async def run() -> None:
        assert await store.check_rate("ip", "1.2.3.4", 2) is False
        assert await store.check_rate("ip", "1.2.3.4", 2) is False
        assert await store.check_rate("ip", "1.2.3.4", 2) is True
        assert await store.check_rate("ip", "5.6.7.8", 2) is False

    import asyncio

    asyncio.run(run())


def test_memory_usage_budget_and_kill_switch(monkeypatch: Any) -> None:
    store = abuse.MemoryAbuseStore()
    monkeypatch.setattr(settings, "daily_ai_budget_usd", 0.000001)
    monkeypatch.setattr(settings, "input_usd_per_million", 1.0)
    monkeypatch.setattr(settings, "output_usd_per_million", 1.0)

    async def run() -> None:
        assert await store.kill_switch() is False
        await store.record_usage("chat", 1000, 1000)
        usage = await store.usage_today()
        assert usage.input_tokens == 1000
        assert usage.output_tokens == 1000
        assert usage.cost_usd > 0
        assert await store.budget_exceeded() is True
        await store.set_kill_switch(True)
        assert await store.kill_switch() is True
        await store.set_kill_switch(False)
        assert await store.kill_switch() is False

    import asyncio

    asyncio.run(run())


async def test_configure_empty_url_uses_memory(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "checkpoint_database_url", "")
    monkeypatch.setattr(settings, "abuse_database_url", "")
    abuse.reset_abuse_store_for_tests()

    await abuse.configure_abuse_store()
    assert abuse.get_abuse_store().backend == "memory"
    await abuse.close_abuse_store()


async def test_record_usage_and_admin_status(monkeypatch: Any) -> None:
    monkeypatch.setattr(settings, "daily_ai_budget_usd", 1.0)
    abuse.reset_abuse_store_for_tests()

    await abuse.record_usage(100, 50)
    status = await abuse.admin_status()

    assert status["backend"] == "memory"
    assert status["usage"]["input_tokens"] == 100
    assert status["usage"]["output_tokens"] == 50
    assert status["kill_switch"] is False


@respx.mock
async def test_turnstile_success_failure_and_network() -> None:
    url = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    respx.post(url).mock(return_value=httpx.Response(200, json={"success": True}))
    assert await verify_turnstile("token", "1.2.3.4", "secret") is True

    respx.post(url).mock(return_value=httpx.Response(200, json={"success": False}))
    assert await verify_turnstile("token", "1.2.3.4", "secret") is False

    respx.post(url).mock(side_effect=httpx.ConnectError("down"))
    assert await verify_turnstile("token", "1.2.3.4", "secret") is False

    assert await verify_turnstile(None, "1.2.3.4", "") is True
    assert await verify_turnstile(None, "1.2.3.4", "secret") is False
