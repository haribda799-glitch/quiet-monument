#!/usr/bin/env python3
"""
Compile FamilyRelicRegistry.vy (pinned Vyper 0.4.3) and write its ABI to
contracts/abi/FamilyRelicRegistry.json. Optionally emit BaseScan standard-JSON
verification input via --solc-json <path>.

Usage (from repo root or contracts/):
    contracts/.venv/bin/python contracts/scripts/export_abi.py
    contracts/.venv/bin/python contracts/scripts/export_abi.py --solc-json /tmp/solc-input.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _compile import (  # noqa: E402
    ABI_PATH,
    CONTRACTS_DIR,
    EVM_VERSION,
    OPTIMIZE_LEVEL,
    build_standard_json_input,
    compile_registry,
    vyper_version,
)

FORBIDDEN_METHODS = {
    "approve",
    "setApprovalForAll",
    "transferFrom",
    "safeTransferFrom",
    "getApproved",
    "isApprovedForAll",
    "transfer_keepership",
}


def main() -> int:
    parser = argparse.ArgumentParser(description="Export FamilyRelicRegistry ABI (and optional solc JSON).")
    parser.add_argument(
        "--solc-json",
        type=Path,
        default=None,
        help="Optional output path for the BaseScan standard-JSON verification input.",
    )
    args = parser.parse_args()

    abi, bytecode, compiler_warnings = compile_registry()

    names = {entry.get("name") for entry in abi}
    leaked = names & FORBIDDEN_METHODS
    if leaked:
        print(f"error: ABI exposes forbidden methods: {sorted(leaked)}", file=sys.stderr)
        return 1

    ABI_PATH.parent.mkdir(parents=True, exist_ok=True)
    ABI_PATH.write_text(json.dumps(abi, indent=2) + "\n", encoding="utf-8")

    functions = sum(1 for e in abi if e.get("type") == "function")
    events = sum(1 for e in abi if e.get("type") == "event")
    init_bytes = (len(bytecode) - 2) // 2
    print(f"vyper {vyper_version()} (evm={EVM_VERSION}, optimize={OPTIMIZE_LEVEL})")
    print(f"initcode bytes: {init_bytes}")
    print(f"wrote {ABI_PATH.relative_to(CONTRACTS_DIR.parent)} ({functions} functions, {events} events)")

    if args.solc_json is not None:
        solc_input = build_standard_json_input()
        args.solc_json.parent.mkdir(parents=True, exist_ok=True)
        args.solc_json.write_text(json.dumps(solc_input, indent=2) + "\n", encoding="utf-8")
        print(f"wrote standard-JSON verification input to {args.solc_json}")

    if compiler_warnings:
        print(f"compiler warnings ({len(compiler_warnings)}):")
        for w in compiler_warnings:
            print(f"  - {w}")
    else:
        print("compiler warnings: none")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
