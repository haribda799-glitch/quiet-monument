"""Shared Vyper compilation helpers for Quiet Monument contract scripts."""

from __future__ import annotations

import warnings
from pathlib import Path
from typing import Any

import vyper
from vyper.compiler import compile_code

CONTRACTS_DIR = Path(__file__).resolve().parents[1]
CONTRACT_PATH = CONTRACTS_DIR / "src" / "FamilyRelicRegistry.vy"
ABI_PATH = CONTRACTS_DIR / "abi" / "FamilyRelicRegistry.json"


def compile_registry() -> tuple[list[dict[str, Any]], str, list[str]]:
    """Compile FamilyRelicRegistry.vy and return (abi, bytecode_hex, compiler_warnings)."""
    source = CONTRACT_PATH.read_text(encoding="utf-8")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        out = compile_code(
            source,
            contract_path=str(CONTRACT_PATH.relative_to(CONTRACTS_DIR)),
            output_formats=["abi", "bytecode"],
        )
    compiler_warnings = [str(w.message) for w in caught]
    bytecode = out["bytecode"]
    if not bytecode.startswith("0x"):
        bytecode = "0x" + bytecode
    return out["abi"], bytecode, compiler_warnings


def vyper_version() -> str:
    return vyper.__version__
