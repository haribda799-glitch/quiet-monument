# pragma version ==0.4.3
"""
@title FamilyRelicRegistry
@author Quiet Monument
@license MIT
@notice Soulbound "Family Shelf" registry for Quiet Monument relics.
        Stores ONLY cryptographic pointers (primary_uri / mirror_uri),
        the SHA-256 content_hash of the encrypted `.relic.enc` container,
        edition numbers, statuses, timestamps, and EVM addresses.
        NEVER stores names, dates, emails, photos, or notes (Zero PII On-Chain).
@dev    Non-tradable: there is intentionally no ERC-721 approve /
        setApprovalForAll / transferFrom surface. Keepership moves only via
        two-step `offer_keepership` / `accept_keepership` (preventing
        unsolicited shelf spam) or a finalized 30-day inheritance timelock.
        Any keeper-only state mutator automatically cancels a pending
        inheritance claim (proof of life). On-chain swap-and-pop indexes track
        both active/sealed keeper shelves and co-guardian assignments; revoking
        a relic removes it from both indexes while preserving historical reads.
        The `admin` role transfers in two steps, enforces `MAX_MINT_FEE`, and
        has zero power over any user's relic. Mint fees accrue via pull-payment
        (`withdraw_fees`) so a reverting or gas-burning treasury can never
        block relic creation.
"""

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

STATUS_ACTIVE: public(constant(uint8)) = 1
STATUS_SEALED: public(constant(uint8)) = 2
STATUS_REVOKED: public(constant(uint8)) = 3

DEFAULT_TIMELOCK: public(constant(uint256)) = 2_592_000  # 30 days in seconds
MAX_RELICS_PER_KEEPER: public(constant(uint256)) = 256
MAX_BATCH_QUERY: public(constant(uint256)) = 64
MAX_MINT_FEE: public(constant(uint256)) = 10**17  # 0.1 ETH

# ---------------------------------------------------------------------------
# Structs
# ---------------------------------------------------------------------------

struct Relic:
    keeper: address
    co_guardian: address
    primary_uri: String[256]
    mirror_uri: String[256]
    content_hash: bytes32
    edition: uint32
    status: uint8
    created_at: uint256
    updated_at: uint256

struct InheritanceClaim:
    claimant: address
    initiated_at: uint256
    unlock_at: uint256
    active: bool

# ---------------------------------------------------------------------------
# Events
# ---------------------------------------------------------------------------

event RelicCreated:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    co_guardian: indexed(address)
    primary_uri: String[256]
    mirror_uri: String[256]
    content_hash: bytes32
    edition: uint32

event EditionPublished:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    edition: uint32
    primary_uri: String[256]
    mirror_uri: String[256]
    content_hash: bytes32

event MirrorUriUpdated:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    mirror_uri: String[256]

event RelicSealed:
    relic_id: indexed(uint256)
    keeper: indexed(address)

event RelicRevoked:
    relic_id: indexed(uint256)
    keeper: indexed(address)

event CoGuardianUpdated:
    relic_id: indexed(uint256)
    previous_guardian: indexed(address)
    new_guardian: indexed(address)

event KeepershipOffered:
    relic_id: indexed(uint256)
    current_keeper: indexed(address)
    proposed_keeper: indexed(address)

event KeepershipOfferCancelled:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    cancelled_proposed_keeper: indexed(address)

event KeeperTransferred:
    relic_id: indexed(uint256)
    previous_keeper: indexed(address)
    new_keeper: indexed(address)
    via_inheritance: bool

event InheritanceInitiated:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    claimant: indexed(address)
    unlock_at: uint256

event InheritanceCancelled:
    relic_id: indexed(uint256)
    claimant: indexed(address)
    cancelled_by: indexed(address)

event MintFeeUpdated:
    previous_fee: uint256
    new_fee: uint256

event TreasuryUpdated:
    previous_treasury: indexed(address)
    new_treasury: indexed(address)

event AdminTransferStarted:
    current_admin: indexed(address)
    pending_admin: indexed(address)

event AdminTransferred:
    previous_admin: indexed(address)
    new_admin: indexed(address)

event FeesWithdrawn:
    treasury: indexed(address)
    amount: uint256

# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------

admin: public(address)
pending_admin: public(address)
treasury: public(address)
mint_fee: public(uint256)
accrued_fees: public(uint256)
next_relic_id: public(uint256)

relics: public(HashMap[uint256, Relic])
claims: public(HashMap[uint256, InheritanceClaim])
pending_keepers: public(HashMap[uint256, address])

# Family Shelf on-chain index (O(1) swap-and-pop removal)
keeper_relic_ids: HashMap[address, DynArray[uint256, MAX_RELICS_PER_KEEPER]]
relic_index_in_keeper: HashMap[uint256, uint256]

# Co-guardian on-chain index (O(1) swap-and-pop removal)
guardian_relic_ids: HashMap[address, DynArray[uint256, MAX_RELICS_PER_KEEPER]]
relic_index_in_guardian: HashMap[uint256, uint256]

# ---------------------------------------------------------------------------
# Constructor
# ---------------------------------------------------------------------------

@deploy
def __init__(treasury: address, mint_fee: uint256):
    assert treasury != empty(address), "treasury: zero address"
    assert mint_fee <= MAX_MINT_FEE, "fee: exceeds max mint fee"
    self.admin = msg.sender
    self.treasury = treasury
    self.mint_fee = mint_fee
    self.next_relic_id = 1

# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

@internal
@view
def _assert_keeper(relic_id: uint256):
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    assert self.relics[relic_id].keeper == msg.sender, "relic: caller is not keeper"


@internal
def _add_to_keeper(keeper: address, relic_id: uint256):
    count: uint256 = len(self.keeper_relic_ids[keeper])
    assert count < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"
    self.relic_index_in_keeper[relic_id] = count
    self.keeper_relic_ids[keeper].append(relic_id)


@internal
def _remove_from_keeper(keeper: address, relic_id: uint256):
    idx: uint256 = self.relic_index_in_keeper[relic_id]
    last_idx: uint256 = len(self.keeper_relic_ids[keeper]) - 1
    if idx != last_idx:
        last_id: uint256 = self.keeper_relic_ids[keeper][last_idx]
        self.keeper_relic_ids[keeper][idx] = last_id
        self.relic_index_in_keeper[last_id] = idx
    self.keeper_relic_ids[keeper].pop()
    self.relic_index_in_keeper[relic_id] = 0


@internal
def _add_to_guardian(guardian: address, relic_id: uint256):
    count: uint256 = len(self.guardian_relic_ids[guardian])
    assert count < MAX_RELICS_PER_KEEPER, "shelf: guardian relic limit reached"
    self.relic_index_in_guardian[relic_id] = count
    self.guardian_relic_ids[guardian].append(relic_id)


@internal
def _remove_from_guardian(guardian: address, relic_id: uint256):
    idx: uint256 = self.relic_index_in_guardian[relic_id]
    last_idx: uint256 = len(self.guardian_relic_ids[guardian]) - 1
    if idx != last_idx:
        last_id: uint256 = self.guardian_relic_ids[guardian][last_idx]
        self.guardian_relic_ids[guardian][idx] = last_id
        self.relic_index_in_guardian[last_id] = idx
    self.guardian_relic_ids[guardian].pop()
    self.relic_index_in_guardian[relic_id] = 0


@internal
def _clear_claim(relic_id: uint256, cancelled_by: address):
    if self.claims[relic_id].active:
        claimant: address = self.claims[relic_id].claimant
        self.claims[relic_id] = empty(InheritanceClaim)
        log InheritanceCancelled(relic_id=relic_id, claimant=claimant, cancelled_by=cancelled_by)


@internal
def _clear_pending_offer(relic_id: uint256):
    pending: address = self.pending_keepers[relic_id]
    if pending != empty(address):
        current_keeper: address = self.relics[relic_id].keeper
        self.pending_keepers[relic_id] = empty(address)
        log KeepershipOfferCancelled(
            relic_id=relic_id,
            keeper=current_keeper,
            cancelled_proposed_keeper=pending,
        )


@internal
def _move_keepership(relic_id: uint256, new_keeper: address, via_inheritance: bool):
    previous_keeper: address = self.relics[relic_id].keeper
    previous_guardian: address = self.relics[relic_id].co_guardian

    self._remove_from_keeper(previous_keeper, relic_id)
    self._add_to_keeper(new_keeper, relic_id)

    if previous_guardian != empty(address):
        self._remove_from_guardian(previous_guardian, relic_id)
        self.relics[relic_id].co_guardian = empty(address)
        log CoGuardianUpdated(
            relic_id=relic_id,
            previous_guardian=previous_guardian,
            new_guardian=empty(address),
        )

    self.relics[relic_id].keeper = new_keeper
    self.relics[relic_id].updated_at = block.timestamp

    if via_inheritance:
        self.claims[relic_id] = empty(InheritanceClaim)
    else:
        self._clear_claim(relic_id, msg.sender)

    log KeeperTransferred(
        relic_id=relic_id,
        previous_keeper=previous_keeper,
        new_keeper=new_keeper,
        via_inheritance=via_inheritance,
    )

# ---------------------------------------------------------------------------
# Relic lifecycle
# ---------------------------------------------------------------------------

@payable
@nonreentrant
@external
def create_relic(
    primary_uri: String[256],
    mirror_uri: String[256],
    content_hash: bytes32,
    co_guardian: address,
) -> uint256:
    """
    @notice Create a new relic on the caller's Family Shelf.
    @param primary_uri Mandatory primary archive pointer (e.g. "ar://<txId>").
    @param mirror_uri Optional independent mirror pointer (e.g. "0g://<root>"), may be "".
    @param content_hash SHA-256 of the entire `.relic.enc` container.
    @param co_guardian Optional co-guardian able to start inheritance (may be zero).
    @return The newly assigned relic id.
    """
    assert msg.value == self.mint_fee, "fee: incorrect value"
    assert len(primary_uri) > 0, "relic: empty primary_uri"
    assert content_hash != empty(bytes32), "relic: empty content_hash"
    assert co_guardian != msg.sender, "relic: keeper cannot be co_guardian"
    assert len(self.keeper_relic_ids[msg.sender]) < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"

    relic_id: uint256 = self.next_relic_id
    self.next_relic_id = relic_id + 1

    self.relics[relic_id] = Relic(
        keeper=msg.sender,
        co_guardian=co_guardian,
        primary_uri=primary_uri,
        mirror_uri=mirror_uri,
        content_hash=content_hash,
        edition=1,
        status=STATUS_ACTIVE,
        created_at=block.timestamp,
        updated_at=block.timestamp,
    )
    self._add_to_keeper(msg.sender, relic_id)
    if co_guardian != empty(address):
        self._add_to_guardian(co_guardian, relic_id)

    # Pull-payment accrual: treasury issues can never block relic creation.
    if msg.value > 0:
        self.accrued_fees += msg.value

    log RelicCreated(
        relic_id=relic_id,
        keeper=msg.sender,
        co_guardian=co_guardian,
        primary_uri=primary_uri,
        mirror_uri=mirror_uri,
        content_hash=content_hash,
        edition=1,
    )

    return relic_id


@external
def publish_edition(
    relic_id: uint256,
    new_primary_uri: String[256],
    new_mirror_uri: String[256],
    new_content_hash: bytes32,
):
    """
    @notice Publish a new edition of an ACTIVE relic (keeper only).
            Automatically cancels any pending inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status == STATUS_ACTIVE, "relic: not active"
    assert len(new_primary_uri) > 0, "relic: empty primary_uri"
    assert new_content_hash != empty(bytes32), "relic: empty content_hash"

    new_edition: uint32 = self.relics[relic_id].edition + 1
    self.relics[relic_id].edition = new_edition
    self.relics[relic_id].primary_uri = new_primary_uri
    self.relics[relic_id].mirror_uri = new_mirror_uri
    self.relics[relic_id].content_hash = new_content_hash
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)

    log EditionPublished(
        relic_id=relic_id,
        keeper=msg.sender,
        edition=new_edition,
        primary_uri=new_primary_uri,
        mirror_uri=new_mirror_uri,
        content_hash=new_content_hash,
    )


@external
def set_mirror_uri(relic_id: uint256, new_mirror_uri: String[256]):
    """
    @notice Update the independent mirror pointer without bumping the edition.
            For SEALED relics, adding or updating a backup mirror is allowed
            while `primary_uri`, `content_hash`, and `edition` remain immutable;
            clearing an existing mirror back to "" is forbidden once sealed.
            Automatically cancels any pending inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    status: uint8 = self.relics[relic_id].status
    assert status != STATUS_REVOKED, "relic: revoked"
    assert not (status == STATUS_SEALED and len(new_mirror_uri) == 0), "mirror: cannot clear on sealed relic"

    self.relics[relic_id].mirror_uri = new_mirror_uri
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)

    log MirrorUriUpdated(relic_id=relic_id, keeper=msg.sender, mirror_uri=new_mirror_uri)


@external
def seal_relic(relic_id: uint256):
    """
    @notice Permanently freeze editions of an ACTIVE relic (keeper only).
            Automatically cancels any pending inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status == STATUS_ACTIVE, "relic: not active"

    self.relics[relic_id].status = STATUS_SEALED
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)

    log RelicSealed(relic_id=relic_id, keeper=msg.sender)


@external
def revoke_relic(relic_id: uint256):
    """
    @notice Revoke a relic (keeper only). Frees both the keeper's shelf slot
            and any co-guardian's index slot, clears any pending inheritance
            claim and keepership offer, and leaves `relics[relic_id]` readable
            forever with `STATUS_REVOKED`.
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: already revoked"

    self._remove_from_keeper(msg.sender, relic_id)

    previous_guardian: address = self.relics[relic_id].co_guardian
    if previous_guardian != empty(address):
        self._remove_from_guardian(previous_guardian, relic_id)
        self.relics[relic_id].co_guardian = empty(address)
        log CoGuardianUpdated(
            relic_id=relic_id,
            previous_guardian=previous_guardian,
            new_guardian=empty(address),
        )

    self._clear_claim(relic_id, msg.sender)
    self._clear_pending_offer(relic_id)

    self.relics[relic_id].status = STATUS_REVOKED
    self.relics[relic_id].updated_at = block.timestamp

    log RelicRevoked(relic_id=relic_id, keeper=msg.sender)


@external
def set_co_guardian(relic_id: uint256, new_guardian: address):
    """
    @notice Set or clear (zero address) the co-guardian (keeper only).
            Maintains the on-chain guardian index and automatically cancels
            any active inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert new_guardian != msg.sender, "relic: keeper cannot be co_guardian"

    previous_guardian: address = self.relics[relic_id].co_guardian
    if previous_guardian != new_guardian:
        if previous_guardian != empty(address):
            self._remove_from_guardian(previous_guardian, relic_id)
        if new_guardian != empty(address):
            self._add_to_guardian(new_guardian, relic_id)
        self.relics[relic_id].co_guardian = new_guardian

    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)

    log CoGuardianUpdated(
        relic_id=relic_id,
        previous_guardian=previous_guardian,
        new_guardian=new_guardian,
    )


@external
def renounce_co_guardian(relic_id: uint256):
    """
    @notice Allow the designated co-guardian to opt out of guardianship,
            freeing their guardian index slot and cancelling any pending claim.
    """
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    guardian: address = self.relics[relic_id].co_guardian
    assert guardian != empty(address), "guardian: no co_guardian"
    assert msg.sender == guardian, "guardian: caller is not co_guardian"

    self._remove_from_guardian(guardian, relic_id)
    self.relics[relic_id].co_guardian = empty(address)
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)

    log CoGuardianUpdated(
        relic_id=relic_id,
        previous_guardian=guardian,
        new_guardian=empty(address),
    )

# ---------------------------------------------------------------------------
# Two-step keepership transfer
# ---------------------------------------------------------------------------

@external
def offer_keepership(relic_id: uint256, new_keeper: address):
    """
    @notice Propose transferring keepership to `new_keeper` (keeper only).
            The recipient must call `accept_keepership` to complete the handoff.
            Automatically cancels any pending inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert new_keeper != empty(address), "relic: zero new_keeper"
    assert new_keeper != self, "relic: cannot transfer to registry"
    assert new_keeper != self.relics[relic_id].keeper, "relic: already keeper"

    self._clear_claim(relic_id, msg.sender)
    self.pending_keepers[relic_id] = new_keeper
    self.relics[relic_id].updated_at = block.timestamp

    log KeepershipOffered(
        relic_id=relic_id,
        current_keeper=msg.sender,
        proposed_keeper=new_keeper,
    )


@external
def cancel_keepership_offer(relic_id: uint256):
    """
    @notice Withdraw a pending keepership offer (keeper only).
            Automatically cancels any pending inheritance claim (proof of life).
    """
    self._assert_keeper(relic_id)
    pending: address = self.pending_keepers[relic_id]
    assert pending != empty(address), "keepership: no active offer"

    self._clear_claim(relic_id, msg.sender)
    self.pending_keepers[relic_id] = empty(address)
    self.relics[relic_id].updated_at = block.timestamp

    log KeepershipOfferCancelled(
        relic_id=relic_id,
        keeper=msg.sender,
        cancelled_proposed_keeper=pending,
    )


@external
def accept_keepership(relic_id: uint256):
    """
    @notice Accept a pending keepership offer (proposed keeper only).
            Resets the co-guardian and clears any active inheritance claim.
    """
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    pending: address = self.pending_keepers[relic_id]
    assert pending != empty(address), "keepership: no active offer"
    assert msg.sender == pending, "keepership: caller is not pending keeper"
    assert len(self.keeper_relic_ids[msg.sender]) < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"

    self.pending_keepers[relic_id] = empty(address)
    self._move_keepership(relic_id, msg.sender, False)

# ---------------------------------------------------------------------------
# Inheritance timelock
# ---------------------------------------------------------------------------

@external
def initiate_inheritance(relic_id: uint256):
    """
    @notice Co-guardian starts a 30-day inheritance timelock.
    """
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    guardian: address = self.relics[relic_id].co_guardian
    assert guardian != empty(address), "inheritance: no co_guardian"
    assert msg.sender == guardian, "inheritance: caller is not co_guardian"
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert not self.claims[relic_id].active, "inheritance: claim already active"

    unlock_at: uint256 = block.timestamp + DEFAULT_TIMELOCK
    self.claims[relic_id] = InheritanceClaim(
        claimant=msg.sender,
        initiated_at=block.timestamp,
        unlock_at=unlock_at,
        active=True,
    )

    log InheritanceInitiated(
        relic_id=relic_id,
        keeper=self.relics[relic_id].keeper,
        claimant=msg.sender,
        unlock_at=unlock_at,
    )


@external
def cancel_inheritance(relic_id: uint256):
    """
    @notice Keeper cancels an active inheritance claim at any time.
    """
    self._assert_keeper(relic_id)
    assert self.claims[relic_id].active, "inheritance: no active claim"
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id, msg.sender)


@external
def finalize_inheritance(relic_id: uint256):
    """
    @notice Co-guardian completes inheritance after the timelock elapses.
            Automatically cancels any pending keepership offer.
    """
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    claim: InheritanceClaim = self.claims[relic_id]
    assert claim.active, "inheritance: no active claim"
    assert msg.sender == self.relics[relic_id].co_guardian, "inheritance: caller is not co_guardian"
    assert msg.sender == claim.claimant, "inheritance: caller is not claimant"
    assert block.timestamp >= claim.unlock_at, "inheritance: timelock not elapsed"
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert len(self.keeper_relic_ids[msg.sender]) < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"

    self._clear_pending_offer(relic_id)
    self._move_keepership(relic_id, msg.sender, True)

# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------

@external
@view
def get_keeper_relics(keeper: address) -> DynArray[uint256, MAX_RELICS_PER_KEEPER]:
    """
    @notice Return every active or sealed relic id currently on `keeper`'s Family Shelf.
    """
    return self.keeper_relic_ids[keeper]


@external
@view
def get_guardian_relics(guardian: address) -> DynArray[uint256, MAX_RELICS_PER_KEEPER]:
    """
    @notice Return every active or sealed relic id where `guardian` is the co-guardian.
    """
    return self.guardian_relic_ids[guardian]


@external
@view
def get_relics(ids: DynArray[uint256, MAX_BATCH_QUERY]) -> DynArray[Relic, MAX_BATCH_QUERY]:
    """
    @notice Batch-read relic records for up to MAX_BATCH_QUERY ids.
    """
    result: DynArray[Relic, MAX_BATCH_QUERY] = []
    for relic_id: uint256 in ids:
        result.append(self.relics[relic_id])
    return result


@external
@view
def get_claims(ids: DynArray[uint256, MAX_BATCH_QUERY]) -> DynArray[InheritanceClaim, MAX_BATCH_QUERY]:
    """
    @notice Batch-read inheritance claims for up to MAX_BATCH_QUERY ids.
    """
    result: DynArray[InheritanceClaim, MAX_BATCH_QUERY] = []
    for relic_id: uint256 in ids:
        result.append(self.claims[relic_id])
    return result

# ---------------------------------------------------------------------------
# Admin & pull-payment fee withdrawal (zero power over relics)
# ---------------------------------------------------------------------------

@external
def set_mint_fee(new_fee: uint256):
    assert msg.sender == self.admin, "admin: caller is not admin"
    assert new_fee <= MAX_MINT_FEE, "fee: exceeds max mint fee"
    previous_fee: uint256 = self.mint_fee
    self.mint_fee = new_fee
    log MintFeeUpdated(previous_fee=previous_fee, new_fee=new_fee)


@external
def set_treasury(new_treasury: address):
    assert msg.sender == self.admin, "admin: caller is not admin"
    assert new_treasury != empty(address), "treasury: zero address"
    previous_treasury: address = self.treasury
    self.treasury = new_treasury
    log TreasuryUpdated(previous_treasury=previous_treasury, new_treasury=new_treasury)


@external
def transfer_admin(new_admin: address):
    """
    @notice Start a two-step admin transfer. The recipient must call `accept_admin`.
    """
    assert msg.sender == self.admin, "admin: caller is not admin"
    assert new_admin != empty(address), "admin: zero address"
    self.pending_admin = new_admin
    log AdminTransferStarted(current_admin=self.admin, pending_admin=new_admin)


@external
def accept_admin():
    """
    @notice Complete a pending two-step admin transfer (pending admin only).
    """
    pending: address = self.pending_admin
    assert pending != empty(address), "admin: no pending admin"
    assert msg.sender == pending, "admin: caller is not pending admin"
    previous_admin: address = self.admin
    self.admin = pending
    self.pending_admin = empty(address)
    log AdminTransferred(previous_admin=previous_admin, new_admin=pending)


@nonreentrant
@external
def withdraw_fees():
    """
    @notice Pull accrued mint fees to the configured `treasury`.
            Callable by either `treasury` or `admin`.
    """
    assert msg.sender == self.treasury or msg.sender == self.admin, "fees: caller is not treasury or admin"
    amount: uint256 = self.accrued_fees
    assert amount > 0, "fees: nothing to withdraw"
    target_treasury: address = self.treasury
    self.accrued_fees = 0
    log FeesWithdrawn(treasury=target_treasury, amount=amount)
    raw_call(target_treasury, b"", value=amount)
