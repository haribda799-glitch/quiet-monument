"""
FamilyRelicRegistry.vy — titanoboa + pytest suite.

Covers the Family Shelf index (O(1) swap-and-pop), edition publishing,
independent mirror updates, the 30-day inheritance timelock, sovereignty
against the admin role, and mint fee forwarding.
"""

import json

import boa
import pytest

from conftest import CONTRACT_PATH

ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
ZERO_HASH = b"\x00" * 32

STATUS_ACTIVE = 1
STATUS_SEALED = 2
STATUS_REVOKED = 3
DEFAULT_TIMELOCK = 2_592_000


def h(n: int) -> bytes:
    """Deterministic non-zero bytes32 content hash."""
    return n.to_bytes(32, "big")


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


def create(registry, sender, n: int = 1, co_guardian=ZERO_ADDRESS, value: int = 0) -> int:
    return registry.create_relic(
        f"ar://primary-{n}",
        f"0g://mirror-{n}",
        h(n),
        co_guardian,
        sender=sender,
        value=value,
    )


# ---------------------------------------------------------------------------
# Deployment & constants
# ---------------------------------------------------------------------------


def test_constructor_and_constants(registry, admin, treasury):
    assert registry.admin() == admin
    assert registry.treasury() == treasury
    assert registry.mint_fee() == 0
    assert registry.next_relic_id() == 1
    assert registry.STATUS_ACTIVE() == STATUS_ACTIVE
    assert registry.STATUS_SEALED() == STATUS_SEALED
    assert registry.STATUS_REVOKED() == STATUS_REVOKED
    assert registry.DEFAULT_TIMELOCK() == DEFAULT_TIMELOCK
    assert registry.MAX_RELICS_PER_KEEPER() == 256


def test_constructor_rejects_zero_treasury(admin):
    with boa.env.prank(admin):
        with boa.reverts("treasury: zero address"):
            boa.load(str(CONTRACT_PATH), ZERO_ADDRESS, 0)


def test_abi_has_no_erc721_trading_surface(registry):
    abi_names = {entry.get("name") for entry in registry.abi}
    for forbidden in (
        "approve",
        "setApprovalForAll",
        "transferFrom",
        "safeTransferFrom",
        "getApproved",
        "isApprovedForAll",
    ):
        assert forbidden not in abi_names
    # sanity: ABI round-trips as JSON
    json.dumps(registry.abi)


# ---------------------------------------------------------------------------
# Family Shelf model & O(1) swap-and-pop
# ---------------------------------------------------------------------------


def test_family_shelf_three_relics_and_swap_and_pop(registry, keeper, guardian, stranger):
    ids = [create(registry, keeper, n) for n in (1, 2, 3)]
    assert ids == [1, 2, 3]
    assert registry.next_relic_id() == 4
    assert registry.get_keeper_relics(keeper) == [1, 2, 3]

    r1 = relic(registry, 1)
    assert r1["keeper"] == keeper
    assert r1["primary_uri"] == "ar://primary-1"
    assert r1["mirror_uri"] == "0g://mirror-1"
    assert r1["content_hash"] == h(1)
    assert r1["edition"] == 1
    assert r1["status"] == STATUS_ACTIVE
    assert r1["created_at"] == r1["updated_at"] > 0

    # Transfer the MIDDLE relic (#2): last element (#3) swaps into index 1.
    registry.transfer_keepership(2, guardian, sender=keeper)
    assert registry.get_keeper_relics(keeper) == [1, 3]
    assert registry.get_keeper_relics(guardian) == [2]
    assert relic(registry, 2)["keeper"] == guardian

    # Subsequent transfers must use the updated index for #3.
    registry.transfer_keepership(3, stranger, sender=keeper)
    assert registry.get_keeper_relics(keeper) == [1]
    assert registry.get_keeper_relics(stranger) == [3]

    registry.transfer_keepership(1, stranger, sender=keeper)
    assert registry.get_keeper_relics(keeper) == []
    assert registry.get_keeper_relics(stranger) == [3, 1]

    # Remove first element of a 2-element shelf; #1 must swap into index 0.
    registry.transfer_keepership(3, keeper, sender=stranger)
    assert registry.get_keeper_relics(stranger) == [1]
    assert registry.get_keeper_relics(keeper) == [3]

    # And moving #1 back still resolves its (updated) index correctly.
    registry.transfer_keepership(1, keeper, sender=stranger)
    assert registry.get_keeper_relics(stranger) == []
    assert registry.get_keeper_relics(keeper) == [3, 1]


def test_create_relic_validation(registry, keeper):
    with boa.reverts("relic: empty primary_uri"):
        registry.create_relic("", "", h(1), ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: empty content_hash"):
        registry.create_relic("ar://x", "", ZERO_HASH, ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: keeper cannot be co_guardian"):
        registry.create_relic("ar://x", "", h(1), keeper, sender=keeper)

    # Empty mirror_uri is allowed (0G is an optional asynchronous mirror).
    relic_id = registry.create_relic("ar://x", "", h(1), ZERO_ADDRESS, sender=keeper)
    assert relic(registry, relic_id)["mirror_uri"] == ""


def test_transfer_keepership_validation(registry, keeper, stranger):
    create(registry, keeper, 1)
    with boa.reverts("relic: caller is not keeper"):
        registry.transfer_keepership(1, stranger, sender=stranger)
    with boa.reverts("relic: zero new_keeper"):
        registry.transfer_keepership(1, ZERO_ADDRESS, sender=keeper)
    with boa.reverts("relic: already keeper"):
        registry.transfer_keepership(1, keeper, sender=keeper)
    with boa.reverts("relic: does not exist"):
        registry.transfer_keepership(99, stranger, sender=keeper)


def test_transfer_keepership_blocked_for_revoked_relic(registry, keeper, stranger):
    create(registry, keeper, 1)
    create(registry, keeper, 2)
    registry.seal_relic(2, sender=keeper)
    registry.revoke_relic(1, sender=keeper)
    assert relic(registry, 1)["status"] == STATUS_REVOKED

    with boa.reverts("relic: revoked"):
        registry.transfer_keepership(1, stranger, sender=keeper)

    # Revoked relic stays on the original shelf; nothing lands on the recipient's shelf.
    assert relic(registry, 1)["keeper"] == keeper
    assert registry.get_keeper_relics(keeper) == [1, 2]
    assert registry.get_keeper_relics(stranger) == []

    # SEALED (non-revoked) relics remain transferable.
    registry.transfer_keepership(2, stranger, sender=keeper)
    assert registry.get_keeper_relics(stranger) == [2]
    assert registry.get_keeper_relics(keeper) == [1]


# ---------------------------------------------------------------------------
# Edition publishing
# ---------------------------------------------------------------------------


def test_publish_edition_updates_pointers(registry, keeper):
    create(registry, keeper, 1)
    boa.env.time_travel(seconds=60)
    registry.publish_edition(1, "ar://primary-v2", "0g://mirror-v2", h(22), sender=keeper)

    r = relic(registry, 1)
    assert r["edition"] == 2
    assert r["primary_uri"] == "ar://primary-v2"
    assert r["mirror_uri"] == "0g://mirror-v2"
    assert r["content_hash"] == h(22)
    assert r["updated_at"] > r["created_at"]

    registry.publish_edition(1, "ar://primary-v3", "", h(33), sender=keeper)
    r = relic(registry, 1)
    assert r["edition"] == 3
    assert r["mirror_uri"] == ""


def test_publish_edition_failures(registry, keeper, stranger):
    create(registry, keeper, 1)
    create(registry, keeper, 2)

    with boa.reverts("relic: caller is not keeper"):
        registry.publish_edition(1, "ar://v2", "", h(2), sender=stranger)
    with boa.reverts("relic: empty primary_uri"):
        registry.publish_edition(1, "", "", h(2), sender=keeper)
    with boa.reverts("relic: empty content_hash"):
        registry.publish_edition(1, "ar://v2", "", ZERO_HASH, sender=keeper)

    registry.seal_relic(1, sender=keeper)
    assert relic(registry, 1)["status"] == STATUS_SEALED
    with boa.reverts("relic: not active"):
        registry.publish_edition(1, "ar://v2", "", h(2), sender=keeper)

    registry.revoke_relic(2, sender=keeper)
    assert relic(registry, 2)["status"] == STATUS_REVOKED
    with boa.reverts("relic: not active"):
        registry.publish_edition(2, "ar://v2", "", h(2), sender=keeper)

    assert relic(registry, 1)["edition"] == 1
    assert relic(registry, 2)["edition"] == 1


def test_seal_and_revoke_state_machine(registry, keeper):
    create(registry, keeper, 1)
    registry.seal_relic(1, sender=keeper)
    with boa.reverts("relic: not active"):
        registry.seal_relic(1, sender=keeper)

    registry.revoke_relic(1, sender=keeper)
    with boa.reverts("relic: already revoked"):
        registry.revoke_relic(1, sender=keeper)


# ---------------------------------------------------------------------------
# Independent 0G mirror update
# ---------------------------------------------------------------------------


def test_set_mirror_uri_on_active_and_sealed(registry, keeper, stranger):
    create(registry, keeper, 1)

    registry.set_mirror_uri(1, "0g://late-mirror", sender=keeper)
    r = relic(registry, 1)
    assert r["mirror_uri"] == "0g://late-mirror"
    assert r["edition"] == 1

    registry.seal_relic(1, sender=keeper)
    registry.set_mirror_uri(1, "0g://after-seal", sender=keeper)
    r = relic(registry, 1)
    assert r["mirror_uri"] == "0g://after-seal"
    assert r["edition"] == 1
    assert r["status"] == STATUS_SEALED

    with boa.reverts("relic: caller is not keeper"):
        registry.set_mirror_uri(1, "0g://evil", sender=stranger)

    registry.revoke_relic(1, sender=keeper)
    with boa.reverts("relic: revoked"):
        registry.set_mirror_uri(1, "0g://after-revoke", sender=keeper)


# ---------------------------------------------------------------------------
# Inheritance timelock
# ---------------------------------------------------------------------------


def test_inheritance_full_flow(registry, keeper, guardian, stranger):
    create(registry, keeper, 1, co_guardian=guardian)
    create(registry, keeper, 2)
    create(registry, keeper, 3)

    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.initiate_inheritance(1, sender=stranger)
    with boa.reverts("inheritance: no co_guardian"):
        registry.initiate_inheritance(2, sender=guardian)

    registry.initiate_inheritance(1, sender=guardian)
    c = claim(registry, 1)
    assert c["active"] is True
    assert c["claimant"] == guardian
    assert c["unlock_at"] == c["initiated_at"] + DEFAULT_TIMELOCK

    with boa.reverts("inheritance: claim already active"):
        registry.initiate_inheritance(1, sender=guardian)

    # Only the claimant co_guardian can finalize.
    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.finalize_inheritance(1, sender=stranger)

    # 1 second before the 30-day window ends -> revert.
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK - 1)
    with boa.reverts("inheritance: timelock not elapsed"):
        registry.finalize_inheritance(1, sender=guardian)

    # Exactly DEFAULT_TIMELOCK after initiation -> success.
    boa.env.time_travel(seconds=1)
    registry.finalize_inheritance(1, sender=guardian)

    r = relic(registry, 1)
    assert r["keeper"] == guardian
    assert r["co_guardian"] == ZERO_ADDRESS
    assert claim(registry, 1)["active"] is False
    assert claim(registry, 1)["claimant"] == ZERO_ADDRESS

    # Relic #1 (index 0) swapped out: #3 moves into index 0.
    assert registry.get_keeper_relics(keeper) == [3, 2]
    assert registry.get_keeper_relics(guardian) == [1]

    # Former keeper has no power anymore; new keeper does.
    with boa.reverts("relic: caller is not keeper"):
        registry.publish_edition(1, "ar://v2", "", h(9), sender=keeper)
    registry.publish_edition(1, "ar://v2", "", h(9), sender=guardian)
    assert relic(registry, 1)["edition"] == 2


def test_timelock_after_full_duration_time_travel(registry, keeper, guardian):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    registry.finalize_inheritance(1, sender=guardian)
    assert relic(registry, 1)["keeper"] == guardian


def test_cancel_inheritance_blocks_finalize(registry, keeper, guardian, stranger):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)

    boa.env.time_travel(seconds=DEFAULT_TIMELOCK // 2)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_inheritance(1, sender=stranger)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_inheritance(1, sender=guardian)
    registry.cancel_inheritance(1, sender=keeper)
    assert claim(registry, 1)["active"] is False

    with boa.reverts("inheritance: no active claim"):
        registry.cancel_inheritance(1, sender=keeper)

    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    with boa.reverts("inheritance: no active claim"):
        registry.finalize_inheritance(1, sender=guardian)
    assert relic(registry, 1)["keeper"] == keeper
    assert relic(registry, 1)["co_guardian"] == guardian


def test_set_co_guardian_invalidates_claim(registry, keeper, guardian, stranger):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)

    with boa.reverts("relic: keeper cannot be co_guardian"):
        registry.set_co_guardian(1, keeper, sender=keeper)

    registry.set_co_guardian(1, stranger, sender=keeper)
    assert relic(registry, 1)["co_guardian"] == stranger
    assert claim(registry, 1)["active"] is False

    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    with boa.reverts("inheritance: no active claim"):
        registry.finalize_inheritance(1, sender=guardian)
    with boa.reverts("inheritance: no active claim"):
        registry.finalize_inheritance(1, sender=stranger)


def test_reassigning_same_guardian_still_invalidates_claim(registry, keeper, guardian):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)
    registry.set_co_guardian(1, guardian, sender=keeper)
    assert claim(registry, 1)["active"] is False


def test_transfer_keepership_invalidates_claim(registry, keeper, guardian, stranger):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)

    registry.transfer_keepership(1, stranger, sender=keeper)
    r = relic(registry, 1)
    assert r["keeper"] == stranger
    assert r["co_guardian"] == ZERO_ADDRESS
    assert claim(registry, 1)["active"] is False

    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    with boa.reverts("inheritance: no active claim"):
        registry.finalize_inheritance(1, sender=guardian)
    assert registry.get_keeper_relics(stranger) == [1]
    assert registry.get_keeper_relics(guardian) == []


def test_revoke_clears_claim_and_blocks_inheritance(registry, keeper, guardian):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)
    registry.revoke_relic(1, sender=keeper)
    assert claim(registry, 1)["active"] is False

    with boa.reverts("relic: revoked"):
        registry.initiate_inheritance(1, sender=guardian)
    with boa.reverts("relic: revoked"):
        registry.set_co_guardian(1, guardian, sender=keeper)


def test_inheritance_on_sealed_relic(registry, keeper, guardian):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.seal_relic(1, sender=keeper)
    registry.initiate_inheritance(1, sender=guardian)
    boa.env.time_travel(seconds=DEFAULT_TIMELOCK)
    registry.finalize_inheritance(1, sender=guardian)
    r = relic(registry, 1)
    assert r["keeper"] == guardian
    assert r["status"] == STATUS_SEALED


# ---------------------------------------------------------------------------
# Sovereignty & access control
# ---------------------------------------------------------------------------


def test_admin_has_zero_power_over_relics(registry, admin, keeper, guardian):
    create(registry, keeper, 1, co_guardian=guardian)
    registry.initiate_inheritance(1, sender=guardian)

    with boa.reverts("relic: caller is not keeper"):
        registry.publish_edition(1, "ar://hijack", "", h(666), sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.seal_relic(1, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.revoke_relic(1, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.set_mirror_uri(1, "0g://hijack", sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.transfer_keepership(1, admin, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.set_co_guardian(1, admin, sender=admin)
    with boa.reverts("relic: caller is not keeper"):
        registry.cancel_inheritance(1, sender=admin)
    with boa.reverts("inheritance: caller is not co_guardian"):
        registry.finalize_inheritance(1, sender=admin)

    r = relic(registry, 1)
    assert r["keeper"] == keeper
    assert r["primary_uri"] == "ar://primary-1"
    assert r["status"] == STATUS_ACTIVE
    assert claim(registry, 1)["active"] is True


def test_admin_functions_access_control(registry, admin, stranger, treasury):
    new_treasury = boa.env.generate_address("new_treasury")

    with boa.reverts("admin: caller is not admin"):
        registry.set_mint_fee(1, sender=stranger)
    with boa.reverts("admin: caller is not admin"):
        registry.set_treasury(new_treasury, sender=stranger)
    with boa.reverts("admin: caller is not admin"):
        registry.transfer_admin(stranger, sender=stranger)

    registry.set_mint_fee(123, sender=admin)
    assert registry.mint_fee() == 123

    with boa.reverts("treasury: zero address"):
        registry.set_treasury(ZERO_ADDRESS, sender=admin)
    registry.set_treasury(new_treasury, sender=admin)
    assert registry.treasury() == new_treasury

    with boa.reverts("admin: zero address"):
        registry.transfer_admin(ZERO_ADDRESS, sender=admin)
    registry.transfer_admin(stranger, sender=admin)
    assert registry.admin() == stranger
    with boa.reverts("admin: caller is not admin"):
        registry.set_mint_fee(0, sender=admin)


# ---------------------------------------------------------------------------
# Mint fee handling
# ---------------------------------------------------------------------------


def test_zero_mint_fee(registry, keeper, treasury):
    before = boa.env.get_balance(treasury)
    create(registry, keeper, 1, value=0)
    assert boa.env.get_balance(treasury) == before
    with boa.reverts("fee: incorrect value"):
        create(registry, keeper, 2, value=1)


def test_nonzero_mint_fee_forwarded_to_treasury(deploy, keeper, treasury):
    fee = 10**15
    registry = deploy(fee)
    assert registry.mint_fee() == fee

    treasury_before = boa.env.get_balance(treasury)
    keeper_before = boa.env.get_balance(keeper)

    relic_id = create(registry, keeper, 1, value=fee)
    assert relic_id == 1
    assert boa.env.get_balance(treasury) == treasury_before + fee
    assert boa.env.get_balance(registry.address) == 0
    assert boa.env.get_balance(keeper) <= keeper_before - fee

    with boa.reverts("fee: incorrect value"):
        create(registry, keeper, 2, value=fee - 1)
    with boa.reverts("fee: incorrect value"):
        create(registry, keeper, 2, value=fee + 1)
    with boa.reverts("fee: incorrect value"):
        create(registry, keeper, 2, value=0)

    assert registry.next_relic_id() == 2
    assert boa.env.get_balance(treasury) == treasury_before + fee
