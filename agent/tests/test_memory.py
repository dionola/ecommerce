from app.memory import history_for, remember


def test_history_is_isolated_per_session() -> None:
    remember("memory-a", "user", "hello")
    remember("memory-a", "assistant", "hi")
    remember("memory-b", "user", "other")

    assert history_for("memory-a") == [
        {"role": "user", "content": "hello"},
        {"role": "assistant", "content": "hi"},
    ]
    assert history_for("memory-b") == [{"role": "user", "content": "other"}]


def test_history_keeps_only_the_last_eight_messages() -> None:
    for index in range(10):
        remember("memory-capped", "user", str(index))

    history = history_for("memory-capped")
    assert len(history) == 8
    assert history[0]["content"] == "2"
    assert history[-1]["content"] == "9"
