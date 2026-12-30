"""Shared Vyper compilation helpers for Quiet Monument contract scripts."""

from __future__ import annotations

import warnings
from pathlib import Path
from typing import Any

import vyper
from vyper.compiler import compile_from_file_input
from vyper.compiler.input_bundle import FilesystemInputBundle
from vyper.compiler.settings import OptimizationLevel, Settings

EXPECTED_VYPER_VERSION = "0.4.3"
EVM_VERSION = "prague"
OPTIMIZE_LEVEL = "gas"

CONTRACTS_DIR = Path(__file__).resolve().parents[1]
CONTRACT_PATH = CONTRACTS_DIR / "src" / "FamilyRelicRegistry.vy"
CONTRACT_REL_PATH = CONTRACT_PATH.relative_to(CONTRACTS_DIR)
ABI_PATH = CONTRACTS_DIR / "abi" / "FamilyRelicRegistry.json"


def vyper_version() -> str:
    """Return the active Vyper version, refusing anything other than the pinned release."""
    actual = vyper.__version__
    if actual != EXPECTED_VYPER_VERSION:
        raise RuntimeError(
            f"expected pinned Vyper {EXPECTED_VYPER_VERSION}, got {actual}"
        )
    return actual


def _compiler_settings() -> Settings:
    return Settings(
        evm_version=EVM_VERSION,
        optimize=OptimizationLevel.from_string(OPTIMIZE_LEVEL),
    )


def _compile_outputs(output_formats: list[str]) -> tuple[dict[str, Any], list[str]]:
    vyper_version()
    bundle = FilesystemInputBundle([CONTRACTS_DIR])
    file_input = bundle.load_file(CONTRACT_REL_PATH)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        out = compile_from_file_input(
            file_input,
            input_bundle=bundle,
            settings=_compiler_settings(),
            output_formats=output_formats,
        )
    compiler_warnings = [str(w.message) for w in caught]
    return out, compiler_warnings


def compile_registry() -> tuple[list[dict[str, Any]], str, list[str]]:
    """Compile FamilyRelicRegistry.vy and return (abi, bytecode_hex, compiler_warnings)."""
    out, compiler_warnings = _compile_outputs(["abi", "bytecode"])
    bytecode = out["bytecode"]
    if not bytecode.startswith("0x"):
        bytecode = "0x" + bytecode
    return out["abi"], bytecode, compiler_warnings


def compile_registry_runtime() -> str:
    """Compile FamilyRelicRegistry.vy and return deployed runtime bytecode (0x-prefixed)."""
    out, _warnings = _compile_outputs(["bytecode_runtime"])
    runtime = out["bytecode_runtime"]
    if not runtime.startswith("0x"):
        runtime = "0x" + runtime
    return runtime


def build_standard_json_input() -> dict[str, Any]:
    """Generate the standard-JSON verification input (`solc_json`) for BaseScan."""
    out, _warnings = _compile_outputs(["solc_json"])
    return out["solc_json"]
