#!/usr/bin/env python3
"""
Deploy FamilyRelicRegistry.vy to Base Sepolia or Base Mainnet using web3.py.

Usage (from contracts/):
    .venv/bin/python scripts/deploy.py --network base-sepolia --dry-run
    .venv/bin/python scripts/deploy.py --network base-sepolia
    .venv/bin/python scripts/deploy.py --network base-mainnet          # asks for confirmation

`--dry-run` compiles the contract, validates configuration and ABI, and estimates
deployment gas (locally via titanoboa's EVM, plus eth_estimateGas when the RPC is
reachable). It NEVER signs or broadcasts a transaction.

Configuration is read from contracts/.env (see .env.example).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _compile import (  # noqa: E402
    CONTRACTS_DIR,
    EVM_VERSION,
    OPTIMIZE_LEVEL,
    build_standard_json_input,
    compile_registry,
    vyper_version,
)
from dotenv import load_dotenv  # noqa: E402
from eth_abi import encode as abi_encode  # noqa: E402
from eth_account import Account  # noqa: E402
from web3 import Web3  # noqa: E402

NETWORKS: dict[str, dict[str, Any]] = {
    "base-sepolia": {"chain_id": 84532, "rpc_env": "BASE_SEPOLIA_RPC_URL", "explorer": "https://sepolia.basescan.org"},
    "base-mainnet": {"chain_id": 8453, "rpc_env": "BASE_MAINNET_RPC_URL", "explorer": "https://basescan.org"},
}

MAX_MINT_FEE_WEI = 10**17  # 0.1 ETH (must match FamilyRelicRegistry.MAX_MINT_FEE)

REQUIRED_ABI_FUNCTIONS = {
    "create_relic",
    "publish_edition",
    "set_mirror_uri",
    "seal_relic",
    "revoke_relic",
    "set_co_guardian",
    "renounce_co_guardian",
    "offer_keepership",
    "cancel_keepership_offer",
    "accept_keepership",
    "initiate_inheritance",
    "cancel_inheritance",
    "finalize_inheritance",
    "get_keeper_relics",
    "get_guardian_relics",
    "get_relics",
    "get_claims",
    "relics",
    "claims",
    "pending_keepers",
    "set_mint_fee",
    "set_treasury",
    "transfer_admin",
    "accept_admin",
    "pending_admin",
    "accrued_fees",
    "withdraw_fees",
}
FORBIDDEN_ABI_FUNCTIONS = {
    "approve",
    "setApprovalForAll",
    "transferFrom",
    "safeTransferFrom",
    "getApproved",
    "isApprovedForAll",
    "transfer_keepership",
}

# Placeholder used ONLY for dry-run gas estimation when TREASURY_ADDRESS is unset.
DRY_RUN_PLACEHOLDER_TREASURY = "0x000000000000000000000000000000000000dEaD"


@dataclass
class DeployConfig:
    network: str
    chain_id: int
    rpc_url: str | None
    private_key: str | None
    treasury: str | None
    mint_fee_wei: int | None
    errors: list[str] = field(default_factory=list)

    @property
    def deployer_address(self) -> str | None:
        if not self.private_key:
            return None
        try:
            return Account.from_key(self.private_key).address
        except Exception:  # noqa: BLE001
            return None


def load_config(network: str) -> DeployConfig:
    load_dotenv(CONTRACTS_DIR / ".env")
    net = NETWORKS[network]
    errors: list[str] = []

    rpc_url = os.getenv(net["rpc_env"]) or None
    if not rpc_url:
        errors.append(f"{net['rpc_env']} is not set")

    private_key = os.getenv("DEPLOYER_PRIVATE_KEY") or None
    if not private_key:
        errors.append("DEPLOYER_PRIVATE_KEY is not set")
    else:
        try:
            Account.from_key(private_key)
        except Exception:  # noqa: BLE001
            errors.append("DEPLOYER_PRIVATE_KEY is not a valid 32-byte hex private key")

    treasury = os.getenv("TREASURY_ADDRESS") or None
    if not treasury:
        errors.append("TREASURY_ADDRESS is not set")
    elif not Web3.is_address(treasury):
        errors.append("TREASURY_ADDRESS is not a valid address")
    elif int(treasury, 16) == 0:
        errors.append("TREASURY_ADDRESS must not be the zero address")
    else:
        treasury = Web3.to_checksum_address(treasury)

    mint_fee_raw = os.getenv("MINT_FEE_WEI", "0").strip() or "0"
    mint_fee_wei: int | None
    try:
        mint_fee_wei = int(mint_fee_raw)
        if mint_fee_wei < 0 or mint_fee_wei > MAX_MINT_FEE_WEI:
            raise ValueError
    except ValueError:
        mint_fee_wei = None
        errors.append(f"MINT_FEE_WEI must be an integer between 0 and {MAX_MINT_FEE_WEI} wei (0.1 ETH)")

    return DeployConfig(
        network=network,
        chain_id=net["chain_id"],
        rpc_url=rpc_url,
        private_key=private_key,
        treasury=treasury if treasury and Web3.is_checksum_address(treasury) else None,
        mint_fee_wei=mint_fee_wei,
        errors=errors,
    )


def validate_abi(abi: list[dict[str, Any]]) -> list[str]:
    names = {e.get("name") for e in abi if e.get("type") == "function"}
    problems = []
    missing = REQUIRED_ABI_FUNCTIONS - names
    if missing:
        problems.append(f"ABI missing required functions: {sorted(missing)}")
    leaked = FORBIDDEN_ABI_FUNCTIONS & names
    if leaked:
        problems.append(f"ABI exposes forbidden functions: {sorted(leaked)}")
    ctor = [e for e in abi if e.get("type") == "constructor"]
    if not ctor or [i["type"] for i in ctor[0].get("inputs", [])] != ["address", "uint256"]:
        problems.append("constructor signature must be (address treasury, uint256 mint_fee)")
    return problems


def encode_constructor_args(treasury: str, mint_fee_wei: int) -> str:
    return "0x" + abi_encode(["address", "uint256"], [treasury, mint_fee_wei]).hex()


def format_tx_hash(raw_hex: str) -> str:
    return raw_hex if raw_hex.startswith("0x") else f"0x{raw_hex}"


def build_init_code(bytecode: str, treasury: str, mint_fee_wei: int) -> bytes:
    return bytes.fromhex(bytecode[2:]) + abi_encode(["address", "uint256"], [treasury, mint_fee_wei])


def write_deployment_artifacts(
    out_dir: Path,
    network: str,
    entry: dict[str, Any],
    solc_input: dict[str, Any],
) -> tuple[Path, Path]:
    """
    Write `<network>.json` (preserving prior deployments in `history`) and the
    sibling `<network>.solc-input.json` standard-JSON verification file.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    deployment_path = out_dir / f"{network}.json"
    solc_input_path = out_dir / f"{network}.solc-input.json"

    history: list[dict[str, Any]] = []
    if deployment_path.exists():
        existing = json.loads(deployment_path.read_text(encoding="utf-8"))
        if isinstance(existing, dict):
            prior_history = existing.get("history")
            if isinstance(prior_history, list):
                history.extend(prior_history)
            if "address" in existing:
                archived = {k: v for k, v in existing.items() if k != "history"}
                history.append(archived)

    payload = {
        **entry,
        "tx_hash": format_tx_hash(str(entry["tx_hash"])),
        "verification_input": solc_input_path.name,
        "history": history,
    }
    deployment_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    solc_input_path.write_text(json.dumps(solc_input, indent=2) + "\n", encoding="utf-8")
    return deployment_path, solc_input_path


def intrinsic_create_gas(init_code: bytes) -> int:
    """Intrinsic gas for a contract-creation tx (base + create + calldata + EIP-3860 initcode words)."""
    calldata = sum(4 if b == 0 else 16 for b in init_code)
    words = (len(init_code) + 31) // 32
    return 21_000 + 32_000 + calldata + 2 * words


def estimate_local_gas(init_code: bytes) -> int:
    """Execute the deployment in titanoboa's local EVM (no network) and return approximate total gas."""
    import boa  # imported lazily: only needed for offline estimation

    with boa.env.anchor():
        deployer = boa.env.generate_address("dry-run-deployer")
        boa.env.set_balance(deployer, 10**21)
        _addr, computation = boa.env.deploy(sender=deployer, bytecode=init_code)
        if computation.is_error:
            raise RuntimeError(f"local deployment reverted: {computation.error}")
        return computation.get_gas_used() + intrinsic_create_gas(init_code)


def connect(rpc_url: str, expected_chain_id: int) -> Web3:
    w3 = Web3(Web3.HTTPProvider(rpc_url, request_kwargs={"timeout": 15}))
    if not w3.is_connected():
        raise ConnectionError(f"could not connect to RPC {rpc_url}")
    chain_id = w3.eth.chain_id
    if chain_id != expected_chain_id:
        raise ValueError(f"RPC chain id {chain_id} does not match expected {expected_chain_id}")
    return w3


def main() -> int:
    parser = argparse.ArgumentParser(description="Deploy FamilyRelicRegistry to Base.")
    parser.add_argument("--network", choices=sorted(NETWORKS), required=True)
    parser.add_argument("--dry-run", action="store_true", help="compile, validate, and estimate only; never broadcast")
    parser.add_argument("--yes", action="store_true", help="skip interactive confirmation for base-mainnet")
    args = parser.parse_args()

    print(f"== FamilyRelicRegistry deployment ({args.network}{', DRY RUN' if args.dry_run else ''}) ==")
    print(f"vyper {vyper_version()} (evm={EVM_VERSION}, optimize={OPTIMIZE_LEVEL})")

    abi, bytecode, compiler_warnings = compile_registry()
    print(f"compiled: {(len(bytecode) - 2) // 2} bytes of init bytecode")
    print(f"compiler warnings: {len(compiler_warnings) or 'none'}")
    for w in compiler_warnings:
        print(f"  - {w}")

    abi_problems = validate_abi(abi)
    if abi_problems:
        for p in abi_problems:
            print(f"ABI error: {p}", file=sys.stderr)
        return 1
    print(f"ABI ok: {sum(1 for e in abi if e.get('type') == 'function')} functions, no forbidden methods")

    cfg = load_config(args.network)
    if cfg.errors:
        label = "config warnings (would block a real deployment)" if args.dry_run else "config errors"
        print(f"{label}:")
        for e in cfg.errors:
            print(f"  - {e}")
        if not args.dry_run:
            return 1
    else:
        print("config ok")

    treasury = cfg.treasury or DRY_RUN_PLACEHOLDER_TREASURY
    mint_fee = cfg.mint_fee_wei if cfg.mint_fee_wei is not None else 0
    print(f"constructor args: treasury={treasury}{' (placeholder)' if cfg.treasury is None else ''}, mint_fee={mint_fee} wei")
    print(f"encoded constructor args: {encode_constructor_args(treasury, mint_fee)}")
    if cfg.deployer_address:
        print(f"deployer / admin: {cfg.deployer_address}")

    init_code = build_init_code(bytecode, treasury, mint_fee)
    local_gas = estimate_local_gas(init_code)
    print(f"local EVM gas estimate (approx.): {local_gas:,}")

    w3: Web3 | None = None
    if cfg.rpc_url:
        try:
            w3 = connect(cfg.rpc_url, cfg.chain_id)
            print(f"rpc connected: chain id {cfg.chain_id}, block {w3.eth.block_number}")
        except Exception as exc:  # noqa: BLE001
            print(f"rpc unavailable: {exc}")
            if not args.dry_run:
                return 1

    if w3 is not None:
        estimate_from = cfg.deployer_address or treasury
        try:
            rpc_gas = w3.eth.estimate_gas({"from": estimate_from, "data": "0x" + init_code.hex()})
            gas_price = w3.eth.gas_price
            print(f"rpc eth_estimateGas: {rpc_gas:,}")
            print(f"current gas price: {Web3.from_wei(gas_price, 'gwei')} gwei")
            print(f"estimated deployment cost: {Web3.from_wei(rpc_gas * gas_price, 'ether')} ETH")
        except Exception as exc:  # noqa: BLE001
            print(f"rpc estimate failed: {exc}")
            if not args.dry_run:
                return 1

    if args.dry_run:
        print("dry run complete: no transaction was signed or broadcast.")
        return 0

    # ------------------------------------------------------------------ real deploy
    assert w3 is not None and cfg.private_key and cfg.treasury and cfg.mint_fee_wei is not None
    if args.network == "base-mainnet" and not args.yes:
        answer = input("Deploy to Base MAINNET? This spends real ETH. Type 'deploy' to continue: ")
        if answer.strip() != "deploy":
            print("aborted.")
            return 1

    account = Account.from_key(cfg.private_key)
    contract = w3.eth.contract(abi=abi, bytecode=bytecode)
    tx = contract.constructor(cfg.treasury, cfg.mint_fee_wei).build_transaction(
        {
            "from": account.address,
            "nonce": w3.eth.get_transaction_count(account.address),
            "chainId": cfg.chain_id,
        }
    )
    signed = account.sign_transaction(tx)
    tx_hash = w3.eth.send_raw_transaction(signed.raw_transaction)
    tx_hash_hex = format_tx_hash(tx_hash.hex())
    print(f"sent deployment tx: {tx_hash_hex}")
    receipt = w3.eth.wait_for_transaction_receipt(tx_hash, timeout=300)
    if receipt.status != 1:
        print("deployment reverted", file=sys.stderr)
        return 1

    address = receipt.contractAddress
    print(f"deployed FamilyRelicRegistry at {address} (gas used {receipt.gasUsed:,})")
    print(f"explorer: {NETWORKS[args.network]['explorer']}/address/{address}")

    solc_input = build_standard_json_input()
    entry = {
        "network": args.network,
        "chain_id": cfg.chain_id,
        "address": address,
        "tx_hash": tx_hash_hex,
        "block_number": receipt.blockNumber,
        "admin": account.address,
        "treasury": cfg.treasury,
        "mint_fee_wei": cfg.mint_fee_wei,
        "vyper_version": vyper_version(),
        "evm_version": EVM_VERSION,
        "optimize": OPTIMIZE_LEVEL,
        "constructor_args": encode_constructor_args(cfg.treasury, cfg.mint_fee_wei),
    }
    dep_path, solc_path = write_deployment_artifacts(
        CONTRACTS_DIR / "deployments",
        args.network,
        entry,
        solc_input,
    )
    print(f"wrote deployment record: {dep_path.relative_to(CONTRACTS_DIR.parent)}")
    print(f"wrote verification input: {solc_path.relative_to(CONTRACTS_DIR.parent)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
