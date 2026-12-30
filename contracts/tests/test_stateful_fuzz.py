"""
Stateful invariant fuzz tests for FamilyRelicRegistry.vy v2 using
Hypothesis RuleBasedStateMachine + titanoboa.

Checks after every transition:
1. Keeper shelf bijection & no duplicates (only ACTIVE/SEALED relics on shelf).
2. Internal `relic_index_in_keeper` matches exact array index for every shelf item.
3. Guardian shelf bijection & no duplicates (`guardian_relic_ids[0x0] == []`).
4. Internal `relic_index_in_guardian` matches exact array index for every guardian item.
5. `keeper != co_guardian`, `keeper != 0x0`, and `keeper != registry.address`.
6. Revoked relics have `co_guardian == 0x0`, `pending_keepers == 0x0`, `claims.active == False`,
   and appear in neither keeper nor guardian indexes.
7. Active claims always satisfy `claimant == co_guardian != 0x0` and `status != STATUS_REVOKED`.
8. Contract ETH balance equals `accrued_fees`.
"""

from __future__ import annotations

import boa
from hypothesis import settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, invariant, rule

from conftest import CONTRACT_PATH

ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
STATUS_ACTIVE = 1
STATUS_SEALED = 2
STATUS_REVOKED = 3
DEFAULT_TIMELOCK = 2_592_000
MAX_MINT_FEE = 10**17


class FamilyRelicRegistryStateMachine(RuleBasedStateMachine):
    def __init__(self):
        super().__init__()
        self._anchor = boa.env.anchor()
        self._anchor.__enter__()
        self.reg = _SHARED_REGISTRY
        self.admin = _SHARED_ADMIN
        self.treasury = _SHARED_TREASURY
        self.actors = list(_SHARED_ACTORS)
        self.created_ids: list[int] = []
        self._counter = 1

    def teardown(self):
        self._anchor.__exit__(None, None, None)

    def _pick_id(self, id_idx: int) -> int | None:
        if not self.created_ids:
            return None
        return self.created_ids[id_idx % len(self.created_ids)]

    def _hash(self) -> bytes:
        val = self._counter
        self._counter += 1
        return val.to_bytes(32, "big")

    @rule(
        actor_idx=st.integers(min_value=0, max_value=3),
        guardian_idx=st.integers(min_value=-1, max_value=3),
        has_mirror=st.booleans(),
    )
    def create_relic(self, actor_idx: int, guardian_idx: int, has_mirror: bool):
        sender = self.actors[actor_idx]
        guardian = ZERO_ADDRESS if guardian_idx < 0 else self.actors[guardian_idx]
        if guardian == sender:
            guardian = ZERO_ADDRESS
        fee = self.reg.mint_fee()
        rid = self.reg.create_relic(
            f"ar://fuzz-{self._counter}",
            f"0g://fuzz-{self._counter}" if has_mirror else "",
            self._hash(),
            guardian,
            sender=sender,
            value=fee,
        )
        self.created_ids.append(rid)

    @rule(id_idx=st.integers(min_value=0, max_value=50), has_mirror=st.booleans())
    def publish_edition(self, id_idx: int, has_mirror: bool):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] != STATUS_ACTIVE:
            return
        self.reg.publish_edition(
            rid,
            f"ar://ed-{self._counter}",
            f"0g://ed-{self._counter}" if has_mirror else "",
            self._hash(),
            sender=r[0],
        )

    @rule(id_idx=st.integers(min_value=0, max_value=50), clear=st.booleans())
    def set_mirror_uri(self, id_idx: int, clear: bool):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        status = r[6]
        if status == STATUS_REVOKED:
            return
        if status == STATUS_SEALED and clear:
            return
        self.reg.set_mirror_uri(
            rid,
            "" if clear else f"0g://m-{self._counter}",
            sender=r[0],
        )

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def seal_relic(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] != STATUS_ACTIVE:
            return
        self.reg.seal_relic(rid, sender=r[0])

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def revoke_relic(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] == STATUS_REVOKED:
            return
        self.reg.revoke_relic(rid, sender=r[0])

    @rule(
        id_idx=st.integers(min_value=0, max_value=50),
        guardian_idx=st.integers(min_value=-1, max_value=3),
    )
    def set_co_guardian(self, id_idx: int, guardian_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] == STATUS_REVOKED:
            return
        keeper = r[0]
        new_guardian = ZERO_ADDRESS if guardian_idx < 0 else self.actors[guardian_idx]
        if new_guardian == keeper:
            return
        self.reg.set_co_guardian(rid, new_guardian, sender=keeper)

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def renounce_co_guardian(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] == STATUS_REVOKED or r[1] == ZERO_ADDRESS:
            return
        self.reg.renounce_co_guardian(rid, sender=r[1])

    @rule(
        id_idx=st.integers(min_value=0, max_value=50),
        to_idx=st.integers(min_value=0, max_value=3),
    )
    def offer_keepership(self, id_idx: int, to_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] == STATUS_REVOKED:
            return
        new_keeper = self.actors[to_idx]
        if new_keeper == r[0]:
            return
        self.reg.offer_keepership(rid, new_keeper, sender=r[0])

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def cancel_keepership_offer(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if self.reg.pending_keepers(rid) == ZERO_ADDRESS:
            return
        self.reg.cancel_keepership_offer(rid, sender=r[0])

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def accept_keepership(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        pending = self.reg.pending_keepers(rid)
        if r[6] == STATUS_REVOKED or pending == ZERO_ADDRESS:
            return
        self.reg.accept_keepership(rid, sender=pending)

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def initiate_inheritance(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        if r[6] == STATUS_REVOKED or r[1] == ZERO_ADDRESS:
            return
        if self.reg.claims(rid)[3]:
            return
        self.reg.initiate_inheritance(rid, sender=r[1])

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def cancel_inheritance(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        if not self.reg.claims(rid)[3]:
            return
        self.reg.cancel_inheritance(rid, sender=self.reg.relics(rid)[0])

    @rule(delta=st.integers(min_value=1, max_value=DEFAULT_TIMELOCK + 100))
    def time_travel(self, delta: int):
        boa.env.time_travel(seconds=delta)

    @rule(id_idx=st.integers(min_value=0, max_value=50))
    def finalize_inheritance(self, id_idx: int):
        rid = self._pick_id(id_idx)
        if rid is None:
            return
        r = self.reg.relics(rid)
        c = self.reg.claims(rid)
        if r[6] == STATUS_REVOKED or not c[3]:
            return
        if boa.env.evm.patch.timestamp < c[2]:
            return
        self.reg.finalize_inheritance(rid, sender=c[0])

    @rule(fee=st.sampled_from([0, 10**12, 10**15, MAX_MINT_FEE]))
    def set_mint_fee(self, fee: int):
        self.reg.set_mint_fee(fee, sender=self.admin)

    @rule()
    def withdraw_fees(self):
        if self.reg.accrued_fees() == 0:
            return
        self.reg.withdraw_fees(sender=self.treasury)

    @invariant()
    def check_all_invariants(self):
        # 1. Balance matches accrued_fees.
        assert boa.env.get_balance(self.reg.address) == self.reg.accrued_fees()

        # 2. Zero address never holds keeper or guardian shelf entries.
        assert self.reg.get_keeper_relics(ZERO_ADDRESS) == []
        assert self.reg.get_guardian_relics(ZERO_ADDRESS) == []

        keeper_shelves = {a: self.reg.get_keeper_relics(a) for a in self.actors}
        guardian_shelves = {a: self.reg.get_guardian_relics(a) for a in self.actors}

        for a in self.actors:
            assert len(keeper_shelves[a]) == len(set(keeper_shelves[a]))
            assert len(guardian_shelves[a]) == len(set(guardian_shelves[a]))

        keeper_idx_map = self.reg._storage.relic_index_in_keeper.get()
        guardian_idx_map = self.reg._storage.relic_index_in_guardian.get()

        expected_keeper: dict[str, set[int]] = {a: set() for a in self.actors}
        expected_guardian: dict[str, set[int]] = {a: set() for a in self.actors}

        next_id = self.reg.next_relic_id()
        for rid in range(1, next_id):
            r = self.reg.relics(rid)
            keeper, co_guardian, _p, _m, _h, _ed, status, created_at, updated_at = r
            c_claimant, _init_at, _unlock_at, c_active = self.reg.claims(rid)
            pending = self.reg.pending_keepers(rid)

            assert status in (STATUS_ACTIVE, STATUS_SEALED, STATUS_REVOKED)
            assert keeper != ZERO_ADDRESS
            assert keeper != self.reg.address
            assert keeper != co_guardian
            assert created_at <= updated_at

            if status == STATUS_REVOKED:
                assert co_guardian == ZERO_ADDRESS
                assert pending == ZERO_ADDRESS
                assert c_active is False
            else:
                expected_keeper[keeper].add(rid)
                pos = keeper_idx_map.get(rid, 0)
                assert keeper_shelves[keeper][pos] == rid

                if co_guardian != ZERO_ADDRESS:
                    expected_guardian[co_guardian].add(rid)
                    gpos = guardian_idx_map.get(rid, 0)
                    assert guardian_shelves[co_guardian][gpos] == rid

            if c_active:
                assert status != STATUS_REVOKED
                assert co_guardian != ZERO_ADDRESS
                assert c_claimant == co_guardian

        for a in self.actors:
            assert set(keeper_shelves[a]) == expected_keeper[a]
            assert set(guardian_shelves[a]) == expected_guardian[a]


# Module-level shared deployment for fast Hypothesis runs (each example runs inside boa.env.anchor).
_SHARED_ADMIN = None
_SHARED_TREASURY = None
_SHARED_ACTORS = None
_SHARED_REGISTRY = None


def test_stateful_invariants():
    global _SHARED_ADMIN, _SHARED_TREASURY, _SHARED_ACTORS, _SHARED_REGISTRY

    with boa.env.anchor():
        _SHARED_ADMIN = boa.env.generate_address("fuzz_admin")
        _SHARED_TREASURY = boa.env.generate_address("fuzz_treasury")
        _SHARED_ACTORS = [boa.env.generate_address(f"fuzz_actor_{i}") for i in range(4)]
        for addr in [_SHARED_ADMIN, *_SHARED_ACTORS]:
            boa.env.set_balance(addr, 100 * 10**18)
        with boa.env.prank(_SHARED_ADMIN):
            _SHARED_REGISTRY = boa.load(str(CONTRACT_PATH), _SHARED_TREASURY, 0)

        FamilyRelicRegistryStateMachine.TestCase.settings = settings(
            max_examples=40,
            stateful_step_count=35,
            deadline=None,
        )
        tc = FamilyRelicRegistryStateMachine.TestCase()
        tc.runTest()
