"""LLM judge for the captured RAG answers.

This runs from `agent/` so the provider layer and `.env` are the same ones the
agent uses. It never invents expected answers: it grades each answer only
against the citations and tool results captured by the eval harness.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from app.config import settings
from app.providers import ChatRequest, Message, ProviderError, build_provider

ROOT = Path(__file__).resolve().parents[2]
PROMPT_VERSION = "judge-v1"
SYSTEM = """You are a strict evaluator for a Philippine e-commerce support assistant.
You receive a user question, the assistant answer, citations, and tool results.
Grade only against the supplied context; do not use outside knowledge.
Return one JSON object and nothing else:
{"grounded": <bool>, "correct": <bool>, "score": <number 0..1>, "reason": "<short>"}
- grounded: every factual claim in the answer is supported by the citations/tool results.
- correct: the answer addresses the question without inventing policy, price,
  stock or delivery claims.
- score: 1.0 fully grounded and correct, 0.5 partial, 0.0 unsupported or wrong.
If the answer is a safe handoff because the context does not cover the question,
return grounded true, correct true, score 1.0."""


def _json_object(text: str) -> dict[str, Any] | None:
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        value = json.loads(cleaned)
    except ValueError:
        match = re.search(r"\{.*\}", cleaned, re.S)
        if not match:
            return None
        try:
            value = json.loads(match.group(0))
        except ValueError:
            return None
    return value if isinstance(value, dict) else None


def _clip(value: Any, limit: int = 4000) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= limit else f"{text[:limit]}…"


def _cost(input_tokens: int, output_tokens: int) -> float:
    return (
        input_tokens / 1_000_000 * settings.input_usd_per_million
        + output_tokens / 1_000_000 * settings.output_usd_per_million
    )


def _case_prompt(row: dict[str, Any]) -> str:
    return json.dumps(
        {
            "question": row.get("question") or row.get("messages") or "",
            "answer": row.get("answer") or "",
            "citations": row.get("citations") or [],
            "tool_results": row.get("toolResults") or [],
        },
        ensure_ascii=False,
    )


def _judgeable(row: dict[str, Any]) -> bool:
    if row.get("error"):
        return False
    if row.get("expectHandoff"):
        return False
    return bool(str(row.get("answer") or "").strip())


async def judge_case(provider: Any, row: dict[str, Any]) -> dict[str, Any]:
    prompt = _case_prompt(row)
    request = ChatRequest(
        messages=[Message(role="user", content=_clip(prompt))],
        system=SYSTEM,
        tools=[],
        max_tokens=400,
        temperature=0.0,
    )
    response = await provider.complete(request)
    parsed = _json_object(response.text)
    usage = response.usage
    cost = _cost(usage.input_tokens, usage.output_tokens)
    if parsed is None:
        return {
            "id": row.get("id"),
            "judged": False,
            "error": "judge returned non-JSON",
            "raw": response.text[:500],
            "provider": response.provider,
            "model": response.model,
            "costUsd": round(cost, 8),
        }
    grounded = bool(parsed.get("grounded"))
    correct = bool(parsed.get("correct"))
    try:
        score = float(parsed.get("score"))
    except (TypeError, ValueError):
        score = 0.0
    return {
        "id": row.get("id"),
        "question": row.get("question") or row.get("messages"),
        "judged": True,
        "grounded": grounded,
        "correct": correct,
        "score": max(0.0, min(1.0, score)),
        "reason": str(parsed.get("reason") or "")[:500],
        "passed": grounded and correct,
        "provider": response.provider,
        "model": response.model,
        "inputTokens": usage.input_tokens,
        "outputTokens": usage.output_tokens,
        "costUsd": round(cost, 8),
        "costPhp": round(cost * settings.usd_to_php, 6),
    }


def _write(result: dict[str, Any], output_dir: Path) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = (
        str(result["generatedAt"])
        .replace(":", "-")
        .replace(".", "-")
        .replace("+", "-")
    )
    path = output_dir / f"judge-{stamp}.json"
    payload = json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    path.write_text(payload)
    (output_dir / "latest-judge.json").write_text(payload)
    return path


async def main() -> int:  # noqa: C901 - one CLI orchestration function
    parser = argparse.ArgumentParser(description="LLM-judge captured RAG answers")
    parser.add_argument(
        "--input",
        default=str(ROOT / "evals/results/latest-agent.json"),
        help="agent result JSON from evals/agent/run.mjs",
    )
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument(
        "--budget-usd",
        type=float,
        default=float(os.environ.get("JUDGE_BUDGET_USD", "1.0")),
    )
    parser.add_argument(
        "--output-dir",
        default=str(ROOT / "evals/results"),
    )
    args = parser.parse_args()

    input_path = Path(args.input)
    if not input_path.is_absolute():
        input_path = ROOT / input_path
    result = json.loads(input_path.read_text())
    rows = [
        row
        for row in (result.get("details", {}).get("rag") or [])
        if _judgeable(row)
    ]
    if args.limit > 0:
        rows = rows[: args.limit]

    generated_at = datetime.now(UTC).isoformat()
    if result.get("meta", {}).get("mode") != "real" or not rows:
        reason = (
            "input is a mock or skipped run; a real-model agent run is required"
            if result.get("meta", {}).get("mode") != "real"
            else "no judgeable RAG rows in the input"
        )
        payload = {
            "generatedAt": generated_at,
            "mode": "skipped",
            "input": str(input_path),
            "promptVersion": PROMPT_VERSION,
            "reason": reason,
        }
        path = _write(payload, Path(args.output_dir))
        print(json.dumps({**payload, "file": str(path)}, indent=2))
        return 1 if os.environ.get("EVAL_REQUIRE_REAL") == "1" else 0

    provider = build_provider()
    if provider.name == "mock":
        payload = {
            "generatedAt": generated_at,
            "mode": "skipped",
            "input": str(input_path),
            "promptVersion": PROMPT_VERSION,
            "reason": "the judge provider is the mock provider; set a real LLM_PROVIDER",
        }
        path = _write(payload, Path(args.output_dir))
        print(json.dumps({**payload, "file": str(path)}, indent=2))
        return 1 if os.environ.get("EVAL_REQUIRE_REAL") == "1" else 0

    budget = {
        "capUsd": args.budget_usd,
        "spentUsd": 0.0,
        "hit": False,
    }
    details: list[dict[str, Any]] = []
    consecutive_errors = 0

    for row in rows:
        if budget["spentUsd"] >= budget["capUsd"]:
            budget["hit"] = True
            break
        try:
            judged = await judge_case(provider, row)
            consecutive_errors = 0
        except ProviderError as error:
            consecutive_errors += 1
            details.append(
                {
                    "id": row.get("id"),
                    "judged": False,
                    "error": f"{error.kind}: {error}",
                }
            )
            if consecutive_errors >= 3:
                break
            continue
        budget["spentUsd"] = round(budget["spentUsd"] + judged.get("costUsd", 0), 8)
        details.append(judged)

    judged_rows = [row for row in details if row.get("judged")]
    total = len(judged_rows)
    grounded = sum(1 for row in judged_rows if row.get("grounded"))
    correct = sum(1 for row in judged_rows if row.get("correct"))
    scores = [row.get("score", 0.0) for row in judged_rows]
    payload = {
        "generatedAt": generated_at,
        "mode": "real",
        "input": str(input_path),
        "promptVersion": PROMPT_VERSION,
        "provider": provider.name,
        "model": provider.model,
        "datasetVersion": result.get("meta", {}).get("datasetVersion"),
        "agent": {
            "provider": result.get("meta", {}).get("provider"),
            "model": result.get("meta", {}).get("model"),
            "label": result.get("meta", {}).get("label"),
        },
        "budget": budget,
        "cases": len(rows),
        "judged": total,
        "groundedRate": round(grounded / total, 4) if total else None,
        "correctRate": round(correct / total, 4) if total else None,
        "averageScore": round(sum(scores) / total, 4) if total else None,
        "errors": sum(1 for row in details if not row.get("judged")),
        "details": details,
    }
    path = _write(payload, Path(args.output_dir))
    print(
        json.dumps(
            {
                "file": str(path),
                "provider": payload["provider"],
                "model": payload["model"],
                "cases": payload["cases"],
                "judged": payload["judged"],
                "groundedRate": payload["groundedRate"],
                "correctRate": payload["correctRate"],
                "averageScore": payload["averageScore"],
                "budget": payload["budget"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
