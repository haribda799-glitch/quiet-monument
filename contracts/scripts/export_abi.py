#!/usr/bin/env python3
"""
Compile FamilyRelicRegistry.vy and write its ABI to contracts/abi/FamilyRelicRegistry.json.

Usage (from repo root or contracts/):
    contracts/.venv/bin/python contracts/scripts/export_abi.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _compile import ABI_PATH, CONTRACTS_DIR, compile_registry, vyper_version  # noqa: E402

FORBIDDEN_ERC721 = {"approve", "setApprovalForAll", "transferFrom", "safeTransferFrom"}


def main() -> int:
    abi, _bytecode, compiler_warnings = compile_registry()

    names = {entry.get("name") for entry in abi}
    leaked = names & FORBIDDEN_ERC721
    if leaked:
        print(f"error: ABI exposes forbidden tradable methods: {sorted(leaked)}", file=sys.stderr)
        return 1

    ABI_PATH.parent.mkdir(parents=True, exist_ok=True)
    ABI_PATH.write_text(json.dumps(abi, indent=2) + "\n", encoding="utf-8")

    functions = sum(1 for e in abi if e.get("type") == "function")
    events = sum(1 for e in abi if e.get("type") == "event")
    print(f"vyper {vyper_version()}")
    print(f"wrote {ABI_PATH.relative_to(CONTRACTS_DIR.parent)} ({functions} functions, {events} events)")
    if compiler_warnings:
        print(f"compiler warnings ({len(compiler_warnings)}):")
        for w in compiler_warnings:
            print(f"  - {w}")
    else:
        print("compiler warnings: none")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
