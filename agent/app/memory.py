from collections import defaultdict, deque

History = dict[str, deque[dict[str, str]]]
_histories: History = defaultdict(lambda: deque(maxlen=8))


def remember(session_id: str, role: str, content: str) -> None:
    _histories[session_id].append({"role": role, "content": content})


def history_for(session_id: str) -> list[dict[str, str]]:
    return list(_histories[session_id])
