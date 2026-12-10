# pragma version ^0.4.0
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
        `transfer_keepership` or a finalized 30-day inheritance timelock.
        The `admin` role can only adjust `mint_fee`, `treasury`, and the admin
        address itself; it has zero power over any user's relic.
"""

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

STATUS_ACTIVE: public(constant(uint8)) = 1
STATUS_SEALED: public(constant(uint8)) = 2
STATUS_REVOKED: public(constant(uint8)) = 3

DEFAULT_TIMELOCK: public(constant(uint256)) = 2_592_000  # 30 days in seconds
MAX_RELICS_PER_KEEPER: public(constant(uint256)) = 256

# ---------------------------------------------------------------------------
# Structs
# ---------------------------------------------------------------------------

struct Relic:
    keeper: address
    co_guardian: address
    primary_uri: String[128]
    mirror_uri: String[128]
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
    primary_uri: String[128]
    mirror_uri: String[128]
    content_hash: bytes32
    edition: uint32

event EditionPublished:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    edition: uint32
    primary_uri: String[128]
    mirror_uri: String[128]
    content_hash: bytes32

event MirrorUriUpdated:
    relic_id: indexed(uint256)
    keeper: indexed(address)
    mirror_uri: String[128]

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

event KeeperTransferred:
    relic_id: indexed(uint256)
    previous_keeper: indexed(address)
    new_keeper: indexed(address)
    via_inheritance: bool

event InheritanceInitiated:
    relic_id: indexed(uint256)
    claimant: indexed(address)
    initiated_at: uint256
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

event AdminTransferred:
    previous_admin: indexed(address)
    new_admin: indexed(address)

# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------

admin: public(address)
treasury: public(address)
mint_fee: public(uint256)
next_relic_id: public(uint256)

relics: public(HashMap[uint256, Relic])
claims: public(HashMap[uint256, InheritanceClaim])

# Family Shelf on-chain index (O(1) swap-and-pop removal)
keeper_relic_ids: HashMap[address, DynArray[uint256, MAX_RELICS_PER_KEEPER]]
relic_index_in_keeper: HashMap[uint256, uint256]

# ---------------------------------------------------------------------------
# Constructor
# ---------------------------------------------------------------------------

@deploy
def __init__(treasury: address, mint_fee: uint256):
    assert treasury != empty(address), "treasury: zero address"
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
def _clear_claim(relic_id: uint256):
    if self.claims[relic_id].active:
        claimant: address = self.claims[relic_id].claimant
        self.claims[relic_id] = empty(InheritanceClaim)
        log InheritanceCancelled(relic_id=relic_id, claimant=claimant, cancelled_by=msg.sender)


@internal
def _move_keepership(relic_id: uint256, new_keeper: address, via_inheritance: bool):
    previous_keeper: address = self.relics[relic_id].keeper
    self._remove_from_keeper(previous_keeper, relic_id)
    self._add_to_keeper(new_keeper, relic_id)

    self.relics[relic_id].keeper = new_keeper
    self.relics[relic_id].co_guardian = empty(address)
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id)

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
    primary_uri: String[128],
    mirror_uri: String[128],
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

    log RelicCreated(
        relic_id=relic_id,
        keeper=msg.sender,
        co_guardian=co_guardian,
        primary_uri=primary_uri,
        mirror_uri=mirror_uri,
        content_hash=content_hash,
        edition=1,
    )

    # Interaction last (checks-effects-interactions), guarded by @nonreentrant.
    if msg.value > 0:
        raw_call(self.treasury, b"", value=msg.value)

    return relic_id


@external
def publish_edition(
    relic_id: uint256,
    new_primary_uri: String[128],
    new_mirror_uri: String[128],
    new_content_hash: bytes32,
):
    """
    @notice Publish a new edition of an ACTIVE relic (keeper only).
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

    log EditionPublished(
        relic_id=relic_id,
        keeper=msg.sender,
        edition=new_edition,
        primary_uri=new_primary_uri,
        mirror_uri=new_mirror_uri,
        content_hash=new_content_hash,
    )


@external
def set_mirror_uri(relic_id: uint256, new_mirror_uri: String[128]):
    """
    @notice Update the independent mirror pointer without bumping the edition.
            Allowed for ACTIVE and SEALED relics so an asynchronous 0G mirror
            can complete after primary sealing.
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"

    self.relics[relic_id].mirror_uri = new_mirror_uri
    self.relics[relic_id].updated_at = block.timestamp

    log MirrorUriUpdated(relic_id=relic_id, keeper=msg.sender, mirror_uri=new_mirror_uri)


@external
def seal_relic(relic_id: uint256):
    """
    @notice Permanently freeze editions of an ACTIVE relic (keeper only).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status == STATUS_ACTIVE, "relic: not active"

    self.relics[relic_id].status = STATUS_SEALED
    self.relics[relic_id].updated_at = block.timestamp

    log RelicSealed(relic_id=relic_id, keeper=msg.sender)


@external
def revoke_relic(relic_id: uint256):
    """
    @notice Revoke a relic (keeper only). Clears any active inheritance claim.
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: already revoked"

    self.relics[relic_id].status = STATUS_REVOKED
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id)

    log RelicRevoked(relic_id=relic_id, keeper=msg.sender)


@external
def set_co_guardian(relic_id: uint256, new_guardian: address):
    """
    @notice Set or clear (zero address) the co-guardian (keeper only).
            Automatically cancels any active inheritance claim.
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert new_guardian != msg.sender, "relic: keeper cannot be co_guardian"

    previous_guardian: address = self.relics[relic_id].co_guardian
    self.relics[relic_id].co_guardian = new_guardian
    self.relics[relic_id].updated_at = block.timestamp
    self._clear_claim(relic_id)

    log CoGuardianUpdated(
        relic_id=relic_id,
        previous_guardian=previous_guardian,
        new_guardian=new_guardian,
    )


@external
def transfer_keepership(relic_id: uint256, new_keeper: address):
    """
    @notice Explicitly hand keepership to another address (keeper only).
            Resets the co-guardian and clears any active inheritance claim.
            Revoked relics cannot be transferred (prevents dead-record spam
            onto another Keeper's Family Shelf).
    """
    self._assert_keeper(relic_id)
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert new_keeper != empty(address), "relic: zero new_keeper"
    assert new_keeper != msg.sender, "relic: already keeper"
    assert len(self.keeper_relic_ids[new_keeper]) < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"

    self._move_keepership(relic_id, new_keeper, False)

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
        claimant=msg.sender,
        initiated_at=block.timestamp,
        unlock_at=unlock_at,
    )


@external
def cancel_inheritance(relic_id: uint256):
    """
    @notice Keeper cancels an active inheritance claim at any time.
    """
    self._assert_keeper(relic_id)
    assert self.claims[relic_id].active, "inheritance: no active claim"
    self._clear_claim(relic_id)


@external
def finalize_inheritance(relic_id: uint256):
    """
    @notice Co-guardian completes inheritance after the timelock elapses.
    """
    assert self.relics[relic_id].status != 0, "relic: does not exist"
    claim: InheritanceClaim = self.claims[relic_id]
    assert claim.active, "inheritance: no active claim"
    assert msg.sender == self.relics[relic_id].co_guardian, "inheritance: caller is not co_guardian"
    assert msg.sender == claim.claimant, "inheritance: caller is not claimant"
    assert block.timestamp >= claim.unlock_at, "inheritance: timelock not elapsed"
    assert self.relics[relic_id].status != STATUS_REVOKED, "relic: revoked"
    assert len(self.keeper_relic_ids[msg.sender]) < MAX_RELICS_PER_KEEPER, "shelf: keeper relic limit reached"

    self._move_keepership(relic_id, msg.sender, True)

# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------

@external
@view
def get_keeper_relics(keeper: address) -> DynArray[uint256, MAX_RELICS_PER_KEEPER]:
    """
    @notice Return every relic id currently on `keeper`'s Family Shelf.
    """
    return self.keeper_relic_ids[keeper]

# ---------------------------------------------------------------------------
# Admin (fee & treasury only — zero power over relics)
# ---------------------------------------------------------------------------

@external
def set_mint_fee(new_fee: uint256):
    assert msg.sender == self.admin, "admin: caller is not admin"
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
    assert msg.sender == self.admin, "admin: caller is not admin"
    assert new_admin != empty(address), "admin: zero address"
    previous_admin: address = self.admin
    self.admin = new_admin
    log AdminTransferred(previous_admin=previous_admin, new_admin=new_admin)
