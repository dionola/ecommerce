from typing import Any

from app import checkpoint
from app.config import settings


class FakeSaver:
    def __init__(self) -> None:
        self.setup_called = False

    async def setup(self) -> None:
        self.setup_called = True


class FakeManager:
    def __init__(self, saver: FakeSaver) -> None:
        self.saver = saver
        self.exited = False

    async def __aenter__(self) -> FakeSaver:
        return self.saver

    async def __aexit__(self, *args: Any) -> None:
        self.exited = True


async def test_empty_url_uses_memory(monkeypatch: Any) -> None:
    calls: list[tuple[object, str]] = []
    monkeypatch.setattr(settings, "checkpoint_database_url", "")
    monkeypatch.setattr(
        checkpoint,
        "set_checkpointer",
        lambda saver, backend: calls.append((saver, backend)),
    )

    await checkpoint.configure_checkpointer()

    assert calls and calls[0][1] == "memory"


async def test_postgres_checkpointer_is_set_up_and_closed(monkeypatch: Any) -> None:
    saver = FakeSaver()
    manager = FakeManager(saver)
    calls: list[tuple[object, str]] = []
    monkeypatch.setattr(settings, "checkpoint_database_url", "postgresql://example/db")
    monkeypatch.setattr(
        checkpoint.AsyncPostgresSaver,
        "from_conn_string",
        classmethod(lambda cls, url: manager),
    )
    monkeypatch.setattr(
        checkpoint,
        "set_checkpointer",
        lambda instance, backend: calls.append((instance, backend)),
    )

    await checkpoint.configure_checkpointer()
    assert saver.setup_called is True
    assert calls[0][1] == "postgres"

    await checkpoint.close_checkpointer()
    assert manager.exited is True


async def test_postgres_failure_falls_back_to_memory(monkeypatch: Any) -> None:
    calls: list[tuple[object, str]] = []
    monkeypatch.setattr(settings, "checkpoint_database_url", "postgresql://example/db")
    monkeypatch.setattr(
        checkpoint.AsyncPostgresSaver,
        "from_conn_string",
        classmethod(lambda cls, url: (_ for _ in ()).throw(RuntimeError("no db"))),
    )
    monkeypatch.setattr(
        checkpoint,
        "set_checkpointer",
        lambda saver, backend: calls.append((saver, backend)),
    )

    await checkpoint.configure_checkpointer()

    assert calls and calls[0][1] == "memory-fallback"
