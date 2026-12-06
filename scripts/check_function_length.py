#!/usr/bin/env python3
"""Fail when a Python function is longer than the project limit.

The project gate is 100 lines per function. This is deliberately separate from
ruff's PLR0915 ("too many statements"): a function can be 120 short lines and
still be too long to review.
"""

from __future__ import annotations

import argparse
import ast
import sys
from pathlib import Path

DEFAULT_MAX_LINES = 100


def functions(path: Path) -> list[tuple[str, int, int]]:
    """Return (name, start_line, length) for every function in a file."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[tuple[str, int, int]] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            length = (node.end_lineno or node.lineno) - node.lineno + 1
            found.append((node.name, node.lineno, length))
    return found


def check(paths: list[Path], max_lines: int) -> list[str]:
    failures: list[str] = []
    for path in paths:
        if path.is_dir():
            files = sorted(path.rglob("*.py"))
        else:
            files = [path]
        for file in files:
            for name, line, length in functions(file):
                if length > max_lines:
                    failures.append(f"{file}:{line}: {name}() is {length} lines (limit {max_lines})")
    return failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", nargs="*", default=["agent/app"], help="Files or directories")
    parser.add_argument("--max-lines", type=int, default=DEFAULT_MAX_LINES)
    args = parser.parse_args()

    paths = [Path(item) for item in (args.paths or ["agent/app"])]
    missing = [str(path) for path in paths if not path.exists()]
    if missing:
        print(f"path not found: {', '.join(missing)}", file=sys.stderr)
        return 2

    failures = check(paths, args.max_lines)
    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print(f"function length OK (<= {args.max_lines} lines)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
