"""
FamilyRelicRegistry.vy v2 — titanoboa + pytest suite.

Covers:
- Full event assertions (fields + raw EVM indexed topics) for all 16 events
- Two-step keepership transfer (offer / cancel / accept) & anti-spam (H-1, L-3)
- Keeper proof-of-life automatic claim cancellation (H-2)
- Revoked relics freeing keeper & guardian slots while staying readable (M-1)
- On-chain co-guardian index, renounce_co_guardian, batched views (M-2, M-4)
- Two-step admin transfer, MAX_MINT_FEE cap, pull-payment treasury & reentrancy (M-3)
- Sealed mirror immutability rule (L-4)
- Non-existent relic_id (0 & out-of-range) and non-payable checks
- URI 256-byte bounds, realistic ar:// / 0g:// pointers, and multi-byte UTF-8
- Timestamp invariants (created_at immutable, updated_at advances)
- ABI sync guard, BaseScan standard-JSON round-trip, and deploy artifact persistence
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import boa
import pytest
from eth_abi import decode as abi_decode
from web3 import Web3

from conftest import CONTRACT_PATH

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import _compile  # noqa: E402
import deploy as deploy_script  # noqa: E402

ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
ZERO_HASH = b"\x00" * 32

STATUS_ACTIVE = 1
STATUS_SEALED = 2
STATUS_REVOKED = 3
DEFAULT_TIMELOCK = 2_592_000
MAX_RELICS_PER_KEEPER = 256
MAX_BATCH_QUERY = 64
MAX_MINT_FEE = 10**17  # 0.1 ETH

EVENT_SIGNATURES: dict[str, str] = {
    "RelicCreated": "RelicCreated(uint256,address,address,string,string,bytes32,uint32)",
    "EditionPublished": "EditionPublished(uint256,address,uint32,string,string,bytes32)",
    "MirrorUriUpdated": "MirrorUriUpdated(uint256,address,string)",
    "RelicSealed": "RelicSealed(uint256,address)",
    "RelicRevoked": "RelicRevoked(uint256,address)",
    "CoGuardianUpdated": "CoGuardianUpdated(uint256,address,address)",
    "KeepershipOffered": "KeepershipOffered(uint256,address,address)",
    "KeepershipOfferCancelled": "KeepershipOfferCancelled(uint256,address,address)",
    "KeeperTransferred": "KeeperTransferred(uint256,address,address,bool)",
    "InheritanceInitiated": "InheritanceInitiated(uint256,address,address,uint256)",
    "InheritanceCancelled": "InheritanceCancelled(uint256,address,address)",
    "MintFeeUpdated": "MintFeeUpdated(uint256,uint256)",
    "TreasuryUpdated": "TreasuryUpdated(address,address)",
    "AdminTransferStarted": "AdminTransferStarted(address,address)",
    "AdminTransferred": "AdminTransferred(address,address)",
    "FeesWithdrawn": "FeesWithdrawn(address,uint256)",
}


def h(n: int) -> bytes:
    """Deterministic non-zero bytes32 content hash."""
    return n.to_bytes(32, "big")


def topic0(event_name: str) -> int:
    return int.from_bytes(Web3.keccak(text=EVENT_SIGNATURES[event_name]), "big")


def topic_val(value) -> int:
    if isinstance(value, str) and value.startswith("0x"):
        return int(value, 16)
    return int(value)


def capture_logs(registry):
    """Capture decoded boa events and raw EVM log entries immediately after a call."""
    decoded = registry.get_logs()
    raw = registry._computation.get_log_entries()
    assert len(decoded) == len(raw)
    return decoded, raw


def assert_event_with_topics(
    decoded_ev,
    raw_entry,
    expected_name: str,
    expected_topics: list,
    expected_fields: dict,
    expected_address: str,
):
    """Verify decoded event name & fields AND raw EVM log address & indexed topics."""
    assert type(decoded_ev).__name__ == expected_name
    as_dict = decoded_ev._asdict()
    for field_name, field_value in expected_fields.items():
        actual = as_dict[field_name]
        if isinstance(field_value, str) and field_value.startswith("0x"):
            assert str(actual).lower() == field_value.lower(), f"{expected_name}.{field_name}"
        else:
            assert actual == field_value, f"{expected_name}.{field_name}: {actual!r} != {field_value!r}"

    addr_bytes, topics, _data = raw_entry
    assert "0x" + addr_bytes.hex().lower() == expected_address.lower()
    want_topics = tuple([topic0(expected_name), *[topic_val(t) for t in expected_topics]])
    assert tuple(topics) == want_topics, (
        f"{expected_name} topics mismatch:\n"
        f"  got:  {[hex(t) for t in topics]}\n"
        f"  want: {[hex(t) for t in want_topics]}"
    )


def relic(registry, relic_id: int) -> dict:
    (
        keeper,
        co_guardian,
        primary_uri,
        mirror_uri,
        content_hash,
        edition,
        status,
        created_at,
        updated_at,
    ) = registry.relics(relic_id)
    return {
        "keeper": keeper,
        "co_guardian": co_guardian,
        "primary_uri": primary_uri,
        "mirror_uri": mirror_uri,
        "content_hash": content_hash,
        "edition": edition,
        "status": status,
        "created_at": created_at,
        "updated_at": updated_at,
    }


def claim(registry, relic_id: int) -> dict:
    claimant, initiated_at, unlock_at, active = registry.claims(relic_id)
    return {
        "claimant": claimant,
        "initiated_at": initiated_at,
        "unlock_at": unlock_at,
        "active": active,
    }


def create(
    registry,
    sender,
    n: int = 1,
    co_guardian=ZERO_ADDRESS,
    value: int = 0,
    primary_uri: str | None = None,
    mirror_uri: str | None = None,
) -> int:
    return registry.create_relic(
        f"ar://primary-{n}" if primary_uri is None else primary_uri,
        f"0g://mirror-{n}" if mirror_uri is None else mirror_uri,
        h(n),
        co_guardian,
        sender=sender,
        value=value,
    )


def transfer_two_step(registry, relic_id: int, current_keeper, new_keeper):
    registry.offer_keepership(relic_id, new_keeper, sender=current_keeper)
    registry.accept_keepership(relic_id, sender=new_keeper)


# ---------------------------------------------------------------------------
# Deployment, constants & forbidden surface
# ---------------------------------------------------------------------------


def test_constructor_and_constants(registry, admin, treasury):
    assert registry.admin() == admin
    assert registry.pending_admin() == ZERO_ADDRESS
    assert registry.treasury() == treasury
    assert registry.mint_fee() == 0
    assert registry.accrued_fees() == 0
    assert registry.next_relic_id() == 1
    assert registry.STATUS_ACTIVE() == STATUS_ACTIVE
    assert registry.STATUS_SEALED() == STATUS_SEALED
    assert registry.STATUS_REVOKED() == STATUS_REVOKED
    assert registry.DEFAULT_TIMELOCK() == DEFAULT_TIMELOCK
    assert registry.MAX_RELICS_PER_KEEPER() == MAX_RELICS_PER_KEEPER
    assert registry.MAX_BATCH_QUERY() == MAX_BATCH_QUERY
    assert registry.MAX_MINT_FEE() == MAX_MINT_FEE


def test_constructor_validation(admin, treasury):
    with boa.env.prank(admin):
        with boa.reverts("treasury: zero address"):
            boa.load(str(CONTRACT_PATH), ZERO_ADDRESS, 0)
        with boa.reverts("fee: exceeds max mint fee"):
            boa.load(str(CONTRACT_PATH), treasury, MAX_MINT_FEE + 1)

    with boa.env.prank(admin):
        reg = boa.load(str(CONTRACT_PATH), treasury, MAX_MINT_FEE)
    assert reg.mint_fee() == MAX_MINT_FEE


def test_abi_has_no_erc721_or_unsolicited_transfer_surface(registry):
    abi_names = {entry.get("name") for entry in registry.abi}
    for forbidden in (
        "approve",
        "setApprovalForAll",
        "transferFrom",
        "safeTransferFrom",
        "getApproved",
        "isApprovedForAll",
        "transfer_keepership",
    ):
        assert forbidden not in abi_names
    json.dumps(registry.abi)


def test_create_relic_and_set_co_guardian_validation(registry, keeper, stranger):
    with boa.reverts("relic: empty primary_uri"):
        registry.create_relic("", "", h(1), ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: empty content_hash"):
        registry.create_relic("ar://x", "", ZERO_HASH, ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: keeper cannot be co_guardian"):
        registry.create_relic("ar://x", "", h(1), keeper, sender=keeper)

    rid = registry.create_relic("ar://x", "", h(1), ZERO_ADDRESS, sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == ""

    with boa.reverts("relic: caller is not keeper"):
        registry.set_co_guardian(rid, stranger, sender=stranger)
    with boa.reverts("relic: keeper cannot be co_guardian"):
        registry.set_co_guardian(rid, keeper, sender=keeper)


def test_publish_edition_and_seal_state_machine_validation(registry, keeper, stranger):
    r1 = create(registry, keeper, 1)
    r2 = create(registry, keeper, 2)

    registry.publish_edition(r1, "ar://v2", "0g://v2", h(22), sender=keeper)
    assert relic(registry, r1)["edition"] == 2
    registry.publish_edition(r1, "ar://v3", "", h(33), sender=keeper)
    assert relic(registry, r1)["edition"] == 3
    assert relic(registry, r1)["mirror_uri"] == ""

    with boa.reverts("relic: caller is not keeper"):
        registry.publish_edition(r1, "ar://v4", "", h(44), sender=stranger)
    with boa.reverts("relic: empty primary_uri"):
        registry.publish_edition(r1, "", "", h(44), sender=keeper)
    with boa.reverts("relic: empty content_hash"):
        registry.publish_edition(r1, "ar://v4", "", ZERO_HASH, sender=keeper)
    with boa.reverts("relic: caller is not keeper"):
        registry.seal_relic(r1, sender=stranger)

    registry.seal_relic(r1, sender=keeper)
    with boa.reverts("relic: not active"):
        registry.seal_relic(r1, sender=keeper)
    with boa.reverts("relic: not active"):
        registry.publish_edition(r1, "ar://v4", "", h(44), sender=keeper)

    registry.revoke_relic(r2, sender=keeper)
    with boa.reverts("relic: not active"):
        registry.seal_relic(r2, sender=keeper)
    with boa.reverts("relic: not active"):
        registry.publish_edition(r2, "ar://v4", "", h(44), sender=keeper)


def test_accept_keepership_cancels_claim_and_handles_guardian_as_recipient(
    registry, keeper, guardian, stranger
):
    # Case A: claim started after offer -> accept_keepership cancels claim (cancelled_by=stranger).
    r1 = create(registry, keeper, 1, co_guardian=guardian)
    registry.offer_keepership(r1, stranger, sender=keeper)
    registry.initiate_inheritance(r1, sender=guardian)
    assert claim(registry, r1)["active"] is True

    registry.accept_keepership(r1, sender=stranger)
    decoded, raw = capture_logs(registry)
    assert [type(e).__name__ for e in decoded] == [
        "CoGuardianUpdated",
        "InheritanceCancelled",
        "KeeperTransferred",
    ]
    assert_event_with_topics(
        decoded[1],
        raw[1],
        "InheritanceCancelled",
        [r1, guardian, stranger],
        {"relic_id": r1, "claimant": guardian, "cancelled_by": stranger},
        registry.address,
    )
    assert claim(registry, r1)["active"] is False

    # Case B: offering keepership directly to current co_guardian preserves keeper != co_guardian.
    r2 = create(registry, keeper, 2, co_guardian=guardian)
    assert registry.get_guardian_relics(guardian) == [r2]
    transfer_two_step(registry, r2, keeper, guardian)
    assert relic(registry, r2)["keeper"] == guardian
    assert relic(registry, r2)["co_guardian"] == ZERO_ADDRESS
    assert registry.get_guardian_relics(guardian) == []
    assert registry.get_keeper_relics(guardian) == [r2]


def test_set_treasury_rejects_zero_address(registry, admin):
    with boa.reverts("treasury: zero address"):
        registry.set_treasury(ZERO_ADDRESS, sender=admin)


# ---------------------------------------------------------------------------
# Full event assertions (fields + indexed topics) for all 16 events
# ---------------------------------------------------------------------------


def test_all_events_fields_and_indexed_topics(deploy, admin, treasury, keeper, guardian, stranger):
    fee = 10**15
    reg = deploy(fee)
    addr = reg.address

    # 1. RelicCreated
    rid = reg.create_relic("ar://ev-1", "0g://ev-1", h(1), guardian, sender=keeper, value=fee)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "RelicCreated",
        [rid, keeper, guardian],
        {
            "relic_id": rid,
            "keeper": keeper,
            "co_guardian": guardian,
            "primary_uri": "ar://ev-1",
            "mirror_uri": "0g://ev-1",
            "content_hash": h(1),
            "edition": 1,
        },
        addr,
    )

    # 2. EditionPublished
    reg.publish_edition(rid, "ar://ev-2", "0g://ev-2", h(2), sender=keeper)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "EditionPublished",
        [rid, keeper],
        {
            "relic_id": rid,
            "keeper": keeper,
            "edition": 2,
            "primary_uri": "ar://ev-2",
            "mirror_uri": "0g://ev-2",
            "content_hash": h(2),
        },
        addr,
    )

    # 3. MirrorUriUpdated
    reg.set_mirror_uri(rid, "0g://ev-3", sender=keeper)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "MirrorUriUpdated",
        [rid, keeper],
        {"relic_id": rid, "keeper": keeper, "mirror_uri": "0g://ev-3"},
        addr,
    )

    # 4. InheritanceInitiated (with indexed keeper!)
    reg.initiate_inheritance(rid, sender=guardian)
    expected_unlock = boa.env.evm.patch.timestamp + DEFAULT_TIMELOCK
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "InheritanceInitiated",
        [rid, keeper, guardian],
        {"relic_id": rid, "keeper": keeper, "claimant": guardian, "unlock_at": expected_unlock},
        addr,
    )

    # 5. InheritanceCancelled (via cancel_inheritance)
    reg.cancel_inheritance(rid, sender=keeper)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "InheritanceCancelled",
        [rid, guardian, keeper],
        {"relic_id": rid, "claimant": guardian, "cancelled_by": keeper},
        addr,
    )

    # 6. KeepershipOffered
    reg.offer_keepership(rid, stranger, sender=keeper)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "KeepershipOffered",
        [rid, keeper, stranger],
        {"relic_id": rid, "current_keeper": keeper, "proposed_keeper": stranger},
        addr,
    )

    # 7. KeepershipOfferCancelled (explicit cancel)
    reg.cancel_keepership_offer(rid, sender=keeper)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "KeepershipOfferCancelled",
        [rid, keeper, stranger],
        {"relic_id": rid, "keeper": keeper, "cancelled_proposed_keeper": stranger},
        addr,
    )

    # 8. CoGuardianUpdated + KeeperTransferred (via_inheritance=False) on accept_keepership
    reg.offer_keepership(rid, stranger, sender=keeper)
    reg.accept_keepership(rid, sender=stranger)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 2
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "CoGuardianUpdated",
        [rid, guardian, ZERO_ADDRESS],
        {"relic_id": rid, "previous_guardian": guardian, "new_guardian": ZERO_ADDRESS},
        addr,
    )
    assert_event_with_topics(
        decoded[1],
        raw[1],
        "KeeperTransferred",
        [rid, keeper, stranger],
        {
            "relic_id": rid,
            "previous_keeper": keeper,
            "new_keeper": stranger,
            "via_inheritance": False,
        },
        addr,
    )

    # 9. RelicSealed
    reg.seal_relic(rid, sender=stranger)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "RelicSealed",
        [rid, stranger],
        {"relic_id": rid, "keeper": stranger},
        addr,
    )

    # 10. finalize_inheritance emits KeepershipOfferCancelled (if active), CoGuardianUpdated,
    #     KeeperTransferred(via_inheritance=True), and must NOT emit InheritanceCancelled.
    reg.set_co_guardian(rid, guardian, sender=stranger)
    reg.offer_keepership(rid, keeper, sender=stranger)
    # Re-initiate claim after offer (offer cleared none since no claim existed yet).
    reg.initiate_inheritance(rid, sender=guardian)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    reg.finalize_inheritance(rid, sender=guardian)
    decoded, raw = capture_logs(reg)
    assert [type(e).__name__ for e in decoded] == [
        "KeepershipOfferCancelled",
        "CoGuardianUpdated",
        "KeeperTransferred",
    ]
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "KeepershipOfferCancelled",
        [rid, stranger, keeper],
        {"relic_id": rid, "keeper": stranger, "cancelled_proposed_keeper": keeper},
        addr,
    )
    assert_event_with_topics(
        decoded[1],
        raw[1],
        "CoGuardianUpdated",
        [rid, guardian, ZERO_ADDRESS],
        {"relic_id": rid, "previous_guardian": guardian, "new_guardian": ZERO_ADDRESS},
        addr,
    )
    assert_event_with_topics(
        decoded[2],
        raw[2],
        "KeeperTransferred",
        [rid, stranger, guardian],
        {
            "relic_id": rid,
            "previous_keeper": stranger,
            "new_keeper": guardian,
            "via_inheritance": True,
        },
        addr,
    )

    # 11. revoke_relic emits CoGuardianUpdated, InheritanceCancelled, KeepershipOfferCancelled, RelicRevoked
    reg.set_co_guardian(rid, stranger, sender=guardian)
    reg.offer_keepership(rid, keeper, sender=guardian)
    reg.initiate_inheritance(rid, sender=stranger)
    reg.revoke_relic(rid, sender=guardian)
    decoded, raw = capture_logs(reg)
    assert [type(e).__name__ for e in decoded] == [
        "CoGuardianUpdated",
        "InheritanceCancelled",
        "KeepershipOfferCancelled",
        "RelicRevoked",
    ]
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "CoGuardianUpdated",
        [rid, stranger, ZERO_ADDRESS],
        {"relic_id": rid, "previous_guardian": stranger, "new_guardian": ZERO_ADDRESS},
        addr,
    )
    assert_event_with_topics(
        decoded[1],
        raw[1],
        "InheritanceCancelled",
        [rid, stranger, guardian],
        {"relic_id": rid, "claimant": stranger, "cancelled_by": guardian},
        addr,
    )
    assert_event_with_topics(
        decoded[2],
        raw[2],
        "KeepershipOfferCancelled",
        [rid, guardian, keeper],
        {"relic_id": rid, "keeper": guardian, "cancelled_proposed_keeper": keeper},
        addr,
    )
    assert_event_with_topics(
        decoded[3],
        raw[3],
        "RelicRevoked",
        [rid, guardian],
        {"relic_id": rid, "keeper": guardian},
        addr,
    )

    # 12. MintFeeUpdated
    reg.set_mint_fee(2 * fee, sender=admin)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "MintFeeUpdated",
        [],
        {"previous_fee": fee, "new_fee": 2 * fee},
        addr,
    )

    # 13. TreasuryUpdated
    new_treasury = boa.env.generate_address("event_new_treasury")
    reg.set_treasury(new_treasury, sender=admin)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "TreasuryUpdated",
        [treasury, new_treasury],
        {"previous_treasury": treasury, "new_treasury": new_treasury},
        addr,
    )

    # 14. AdminTransferStarted & 15. AdminTransferred
    reg.transfer_admin(stranger, sender=admin)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "AdminTransferStarted",
        [admin, stranger],
        {"current_admin": admin, "pending_admin": stranger},
        addr,
    )

    reg.accept_admin(sender=stranger)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "AdminTransferred",
        [admin, stranger],
        {"previous_admin": admin, "new_admin": stranger},
        addr,
    )

    # 16. FeesWithdrawn
    reg.withdraw_fees(sender=new_treasury)
    decoded, raw = capture_logs(reg)
    assert len(decoded) == 1
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "FeesWithdrawn",
        [new_treasury],
        {"treasury": new_treasury, "amount": fee},
        addr,
    )


# ---------------------------------------------------------------------------
# Family Shelf & two-step keepership transfer (H-1, L-3)
# ---------------------------------------------------------------------------


def test_family_shelf_swap_and_pop_with_two_step_transfer(registry, keeper, guardian, stranger):
    ids = [create(registry, keeper, n) for n in (1, 2, 3)]
    assert ids == [1, 2, 3]
    assert registry.next_relic_id() == 4
    assert registry.get_keeper_relics(keeper) == [1, 2, 3]

    # Offering does NOT move the relic until recipient accepts (no unsolicited push).
    registry.offer_keepership(2, guardian, sender=keeper)
    assert registry.pending_keepers(2) == guardian
    assert registry.get_keeper_relics(keeper) == [1, 2, 3]
    assert registry.get_keeper_relics(guardian) == []
    assert relic(registry, 2)["keeper"] == keeper

    registry.accept_keepership(2, sender=guardian)
    assert registry.pending_keepers(2) == ZERO_ADDRESS
    assert registry.get_keeper_relics(keeper) == [1, 3]
    assert registry.get_keeper_relics(guardian) == [2]
    assert relic(registry, 2)["keeper"] == guardian

    transfer_two_step(registry, 3, keeper, stranger)
    assert registry.get_keeper_relics(keeper) == [1]
    assert registry.get_keeper_relics(stranger) == [3]

    transfer_two_step(registry, 1, keeper, stranger)
    assert registry.get_keeper_relics(keeper) == []
    assert registry.get_keeper_relics(stranger) == [3, 1]

    transfer_two_step(registry, 3, stranger, keeper)
    assert registry.get_keeper_relics(stranger) == [1]
    assert registry.get_keeper_relics(keeper) == [3]

    transfer_two_step(registry, 1, stranger, keeper)
    assert registry.get_keeper_relics(stranger) == []
    assert registry.get_keeper_relics(keeper) == [3, 1]


def test_two_step_keepership_validation_and_cancel(registry, keeper, guardian, stranger):
    create(registry, keeper, 1)
    create(registry, keeper, 2)
    registry.revoke_relic(2, sender=keeper)

    with boa.reverts("relic: caller is not keeper"):
        registry.offer_keepership(1, stranger, sender=stranger)
    with boa.reverts("relic: zero new_keeper"):
        registry.offer_keepership(1, ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: cannot transfer to registry"):
        registry.offer_keepership(1, registry.address, sender=keeper)
    with boa.reverts("relic: already keeper"):
        registry.offer_keepership(1, keeper, sender=keeper)
    with boa.reverts("relic: revoked"):
        registry.offer_keepership(2, stranger, sender=keeper)
    with boa.reverts("keepership: no active offer"):
        registry.cancel_keepership_offer(1, sender=keeper)
    with boa.reverts("keepership: no active offer"):
        registry.accept_keepership(1, sender=stranger)

    # Offer to guardian, reject stranger accept, overwrite offer to stranger, then cancel.
    registry.offer_keepership(1, guardian, sender=keeper)
    with boa.reverts("keepership: caller is not pending keeper"):
        registry.accept_keepership(1, sender=stranger)

    registry.offer_keepership(1, stranger, sender=keeper)
    assert registry.pending_keepers(1) == stranger
    with boa.reverts("keepership: caller is not pending keeper"):
        registry.accept_keepership(1, sender=guardian)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_keepership_offer(1, sender=stranger)

    registry.cancel_keepership_offer(1, sender=keeper)
    assert registry.pending_keepers(1) == ZERO_ADDRESS
    with boa.reverts("keepership: no active offer"):
        registry.accept_keepership(1, sender=stranger)

    with boa.reverts("relic: revoked"):
        registry.accept_keepership(2, sender=stranger)


def test_anti_spam_attacker_cannot_fill_victim_shelf(registry, keeper, stranger):
    # Attacker creates a relic and offers it; victim's shelf remains completely untouched.
    rid = create(registry, stranger, 1)
    registry.offer_keepership(rid, keeper, sender=stranger)
    assert registry.get_keeper_relics(keeper) == []
    assert registry.get_keeper_relics(stranger) == [rid]


def test_sealed_relic_is_transferable_via_two_step(registry, keeper, stranger):
    rid = create(registry, keeper, 1)
    registry.seal_relic(rid, sender=keeper)
    transfer_two_step(registry, rid, keeper, stranger)
    assert relic(registry, rid)["keeper"] == stranger
    assert relic(registry, rid)["status"] == STATUS_SEALED
    assert registry.get_keeper_relics(keeper) == []
    assert registry.get_keeper_relics(stranger) == [rid]


# ---------------------------------------------------------------------------
# Proof-of-life: every keeper mutator cancels pending inheritance claims (H-2)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "action",
    [
        "publish_edition",
        "set_mirror_uri",
        "seal_relic",
        "set_co_guardian",
        "offer_keepership",
        "cancel_keepership_offer",
        "revoke_relic",
        "cancel_inheritance",
    ],
)
def test_keeper_activity_cancels_pending_claim(registry, keeper, guardian, stranger, action):
    rid = create(registry, keeper, 1, co_guardian=guardian)
    if action == "cancel_keepership_offer":
        registry.offer_keepership(rid, stranger, sender=keeper)

    registry.initiate_inheritance(rid, sender=guardian)
    assert claim(registry, rid)["active"] is True

    boa.env.time_travel(seconds=DEFAULT_TIMELOCK - 10)

    if action == "publish_edition":
        registry.publish_edition(rid, "ar://alive", "0g://alive", h(99), sender=keeper)
    elif action == "set_mirror_uri":
        registry.set_mirror_uri(rid, "0g://alive-mirror", sender=keeper)
    elif action == "seal_relic":
        registry.seal_relic(rid, sender=keeper)
    elif action == "set_co_guardian":
        registry.set_co_guardian(rid, guardian, sender=keeper)
    elif action == "offer_keepership":
        registry.offer_keepership(rid, stranger, sender=keeper)
    elif action == "cancel_keepership_offer":
        registry.cancel_keepership_offer(rid, sender=keeper)
    elif action == "revoke_relic":
        registry.revoke_relic(rid, sender=keeper)
    elif action == "cancel_inheritance":
        registry.cancel_inheritance(rid, sender=keeper)

    decoded, raw = capture_logs(reg := registry)
    cancelled_events = [
        (d, r) for d, r in zip(decoded, raw) if type(d).__name__ == "InheritanceCancelled"
    ]
    assert len(cancelled_events) == 1
    assert_event_with_topics(
        cancelled_events[0][0],
        cancelled_events[0][1],
        "InheritanceCancelled",
        [rid, guardian, keeper],
        {"relic_id": rid, "claimant": guardian, "cancelled_by": keeper},
        reg.address,
    )

    assert claim(registry, rid)["active"] is False
    assert claim(registry, rid)["claimant"] == ZERO_ADDRESS

    boa.env.time_travel(seconds=10)
    if action == "revoke_relic":
        with boa.reverts("inheritance: no active claim"):
            registry.finalize_inheritance(rid, sender=guardian)
    else:
        with boa.reverts("inheritance: no active claim"):
            registry.finalize_inheritance(rid, sender=guardian)
        assert relic(registry, rid)["keeper"] == keeper


# ---------------------------------------------------------------------------
# Revoked relics free shelf & guardian slots (M-1) and sealed mirror rule (L-4)
# ---------------------------------------------------------------------------


def test_revoke_frees_keeper_and_guardian_slots_but_remains_readable(registry, keeper, guardian):
    r1 = create(registry, keeper, 1, co_guardian=guardian)
    r2 = create(registry, keeper, 2, co_guardian=guardian)
    r3 = create(registry, keeper, 3, co_guardian=guardian)

    registry.revoke_relic(r2, sender=keeper)
    # r3 swapped into r2's index in both shelves.
    assert registry.get_keeper_relics(keeper) == [r1, r3]
    assert registry.get_guardian_relics(guardian) == [r1, r3]

    # Historical record stays readable forever with STATUS_REVOKED and cleared co_guardian.
    rec = relic(registry, r2)
    assert rec["status"] == STATUS_REVOKED
    assert rec["keeper"] == keeper
    assert rec["co_guardian"] == ZERO_ADDRESS
    assert rec["primary_uri"] == "ar://primary-2"
    assert rec["content_hash"] == h(2)

    with boa.reverts("relic: already revoked"):
        registry.revoke_relic(r2, sender=keeper)
    with boa.reverts("relic: revoked"):
        registry.set_mirror_uri(r2, "0g://nope", sender=keeper)
    with boa.reverts("relic: revoked"):
        registry.set_co_guardian(r2, guardian, sender=keeper)
    with boa.reverts("inheritance: no co_guardian"):
        registry.initiate_inheritance(r2, sender=guardian)
    with boa.reverts("relic: revoked"):
        registry.renounce_co_guardian(r2, sender=guardian)


def test_set_mirror_uri_sealed_rule(registry, keeper, stranger):
    rid = create(registry, keeper, 1, mirror_uri="")
    # Active relic can set and clear mirror_uri.
    registry.set_mirror_uri(rid, "0g://temp", sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == "0g://temp"
    registry.set_mirror_uri(rid, "", sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == ""

    # Sealed relic CAN add a mirror and update it, but CANNOT clear it back to "".
    registry.seal_relic(rid, sender=keeper)
    with boa.reverts("mirror: cannot clear on sealed relic"):
        registry.set_mirror_uri(rid, "", sender=keeper)

    registry.set_mirror_uri(rid, "0g://after-seal-1", sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == "0g://after-seal-1"
    assert relic(registry, rid)["edition"] == 1

    registry.set_mirror_uri(rid, "0g://after-seal-2", sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == "0g://after-seal-2"

    with boa.reverts("mirror: cannot clear on sealed relic"):
        registry.set_mirror_uri(rid, "", sender=keeper)
    assert relic(registry, rid)["mirror_uri"] == "0g://after-seal-2"

    with boa.reverts("relic: caller is not keeper"):
        registry.set_mirror_uri(rid, "0g://evil", sender=stranger)


# ---------------------------------------------------------------------------
# Guardian index, renounce_co_guardian & batched views (M-2, M-4)
# ---------------------------------------------------------------------------


def test_guardian_index_and_renounce_co_guardian(registry, keeper, guardian, stranger):
    r1 = create(registry, keeper, 1, co_guardian=guardian)
    r2 = create(registry, keeper, 2, co_guardian=guardian)
    r3 = create(registry, keeper, 3, co_guardian=guardian)
    assert registry.get_guardian_relics(guardian) == [r1, r2, r3]

    # Swap co_guardian on middle relic r2 -> stranger.
    registry.set_co_guardian(r2, stranger, sender=keeper)
    assert registry.get_guardian_relics(guardian) == [r1, r3]
    assert registry.get_guardian_relics(stranger) == [r2]

    # Non-guardian cannot renounce.
    with boa.reverts("guardian: caller is not co_guardian"):
        registry.renounce_co_guardian(r1, sender=stranger)
    with boa.reverts("guardian: caller is not co_guardian"):
        registry.renounce_co_guardian(r1, sender=keeper)

    # Guardian initiates claim on r1 then renounces -> clears claim and frees index slot.
    registry.initiate_inheritance(r1, sender=guardian)
    assert claim(registry, r1)["active"] is True
    registry.renounce_co_guardian(r1, sender=guardian)
    decoded, raw = capture_logs(registry)
    assert [type(e).__name__ for e in decoded] == ["InheritanceCancelled", "CoGuardianUpdated"]
    assert_event_with_topics(
        decoded[0],
        raw[0],
        "InheritanceCancelled",
        [r1, guardian, guardian],
        {"relic_id": r1, "claimant": guardian, "cancelled_by": guardian},
        registry.address,
    )
    assert_event_with_topics(
        decoded[1],
        raw[1],
        "CoGuardianUpdated",
        [r1, guardian, ZERO_ADDRESS],
        {"relic_id": r1, "previous_guardian": guardian, "new_guardian": ZERO_ADDRESS},
        registry.address,
    )
    assert claim(registry, r1)["active"] is False
    assert relic(registry, r1)["co_guardian"] == ZERO_ADDRESS
    assert registry.get_guardian_relics(guardian) == [r3]

    with boa.reverts("guardian: no co_guardian"):
        registry.renounce_co_guardian(r1, sender=guardian)

    # Keepership transfer removes guardian from index and emits CoGuardianUpdated.
    transfer_two_step(registry, r3, keeper, stranger)
    assert registry.get_guardian_relics(guardian) == []
    assert registry.get_guardian_relics(ZERO_ADDRESS) == []


def test_batched_views_get_relics_and_get_claims(registry, keeper, guardian):
    assert registry.get_relics([]) == []
    assert registry.get_claims([]) == []

    r1 = create(registry, keeper, 1, co_guardian=guardian)
    r2 = create(registry, keeper, 2)
    r3 = create(registry, keeper, 3, co_guardian=guardian)
    registry.seal_relic(r2, sender=keeper)
    registry.revoke_relic(r3, sender=keeper)
    registry.initiate_inheritance(r1, sender=guardian)

    batch_relics = registry.get_relics([r1, r2, r3, 999])
    assert len(batch_relics) == 4
    assert batch_relics[0][6] == STATUS_ACTIVE
    assert batch_relics[1][6] == STATUS_SEALED
    assert batch_relics[2][6] == STATUS_REVOKED
    assert batch_relics[3][6] == 0  # non-existent

    batch_claims = registry.get_claims([r1, r2, 999])
    assert len(batch_claims) == 3
    assert batch_claims[0][3] is True and batch_claims[0][0] == guardian
    assert batch_claims[1][3] is False and batch_claims[1][0] == ZERO_ADDRESS
    assert batch_claims[2][3] is False

    # Exactly MAX_BATCH_QUERY (64) items accepted; 65 rejected.
    ids_64 = list(range(1, MAX_BATCH_QUERY + 1))
    assert len(registry.get_relics(ids_64)) == MAX_BATCH_QUERY
    assert len(registry.get_claims(ids_64)) == MAX_BATCH_QUERY
    with boa.reverts():
        registry.get_relics(list(range(1, MAX_BATCH_QUERY + 2)))
    with boa.reverts():
        registry.get_claims(list(range(1, MAX_BATCH_QUERY + 2)))


# ---------------------------------------------------------------------------
# Shelf cap (256) & guardian cap (256)
# ---------------------------------------------------------------------------


def test_keeper_shelf_cap_create_revoke_accept_and_inherit(registry, keeper, guardian, stranger):
    # Pre-create 1 relic each for stranger (to offer) and guardian (to inherit to keeper).
    offered_id = create(registry, stranger, 9001)
    registry.offer_keepership(offered_id, keeper, sender=stranger)

    inherit_id = create(registry, guardian, 9002, co_guardian=keeper)
    registry.initiate_inheritance(inherit_id, sender=keeper)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)

    # Fill keeper's shelf to MAX_RELICS_PER_KEEPER (256).
    for i in range(MAX_RELICS_PER_KEEPER):
        create(registry, keeper, i + 1)
    assert len(registry.get_keeper_relics(keeper)) == MAX_RELICS_PER_KEEPER

    # 257th create, accept_keepership, and finalize_inheritance all revert.
    with boa.reverts("shelf: keeper relic limit reached"):
        create(registry, keeper, 500)
    with boa.reverts("shelf: keeper relic limit reached"):
        registry.accept_keepership(offered_id, sender=keeper)
    with boa.reverts("shelf: keeper relic limit reached"):
        registry.finalize_inheritance(inherit_id, sender=keeper)

    # Revoking 1 relic frees a slot immediately (M-1)!
    registry.revoke_relic(3, sender=keeper)
    assert len(registry.get_keeper_relics(keeper)) == MAX_RELICS_PER_KEEPER - 1
    new_id = create(registry, keeper, 501)
    assert new_id == 259
    assert len(registry.get_keeper_relics(keeper)) == MAX_RELICS_PER_KEEPER


def test_guardian_cap_and_same_guardian_reassignment(registry, keeper, guardian, stranger):
    # Fill guardian's index to 256.
    for i in range(MAX_RELICS_PER_KEEPER):
        create(registry, keeper, i + 1, co_guardian=guardian)
    assert len(registry.get_guardian_relics(guardian)) == MAX_RELICS_PER_KEEPER

    # 257th create with same guardian (from a different keeper with shelf room) reverts.
    with boa.reverts("shelf: guardian relic limit reached"):
        create(registry, stranger, 500, co_guardian=guardian)

    # Assigning a 257th relic to guardian via set_co_guardian also reverts.
    extra = create(registry, stranger, 501)
    with boa.reverts("shelf: guardian relic limit reached"):
        registry.set_co_guardian(extra, guardian, sender=stranger)

    # Reassigning the SAME guardian on an already-guarded relic succeeds at 256/256!
    registry.set_co_guardian(3, guardian, sender=keeper)
    assert len(registry.get_guardian_relics(guardian)) == MAX_RELICS_PER_KEEPER

    # Renouncing 1 guardianship frees a slot so `extra` can be assigned.
    registry.renounce_co_guardian(3, sender=guardian)
    assert len(registry.get_guardian_relics(guardian)) == MAX_RELICS_PER_KEEPER - 1
    registry.set_co_guardian(extra, guardian, sender=stranger)
    assert len(registry.get_guardian_relics(guardian)) == MAX_RELICS_PER_KEEPER


# ---------------------------------------------------------------------------
# Inheritance timelock edge cases
# ---------------------------------------------------------------------------


def test_inheritance_full_flow_and_edge_cases(registry, keeper, guardian, stranger):
    r1 = create(registry, keeper, 1, co_guardian=guardian)
    r2 = create(registry, keeper, 2)

    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.initiate_inheritance(r1, sender=stranger)
    with boa.reverts("inheritance: no co_guardian"):
        registry.initiate_inheritance(r2, sender=guardian)

    registry.initiate_inheritance(r1, sender=guardian)
    with boa.reverts("inheritance: claim already active"):
        registry.initiate_inheritance(r1, sender=guardian)
    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.finalize_inheritance(r1, sender=stranger)

    # Cancel and re-initiate works cleanly.
    registry.cancel_inheritance(r1, sender=keeper)
    with boa.reverts("inheritance: no active claim"):
        registry.cancel_inheritance(r1, sender=keeper)
    registry.initiate_inheritance(r1, sender=guardian)

    # 1 second early -> revert; exact unlock_at -> succeed.
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK - 1)
    with boa.reverts("inheritance: timelock not elapsed"):
        registry.finalize_inheritance(r1, sender=guardian)
    boa.env.time_travel(seconds=1)
    registry.finalize_inheritance(r1, sender=guardian)

    r = relic(registry, r1)
    assert r["keeper"] == guardian
    assert r["co_guardian"] == ZERO_ADDRESS
    assert claim(registry, r1)["active"] is False
    assert registry.get_guardian_relics(guardian) == []
    assert registry.get_keeper_relics(guardian) == [r1]


def test_clear_co_guardian_and_inheritance_on_sealed_relic_after_mirror(registry, keeper, guardian):
    rid = create(registry, keeper, 1, co_guardian=guardian, mirror_uri="")
    registry.set_co_guardian(rid, ZERO_ADDRESS, sender=keeper)
    with boa.reverts("inheritance: no co_guardian"):
        registry.initiate_inheritance(rid, sender=guardian)

    registry.set_co_guardian(rid, guardian, sender=keeper)
    registry.seal_relic(rid, sender=keeper)
    registry.set_mirror_uri(rid, "0g://sealed-mirror", sender=keeper)
    registry.initiate_inheritance(rid, sender=guardian)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    registry.finalize_inheritance(rid, sender=guardian)

    rec = relic(registry, rid)
    assert rec["keeper"] == guardian
    assert rec["status"] == STATUS_SEALED
    assert rec["mirror_uri"] == "0g://sealed-mirror"


# ---------------------------------------------------------------------------
# Admin hardening, MAX_MINT_FEE & pull-payment treasury (M-3)
# ---------------------------------------------------------------------------


def test_admin_has_zero_power_over_relics(registry, admin, keeper, guardian):
    rid = create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(rid, sender=guardian)

    with boa.reverts("relic: caller is not keeper"):
        registry.publish_edition(rid, "ar://hijack", "", h(666), sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.seal_relic(rid, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.revoke_relic(rid, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.set_mirror_uri(rid, "0g://hijack", sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.offer_keepership(rid, admin, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_keepership_offer(rid, sender=admin)
    with boa.reverts("keepership: no active offer"):
        registry.accept_keepership(rid, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.set_co_guardian(rid, admin, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_inheritance(rid, sender=admin)
    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.finalize_inheritance(rid, sender=admin)

    assert relic(registry, rid)["keeper"] == keeper
    assert claim(registry, rid)["active"] is True


def test_two_step_admin_and_max_mint_fee(registry, admin, stranger, guardian):
    with boa.reverts("admin: caller is not admin"):
        registry.set_mint_fee(1, sender=stranger)
    with boa.reverts("admin: caller is not admin"):
        registry.set_treasury(stranger, sender=stranger)
    with boa.reverts("admin: caller is not admin"):
        registry.transfer_admin(stranger, sender=stranger)
    with boa.reverts("admin: no pending admin"):
        registry.accept_admin(sender=stranger)

    # MAX_MINT_FEE enforced.
    registry.set_mint_fee(MAX_MINT_FEE, sender=admin)
    assert registry.mint_fee() == MAX_MINT_FEE
    with boa.reverts("fee: exceeds max mint fee"):
        registry.set_mint_fee(MAX_MINT_FEE + 1, sender=admin)

    # Two-step transfer: typo recoverable before accept.
    with boa.reverts("admin: zero address"):
        registry.transfer_admin(ZERO_ADDRESS, sender=admin)
    registry.transfer_admin(guardian, sender=admin)
    assert registry.admin() == admin
    assert registry.pending_admin() == guardian
    with boa.reverts("admin: caller is not pending admin"):
        registry.accept_admin(sender=stranger)

    registry.transfer_admin(stranger, sender=admin)
    assert registry.pending_admin() == stranger
    with boa.reverts("admin: caller is not pending admin"):
        registry.accept_admin(sender=guardian)

    registry.accept_admin(sender=stranger)
    assert registry.admin() == stranger
    assert registry.pending_admin() == ZERO_ADDRESS
    with boa.reverts("admin: caller is not admin"):
        registry.set_mint_fee(0, sender=admin)
    registry.set_mint_fee(0, sender=stranger)
    assert registry.mint_fee() == 0


def test_pull_payment_fees_happy_path_and_access(deploy, admin, treasury, keeper, stranger):
    fee = 10**15
    reg = deploy(fee)

    with boa.reverts("fees: caller is not treasury or admin"):
        reg.withdraw_fees(sender=stranger)
    with boa.reverts("fees: nothing to withdraw"):
        reg.withdraw_fees(sender=treasury)

    with boa.reverts("fee: incorrect value"):
        create(reg, keeper, 1, value=fee - 1)
    with boa.reverts("fee: incorrect value"):
        create(reg, keeper, 1, value=fee + 1)

    t_before = boa.env.get_balance(treasury)
    create(reg, keeper, 1, value=fee)
    create(reg, keeper, 2, value=fee)
    assert reg.accrued_fees() == 2 * fee
    assert boa.env.get_balance(reg.address) == 2 * fee
    assert boa.env.get_balance(treasury) == t_before

    # Treasury can withdraw.
    reg.withdraw_fees(sender=treasury)
    assert reg.accrued_fees() == 0
    assert boa.env.get_balance(reg.address) == 0
    assert boa.env.get_balance(treasury) == t_before + 2 * fee

    # Admin can also trigger withdraw_fees (funds still go strictly to treasury).
    create(reg, keeper, 3, value=fee)
    reg.withdraw_fees(sender=admin)
    assert reg.accrued_fees() == 0
    assert boa.env.get_balance(treasury) == t_before + 3 * fee


def test_reverting_and_gas_burning_treasury_never_blocks_mint(admin, keeper, treasury):
    reverting_treasury = boa.loads(
        """
@payable
@external
def __default__():
    raise "treasury boom"
"""
    )
    gas_burner_treasury = boa.loads(
        """
sink: public(uint256)

@payable
@external
def __default__():
    for i: uint256 in range(50000):
        self.sink = i
"""
    )
    fee = 10**15
    with boa.env.prank(admin):
        reg = boa.load(str(CONTRACT_PATH), reverting_treasury.address, fee)

    # create_relic MUST succeed even with a reverting treasury!
    rid1 = create(reg, keeper, 1, value=fee)
    assert rid1 == 1
    assert reg.accrued_fees() == fee

    # Switch to gas-burning treasury; create_relic still succeeds effortlessly.
    reg.set_treasury(gas_burner_treasury.address, sender=admin)
    rid2 = create(reg, keeper, 2, value=fee)
    assert rid2 == 2
    assert reg.accrued_fees() == 2 * fee

    # Admin rescues accrued fees by pointing treasury to a healthy address.
    t_before = boa.env.get_balance(treasury)
    reg.set_treasury(treasury, sender=admin)
    reg.withdraw_fees(sender=admin)
    assert boa.env.get_balance(treasury) == t_before + 2 * fee
    assert reg.accrued_fees() == 0


def test_reentrant_treasury_blocked_by_nonreentrant(admin, keeper):
    attacker = boa.loads(
        """
target: public(address)
withdraw_reentered_ok: public(bool)
create_reentered_ok: public(bool)

@external
def set_target(t: address):
    self.target = t

@payable
@external
def __default__():
    ok1: bool = raw_call(
        self.target,
        method_id("withdraw_fees()"),
        revert_on_failure=False,
    )
    self.withdraw_reentered_ok = ok1
    ok2: bool = raw_call(
        self.target,
        abi_encode(
            "ar://re",
            "",
            convert(1, bytes32),
            empty(address),
            method_id=method_id("create_relic(string,string,bytes32,address)"),
        ),
        value=msg.value,
        revert_on_failure=False,
    )
    self.create_reentered_ok = ok2
"""
    )
    fee = 10**15
    with boa.env.prank(admin):
        reg = boa.load(str(CONTRACT_PATH), attacker.address, fee)
    attacker.set_target(reg.address)

    create(reg, keeper, 1, value=fee)
    assert reg.accrued_fees() == fee

    reg.withdraw_fees(sender=admin)
    assert attacker.withdraw_reentered_ok() is False
    assert attacker.create_reentered_ok() is False
    assert reg.accrued_fees() == 0
    assert reg.next_relic_id() == 2
    assert boa.env.get_balance(attacker.address) == fee


# ---------------------------------------------------------------------------
# Non-existent relic_id (0 & 999) and non-payable checks
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_id", [0, 999])
def test_nonexistent_relic_id_reverts_all_mutators(registry, keeper, guardian, stranger, bad_id):
    with boa.reverts("relic: does not exist"):
        registry.publish_edition(bad_id, "ar://x", "", h(1), sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.set_mirror_uri(bad_id, "0g://x", sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.seal_relic(bad_id, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.revoke_relic(bad_id, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.set_co_guardian(bad_id, guardian, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.renounce_co_guardian(bad_id, sender=guardian)
    with boa.reverts("relic: does not exist"):
        registry.offer_keepership(bad_id, stranger, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.cancel_keepership_offer(bad_id, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.accept_keepership(bad_id, sender=stranger)
    with boa.reverts("relic: does not exist"):
        registry.initiate_inheritance(bad_id, sender=guardian)
    with boa.reverts("relic: does not exist"):
        registry.cancel_inheritance(bad_id, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.finalize_inheritance(bad_id, sender=guardian)


def test_nonpayable_mutators_reject_eth(registry, keeper, guardian, stranger):
    rid = create(registry, keeper, 1, co_guardian=guardian)
    with boa.reverts():
        registry.publish_edition(rid, "ar://v2", "", h(2), sender=keeper, value=1)
    with boa.reverts():
        registry.set_mirror_uri(rid, "0g://v2", sender=keeper, value=1)
    with boa.reverts():
        registry.seal_relic(rid, sender=keeper, value=1)
    with boa.reverts():
        registry.revoke_relic(rid, sender=keeper, value=1)
    with boa.reverts():
        registry.set_co_guardian(rid, stranger, sender=keeper, value=1)
    with boa.reverts():
        registry.offer_keepership(rid, stranger, sender=keeper, value=1)


# ---------------------------------------------------------------------------
# URI bounds (256 bytes OK, 257 rejected) & realistic encodings
# ---------------------------------------------------------------------------


def test_uri_length_bounds_and_utf8(registry, keeper):
    ar_uri = "ar://" + "A" * 43  # 48 bytes
    og_uri = "0g://0x" + "b" * 64  # 71 bytes
    assert len(ar_uri.encode()) == 48
    assert len(og_uri.encode()) == 71

    rid = create(registry, keeper, 1, primary_uri=ar_uri, mirror_uri=og_uri)
    rec = relic(registry, rid)
    assert rec["primary_uri"] == ar_uri
    assert rec["mirror_uri"] == og_uri

    # Exact 256-byte ASCII accepted, 257-byte rejected across all 3 entry points.
    p256 = "ar://" + "p" * 251
    m256 = "0g://" + "m" * 251
    p257 = p256 + "x"
    m257 = m256 + "x"
    assert len(p256.encode()) == 256 and len(m256.encode()) == 256

    rid2 = create(registry, keeper, 2, primary_uri=p256, mirror_uri=m256)
    assert relic(registry, rid2)["primary_uri"] == p256
    assert relic(registry, rid2)["mirror_uri"] == m256

    with boa.reverts():
        create(registry, keeper, 3, primary_uri=p257, mirror_uri="")
    with boa.reverts():
        create(registry, keeper, 3, primary_uri=ar_uri, mirror_uri=m257)

    registry.publish_edition(rid2, p256, m256, h(22), sender=keeper)
    with boa.reverts():
        registry.publish_edition(rid2, p257, "", h(23), sender=keeper)
    with boa.reverts():
        registry.publish_edition(rid2, ar_uri, m257, h(23), sender=keeper)

    registry.set_mirror_uri(rid2, m256, sender=keeper)
    with boa.reverts():
        registry.set_mirror_uri(rid2, m257, sender=keeper)

    # Multi-byte UTF-8: "é" is 2 bytes; 5 + 125*2 + 1 = 256 bytes OK, +1 char = 258 bytes rejected.
    utf8_256 = "ar://" + "é" * 125 + "z"
    utf8_257 = "ar://" + "é" * 126  # 257 bytes
    assert len(utf8_256.encode("utf-8")) == 256
    assert len(utf8_257.encode("utf-8")) == 257
    rid_utf8 = create(registry, keeper, 4, primary_uri=utf8_256, mirror_uri=utf8_256)
    assert relic(registry, rid_utf8)["primary_uri"] == utf8_256
    with boa.reverts():
        create(registry, keeper, 5, primary_uri=utf8_257, mirror_uri="")


# ---------------------------------------------------------------------------
# Timestamp invariants
# ---------------------------------------------------------------------------


def test_timestamps_created_at_fixed_updated_at_advances(registry, keeper, guardian, stranger):
    rid = create(registry, keeper, 1, co_guardian=guardian)
    created_at = relic(registry, rid)["created_at"]
    last_updated = relic(registry, rid)["updated_at"]
    assert created_at == last_updated > 0

    def step(fn):
        nonlocal last_updated
        boa.env.time_travel(seconds=100)
        fn()
        r = relic(registry, rid)
        assert r["created_at"] == created_at
        assert r["updated_at"] > last_updated
        assert r["updated_at"] == boa.env.evm.patch.timestamp
        last_updated = r["updated_at"]

    step(lambda: registry.publish_edition(rid, "ar://t2", "0g://t2", h(2), sender=keeper))
    step(lambda: registry.set_mirror_uri(rid, "0g://t3", sender=keeper))
    step(lambda: registry.set_co_guardian(rid, stranger, sender=keeper))
    step(lambda: registry.renounce_co_guardian(rid, sender=stranger))
    step(lambda: registry.set_co_guardian(rid, guardian, sender=keeper))
    step(lambda: registry.offer_keepership(rid, stranger, sender=keeper))
    step(lambda: registry.cancel_keepership_offer(rid, sender=keeper))
    step(lambda: registry.offer_keepership(rid, stranger, sender=keeper))
    step(lambda: registry.accept_keepership(rid, sender=stranger))
    step(lambda: registry.set_co_guardian(rid, guardian, sender=stranger))
    registry.initiate_inheritance(rid, sender=guardian)
    step(lambda: registry.cancel_inheritance(rid, sender=stranger))
    registry.initiate_inheritance(rid, sender=guardian)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    registry.finalize_inheritance(rid, sender=guardian)
    r = relic(registry, rid)
    assert r["created_at"] == created_at and r["updated_at"] > last_updated
    last_updated = r["updated_at"]
    step(lambda: registry.seal_relic(rid, sender=guardian))
    step(lambda: registry.revoke_relic(rid, sender=guardian))


# ---------------------------------------------------------------------------
# ABI sync guard, BaseScan standard-JSON round-trip & deploy artifacts
# ---------------------------------------------------------------------------


def test_abi_json_in_sync_and_vyper_version_pinned():
    assert _compile.vyper_version() == "0.4.3"
    source = CONTRACT_PATH.read_text(encoding="utf-8")
    assert source.startswith("# pragma version ==0.4.3\n")

    fresh_abi, _bytecode, warnings = _compile.compile_registry()
    assert warnings == []
    disk_abi = json.loads(_compile.ABI_PATH.read_text(encoding="utf-8"))
    assert fresh_abi == disk_abi


def test_standard_json_round_trip_matches_boa_bytecode(registry):
    from vyper.cli.vyper_json import compile_json

    solc_input = _compile.build_standard_json_input()
    assert solc_input["language"] == "Vyper"
    assert solc_input["settings"]["evmVersion"] == "prague"
    assert solc_input["settings"]["optimize"] == "gas"

    recompiled = compile_json(solc_input)
    entry = recompiled["contracts"]["src/FamilyRelicRegistry.vy"]["FamilyRelicRegistry"]
    solc_runtime = entry["evm"]["deployedBytecode"]["object"].removeprefix("0x").lower()
    fresh_runtime = _compile.compile_registry_runtime().removeprefix("0x").lower()
    boa_runtime = boa.env.evm.get_code(registry.address).hex().lower()

    assert solc_runtime == fresh_runtime == boa_runtime
    assert len(bytes.fromhex(solc_runtime)) < 24_576


def test_write_deployment_artifacts_preserves_history(tmp_path, treasury, admin):
    prior = {
        "network": "base-sepolia",
        "chain_id": 84532,
        "address": "0xBD1589A71e4262d6A8B8BB5d6bC202205117AE2e",
        "tx_hash": "320d25837c985d840495a5c519adeb1879c824540cbe7cf884d103acff5d637e",
        "block_number": 76533137,
        "admin": admin,
        "treasury": treasury,
        "mint_fee_wei": 0,
        "vyper_version": "0.4.3",
    }
    (tmp_path / "base-sepolia.json").write_text(json.dumps(prior), encoding="utf-8")

    ctor_hex = deploy_script.encode_constructor_args(treasury, 12345)
    decoded_addr, decoded_fee = abi_decode(["address", "uint256"], bytes.fromhex(ctor_hex[2:]))
    assert decoded_addr.lower() == treasury.lower()
    assert decoded_fee == 12345

    solc_input = {"language": "Vyper", "sources": {}, "settings": {}}
    new_entry = {
        "network": "base-sepolia",
        "chain_id": 84532,
        "address": "0x1111111111111111111111111111111111111111",
        "tx_hash": "abcdef" * 10 + "1234",  # intentionally missing 0x to verify normalization
        "block_number": 99999999,
        "admin": admin,
        "treasury": treasury,
        "mint_fee_wei": 12345,
        "vyper_version": "0.4.3",
        "evm_version": "prague",
        "optimize": "gas",
        "constructor_args": ctor_hex,
    }
    dep_path, solc_path = deploy_script.write_deployment_artifacts(
        tmp_path, "base-sepolia", new_entry, solc_input
    )

    saved = json.loads(dep_path.read_text(encoding="utf-8"))
    assert saved["tx_hash"].startswith("0x")
    assert saved["vyper_version"] == "0.4.3"
    assert saved["evm_version"] == "prague"
    assert saved["optimize"] == "gas"
    assert saved["constructor_args"] == ctor_hex
    assert saved["verification_input"] == "base-sepolia.solc-input.json"
    assert saved["history"] == [prior]
    assert json.loads(solc_path.read_text(encoding="utf-8")) == solc_input

    # A second write appends the previous top-level entry without nesting `history`.
    third_entry = {**new_entry, "address": "0x2222222222222222222222222222222222222222"}
    deploy_script.write_deployment_artifacts(tmp_path, "base-sepolia", third_entry, solc_input)
    saved2 = json.loads(dep_path.read_text(encoding="utf-8"))
    assert len(saved2["history"]) == 2
    assert "history" not in saved2["history"][0]
    assert "history" not in saved2["history"][1]
    assert saved2["history"][1]["address"] == new_entry["address"]
