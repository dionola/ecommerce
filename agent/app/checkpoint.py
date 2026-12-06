from __future__ import annotations

import logging
from typing import Any

from langgraph.checkpoint.memory import MemorySaver
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

from app.config import settings
from app.graph import set_checkpointer

logger = logging.getLogger(__name__)
_manager: Any | None = None


async def configure_checkpointer() -> None:
    global _manager
    url = settings.checkpoint_database_url
    if not url:
        set_checkpointer(MemorySaver(), "memory")
        logger.warning("checkpoint_database_url is empty; using in-memory agent memory")
        return
    try:
        manager = AsyncPostgresSaver.from_conn_string(url)
        saver = await manager.__aenter__()
        await saver.setup()
        _manager = manager
        set_checkpointer(saver, "postgres")
        logger.info("agent checkpointer ready in Postgres")
    except Exception:  # noqa: BLE001 - startup must not hide the fallback
        logger.exception("Postgres checkpointer failed; falling back to in-memory memory")
        set_checkpointer(MemorySaver(), "memory-fallback")


async def close_checkpointer() -> None:
    global _manager
    if _manager is not None:
        await _manager.__aexit__(None, None, None)
        _manager = None
