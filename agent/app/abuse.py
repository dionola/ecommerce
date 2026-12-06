from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import date
from typing import Any, Protocol

from psycopg_pool import AsyncConnectionPool

from app.config import settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class UsageSummary:
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    cost_php: float = 0.0


def _cost_usd(input_tokens: int, output_tokens: int) -> float:
    return (
        input_tokens / 1_000_000 * settings.input_usd_per_million
        + output_tokens / 1_000_000 * settings.output_usd_per_million
    )


def _summary(input_tokens: int, output_tokens: int) -> UsageSummary:
    cost = _cost_usd(input_tokens, output_tokens)
    return UsageSummary(input_tokens, output_tokens, cost, cost * settings.usd_to_php)


class AbuseStore(Protocol):
    backend: str

    async def check_rate(
        self, scope: str, key: str, limit: int, window_seconds: int = 60
    ) -> bool: ...

    async def record_usage(self, feature: str, input_tokens: int, output_tokens: int) -> None: ...

    async def usage_today(self, feature: str = "chat") -> UsageSummary: ...

    async def budget_exceeded(self, feature: str = "chat") -> bool: ...

    async def kill_switch(self) -> bool: ...

    async def set_kill_switch(self, enabled: bool) -> None: ...

    async def close(self) -> None: ...


class MemoryAbuseStore:
    """Development/test fallback. Production uses Postgres."""

    backend = "memory"

    def __init__(self) -> None:
        self._rates: dict[tuple[str, str, int], int] = {}
        self._usage: dict[date, tuple[int, int]] = {}
        self._kill = False

    async def check_rate(
        self, scope: str, key: str, limit: int, window_seconds: int = 60
    ) -> bool:
        window = int(time.time() // window_seconds) * window_seconds
        bucket = (scope, key, window)
        count = self._rates.get(bucket, 0) + 1
        self._rates[bucket] = count
        return count > limit

    async def record_usage(self, feature: str, input_tokens: int, output_tokens: int) -> None:
        current = self._usage.get(date.today(), (0, 0))
        self._usage[date.today()] = (
            current[0] + max(0, input_tokens),
            current[1] + max(0, output_tokens),
        )

    async def usage_today(self, feature: str = "chat") -> UsageSummary:
        input_tokens, output_tokens = self._usage.get(date.today(), (0, 0))
        return _summary(input_tokens, output_tokens)

    async def budget_exceeded(self, feature: str = "chat") -> bool:
        return (await self.usage_today(feature)).cost_usd >= settings.daily_ai_budget_usd

    async def kill_switch(self) -> bool:
        return self._kill

    async def set_kill_switch(self, enabled: bool) -> None:
        self._kill = enabled

    async def close(self) -> None:
        return None


class PostgresAbuseStore:
    backend = "postgres"

    def __init__(self, url: str) -> None:
        self._url = url
        self._pool: AsyncConnectionPool | None = None

    async def open(self) -> None:
        self._pool = AsyncConnectionPool(
            self._url,
            min_size=1,
            max_size=4,
            kwargs={"autocommit": True},
            open=False,
        )
        await self._pool.open()
        await self._pool.wait()
        await self._setup()

    async def _setup(self) -> None:
        assert self._pool is not None
        async with self._pool.connection() as conn:
            await conn.execute("CREATE SCHEMA IF NOT EXISTS agent")
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS agent.rate_limits (
                  scope text NOT NULL,
                  key text NOT NULL,
                  window_start timestamptz NOT NULL,
                  count integer NOT NULL DEFAULT 0,
                  PRIMARY KEY (scope, key, window_start)
                )
                """
            )
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS agent.ai_usage_daily (
                  day date NOT NULL,
                  feature text NOT NULL,
                  input_tokens bigint NOT NULL DEFAULT 0,
                  output_tokens bigint NOT NULL DEFAULT 0,
                  cost_usd_micros bigint NOT NULL DEFAULT 0,
                  PRIMARY KEY (day, feature)
                )
                """
            )
            await conn.execute(
                """
                CREATE TABLE IF NOT EXISTS agent.settings (
                  key text PRIMARY KEY,
                  value text NOT NULL
                )
                """
            )
            await conn.execute(
                """
                INSERT INTO agent.settings (key, value) VALUES ('chat_enabled', 'true')
                ON CONFLICT (key) DO NOTHING
                """
            )

    async def check_rate(
        self, scope: str, key: str, limit: int, window_seconds: int = 60
    ) -> bool:
        assert self._pool is not None
        async with self._pool.connection() as conn:
            result = await conn.execute(
                """
                INSERT INTO agent.rate_limits (scope, key, window_start, count)
                VALUES (
                  %s, %s,
                  to_timestamp(floor(extract(epoch from now()) / %s) * %s),
                  1
                )
                ON CONFLICT (scope, key, window_start)
                DO UPDATE SET count = agent.rate_limits.count + 1
                RETURNING count
                """,
                (scope, key, window_seconds, window_seconds),
            )
            row = await result.fetchone()
        return bool(row is not None and int(row[0]) > limit)

    async def record_usage(self, feature: str, input_tokens: int, output_tokens: int) -> None:
        assert self._pool is not None
        cost_micros = int(_cost_usd(max(0, input_tokens), max(0, output_tokens)) * 1_000_000)
        async with self._pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO agent.ai_usage_daily
                  (day, feature, input_tokens, output_tokens, cost_usd_micros)
                VALUES (current_date, %s, %s, %s, %s)
                ON CONFLICT (day, feature) DO UPDATE SET
                  input_tokens = agent.ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
                  output_tokens = agent.ai_usage_daily.output_tokens + EXCLUDED.output_tokens,
                  cost_usd_micros = agent.ai_usage_daily.cost_usd_micros + EXCLUDED.cost_usd_micros
                """,
                (feature, max(0, input_tokens), max(0, output_tokens), cost_micros),
            )

    async def usage_today(self, feature: str = "chat") -> UsageSummary:
        assert self._pool is not None
        async with self._pool.connection() as conn:
            result = await conn.execute(
                """
                SELECT COALESCE(SUM(input_tokens), 0),
                       COALESCE(SUM(output_tokens), 0),
                       COALESCE(SUM(cost_usd_micros), 0)
                  FROM agent.ai_usage_daily
                 WHERE day = current_date AND feature = %s
                """,
                (feature,),
            )
            row = await result.fetchone()
        if not row:
            return UsageSummary()
        input_tokens, output_tokens, cost_micros = (int(row[0]), int(row[1]), int(row[2]))
        cost = cost_micros / 1_000_000
        return UsageSummary(input_tokens, output_tokens, cost, cost * settings.usd_to_php)

    async def budget_exceeded(self, feature: str = "chat") -> bool:
        return (await self.usage_today(feature)).cost_usd >= settings.daily_ai_budget_usd

    async def kill_switch(self) -> bool:
        assert self._pool is not None
        async with self._pool.connection() as conn:
            result = await conn.execute(
                "SELECT value FROM agent.settings WHERE key = 'chat_enabled'"
            )
            row = await result.fetchone()
        if row is None:
            return False
        return str(row[0]).lower() != "true"

    async def set_kill_switch(self, enabled: bool) -> None:
        assert self._pool is not None
        async with self._pool.connection() as conn:
            await conn.execute(
                """
                INSERT INTO agent.settings (key, value) VALUES ('chat_enabled', %s)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
                """,
                ("false" if enabled else "true",),
            )

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None


_store: AbuseStore | None = None


async def configure_abuse_store() -> None:
    global _store
    url = settings.abuse_database_url or settings.checkpoint_database_url
    if url:
        try:
            store = PostgresAbuseStore(url)
            await store.open()
            _store = store
            logger.info("abuse store ready in Postgres")
            return
        except Exception:  # noqa: BLE001 - keep the local fallback
            logger.exception("Postgres abuse store failed; using in-memory limits")
    _store = MemoryAbuseStore()


def get_abuse_store() -> AbuseStore:
    global _store
    if _store is None:
        _store = MemoryAbuseStore()
    return _store


async def close_abuse_store() -> None:
    global _store
    if _store is not None:
        await _store.close()
        _store = None


async def record_usage(input_tokens: int, output_tokens: int, feature: str = "chat") -> None:
    await get_abuse_store().record_usage(feature, input_tokens, output_tokens)


async def admin_status() -> dict[str, Any]:
    store = get_abuse_store()
    usage = await store.usage_today()
    return {
        "backend": store.backend,
        "kill_switch": await store.kill_switch(),
        "budget_usd": settings.daily_ai_budget_usd,
        "usage": {
            "input_tokens": usage.input_tokens,
            "output_tokens": usage.output_tokens,
            "cost_usd": round(usage.cost_usd, 6),
            "cost_php": round(usage.cost_php, 4),
        },
    }


def reset_abuse_store_for_tests() -> None:
    global _store
    _store = None
