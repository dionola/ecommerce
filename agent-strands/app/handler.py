"""Lambda handler: shopper message in, verified answer out.

Request (direct invoke payload, or Function URL JSON body) from the CMS
edge — the edge owns auth/session, Turnstile, rate limits and the daily
budget, and loads conversation history from Payload:

    {
      "message": "...", "channel": "web", "userId": "...",
      "history": [{"role": "user"|"assistant", "content": "..."}]
    }
    header: x-agent-identity: <cms-signed token>   (optional; signed-in only)

Response lines are NDJSON events (streaming invoke) or one JSON object
(direct invoke fallback):

    {"type": "citations", "citations": [...]}
    {"type": "text_delta", "text": "..."}
    {"type": "done", "answer": "...", "handoff": false, ...}

The customer id is taken ONLY from the verified identity token.
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.agent import HANDOFF_MESSAGE, AgentResult, select_runner
from app.config import Settings, load_settings
from app.guardrail import check_input, check_output
from app.identity import verify_agent_identity
from app.tools import ToolContext
from app.verifier import verify_answer

logger = logging.getLogger(__name__)

SAFE_MESSAGE = (
    "I couldn’t verify that answer against the store data, so I’ve stopped rather than "
    "risk giving you a wrong price or stock figure. I can connect you to a human."
)
FALLBACK_MESSAGE = "The assistant is unavailable right now. Please try again or contact support."


def _body(event: dict[str, Any]) -> dict[str, Any]:
    raw = event.get("body")
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return event if isinstance(event.get("message"), str) else {}


def _headers(event: dict[str, Any]) -> dict[str, str]:
    headers = event.get("headers") or {}
    return {str(k).lower(): str(v) for k, v in headers.items()}


def _history(body: dict[str, Any], limit: int) -> list[dict[str, str]]:
    turns = body.get("history") or []
    cleaned = [
        {"role": str(t.get("role")), "content": str(t.get("content"))[:2000]}
        for t in turns
        if isinstance(t, dict) and t.get("role") in ("user", "assistant") and t.get("content")
    ]
    return cleaned[-limit:]


def _safe_result(message: str) -> AgentResult:
    return AgentResult(answer=message, handoff=True)


def run_turn(
    body: dict[str, Any],
    event: dict[str, Any],
    settings: Settings,
    runner: Any | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Run one turn and return (stream events, final payload)."""
    message = str(body.get("message") or "")[:2000]
    if not message:
        payload = {"answer": FALLBACK_MESSAGE, "handoff": True, "blocked": True}
        return [], payload

    blocked = check_input(message)
    if blocked:
        payload = {"answer": blocked, "handoff": False, "blocked": True}
        return [{"type": "text_delta", "text": blocked}], payload

    token = _headers(event).get("x-agent-identity", "")
    customer_id = verify_agent_identity(token, settings.agent_identity_secret)
    ctx = ToolContext(
        settings=settings,
        channel=str(body.get("channel") or "web")[:40],
        user_id=str(body.get("userId") or "anonymous")[:200],
        customer_id=customer_id,
    )
    try:
        result = select_runner(settings, runner).run(
            ctx, _history(body, settings.max_history_turns), message
        )
    except Exception:
        logger.exception("strands_agent_failed")
        payload = {"answer": FALLBACK_MESSAGE, "handoff": True}
        return [{"type": "text_delta", "text": FALLBACK_MESSAGE}], payload

    answer = result.answer or (HANDOFF_MESSAGE if result.handoff else FALLBACK_MESSAGE)
    violation = check_output(answer)
    if violation:
        result = _safe_result(violation)
        answer = violation
    else:
        reason = verify_answer(answer, result.tool_results)
        if reason:
            logger.warning("strands_verifier_failed", extra={"reason": reason})
            result = _safe_result(SAFE_MESSAGE)
            answer = SAFE_MESSAGE

    events: list[dict[str, Any]] = []
    if result.citations:
        events.append({"type": "citations", "citations": result.citations})
    events.append({"type": "text_delta", "text": answer})
    payload = {
        "answer": answer,
        "handoff": result.handoff,
        "blocked": False,
        "citations": result.citations,
        "usage": result.usage,
        "tool_calls": [
            {"name": entry.get("tool")} for entry in result.tool_results
        ],
    }
    events.append({"type": "done", **payload})
    return events, payload


def _write_stream(context: Any, events: list[dict[str, Any]]) -> None:
    """Best-effort Lambda response streaming (InvokeWithResponseStream).

    The exact writer API differs across runtime versions; try the
    documented shapes in order. Callers using plain invoke ignore this.
    Raises only if a stream was clearly intended but unusable.
    """
    stream = getattr(context, "response_stream", None)
    if stream is None:
        raise RuntimeError("no response stream on lambda context")
    lines = [json.dumps(event) for event in events]

    def _emit(write: Any) -> None:
        for line in lines:
            write(line.encode("utf-8") + b"\n")

    try:
        from awslambda import streaming  # type: ignore[import-not-found]

        writer_factory = getattr(streaming, "streaming_response", None) or getattr(
            streaming, "ResponseStreamWriter", None
        )
        if writer_factory is not None:
            with writer_factory(stream) as writer:  # type: ignore[operator]
                _emit(writer.write)
            return
    except Exception:
        logger.debug("awslambda streaming helper unavailable", exc_info=True)
    _emit(stream.write)
    flush = getattr(stream, "flush", None)
    if callable(flush):
        flush()


def _event_lines(events: list[dict[str, Any]]) -> list[bytes]:
    return [(json.dumps(event) + "\n").encode("utf-8") for event in events]


def lambda_handler(event: dict[str, Any], context: Any = None) -> Any:
    settings = load_settings()
    records = event.get("Records")
    if isinstance(records, list) and records:
        # SQS event source (Meta webhook queue): partial-batch response.
        from app.meta_consumer import MetaConsumer

        return MetaConsumer(settings).process_records(records)
    body = _body(event)
    events, payload = run_turn(body, event, settings)
    if context is not None and getattr(context, "response_stream", None) is not None:
        try:
            _write_stream(context, events)
            return payload
        except Exception:
            logger.exception("response_stream_write_failed")
            # Last resort for streaming invocations: returning an iterable
            # of byte chunks is the other supported response-streaming
            # shape in the Python runtime. A dict here would fail the
            # invoke outright, losing the answer entirely.
            return iter(_event_lines(events))
    return payload
