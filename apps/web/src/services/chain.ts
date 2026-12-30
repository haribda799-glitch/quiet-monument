import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  isAddress,
  parseEventLogs,
  type Abi,
  type Chain,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { baseSepolia } from 'viem/chains';
import familyRelicRegistryAbiJson from '../../../../contracts/abi/FamilyRelicRegistry.json';
import {
  DEFAULT_BASE_SEPOLIA_RPC_URL,
  formatShortAddress,
  getActiveNetworkConfig,
  getActiveRegistryChain,
  type NetworkConfig,
} from '../config/network.js';
import { idbDelete, idbGet, idbGetAll, idbSet } from './idbStore.js';
import {
  KeeperRegistryError,
  extractKeeperTechnicalDetail,
  extractVyperRevertReason,
  formatKeeperProviderError,
  type Eip1193Provider,
} from './keeperAccount.js';

export const FAMILY_RELIC_REGISTRY_ABI = familyRelicRegistryAbiJson as Abi;

export const RELIC_STATUS_ACTIVE = 1 as const;
export const RELIC_STATUS_SEALED = 2 as const;
export const RELIC_STATUS_REVOKED = 3 as const;
export const DEFAULT_TIMELOCK_SECONDS = 2_592_000 as const;
export const MAX_RELICS_PER_KEEPER = 256 as const;
export const MAX_BATCH_QUERY = 64 as const;
export const MAX_RELIC_URI_BYTES = 256 as const;

export type RelicStatusCode =
  | typeof RELIC_STATUS_ACTIVE
  | typeof RELIC_STATUS_SEALED
  | typeof RELIC_STATUS_REVOKED;

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
export const ZERO_BYTES32 =
  '0x0000000000000000000000000000000000000000000000000000000000000000' as const;
export const LOCAL_SANDBOX_KEEPER_ADDRESS =
  '0x71c0000000000000000000000000000000000001' as const;

/**
 * Mirrors `Relic` struct in `contracts/src/FamilyRelicRegistry.vy` & `contracts/abi/FamilyRelicRegistry.json`.
 */
export interface RelicRecord {
  relicId: number;
  keeper: `0x${string}`;
  coGuardian: `0x${string}`;
  primaryUri: string;
  mirrorUri: string;
  contentHash: `0x${string}`;
  edition: number;
  status: RelicStatusCode;
  createdAt: number;
  updatedAt: number;
}

/**
 * Mirrors `InheritanceClaim` struct in `contracts/src/FamilyRelicRegistry.vy`.
 */
export interface InheritanceClaimRecord {
  relicId: number;
  claimant: `0x${string}`;
  initiatedAt: number;
  unlockAt: number;
  active: boolean;
}

export interface RegistryWriteResult {
  record: RelicRecord;
  txHash?: `0x${string}`;
}

export interface ClaimWriteResult {
  claim: InheritanceClaimRecord;
  txHash?: `0x${string}`;
}

export interface KeeperSigner {
  account: `0x${string}`;
  provider: Eip1193Provider;
}

export interface CreateRelicParams {
  primaryUri: string;
  mirrorUri: string;
  contentHash: `0x${string}`;
  coGuardian: `0x${string}`;
  signer?: KeeperSigner;
  onTxSubmitted?: (txHash: `0x${string}`) => void;
}

export interface PublishEditionParams {
  relicId: number;
  newPrimaryUri: string;
  newMirrorUri: string;
  newContentHash: `0x${string}`;
  signer?: KeeperSigner;
  onTxSubmitted?: (txHash: `0x${string}`) => void;
}

export interface RelicRegistryAdapter {
  readonly isSandbox: boolean;
  readonly networkLabel: string;
  readonly registryAddress: `0x${string}` | null;
  getKeeperAddress(): Promise<`0x${string}`>;
  getMintFee(): Promise<bigint>;
  createRelic(params: CreateRelicParams): Promise<RegistryWriteResult>;
  publishEdition(params: PublishEditionParams): Promise<RegistryWriteResult>;
  setMirrorUri(
    relicId: number,
    newMirrorUri: string,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult>;
  sealRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  revokeRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  setCoGuardian(
    relicId: number,
    newCoGuardian: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult>;
  renounceCoGuardian(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  offerKeepership(
    relicId: number,
    newKeeper: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult>;
  cancelKeepershipOffer(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  acceptKeepership(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  initiateInheritance(relicId: number, signer?: KeeperSigner): Promise<ClaimWriteResult>;
  cancelInheritance(relicId: number, signer?: KeeperSigner): Promise<ClaimWriteResult>;
  finalizeInheritance(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult>;
  getRelic(relicId: number): Promise<RelicRecord | null>;
  getRelics(relicIds: readonly number[]): Promise<Array<RelicRecord | null>>;
  getKeeperRelics(keeperAddress: `0x${string}`): Promise<number[]>;
  getGuardianRelics(guardianAddress: `0x${string}`): Promise<number[]>;
  getClaim(relicId: number): Promise<InheritanceClaimRecord | null>;
  getClaims(relicIds: readonly number[]): Promise<Array<InheritanceClaimRecord | null>>;
  getPendingKeeper(relicId: number): Promise<`0x${string}`>;
}

const textEncoder = new TextEncoder();

export function validateRelicUriByteLength(
  uri: string,
  fieldLabel = 'Archive pointer',
): string {
  const byteLength = textEncoder.encode(uri).byteLength;
  if (byteLength > MAX_RELIC_URI_BYTES) {
    throw new Error(
      `${fieldLabel} exceeds the ${MAX_RELIC_URI_BYTES}-byte registry limit (${byteLength} bytes).`,
    );
  }
  return uri;
}

/**
 * Strictly validates an optional Trusted Successor EVM address with EIP-55 checksum
 * verification (`viem` `isAddress` with `strict: true`). All-lowercase and all-uppercase
 * addresses are accepted and normalized via `getAddress`; invalid mixed-case checksums,
 * self-assignment, and the registry contract address are rejected.
 */
export function validateOptionalSuccessorAddress(
  rawInput: string,
  keeperAddress: `0x${string}` = LOCAL_SANDBOX_KEEPER_ADDRESS,
  registryAddress?: `0x${string}` | null,
): `0x${string}` {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return ZERO_ADDRESS;
  }
  if (!isAddress(trimmed)) {
    throw new Error(
      'Trusted Successor Account must be a valid 0x address with a correct checksum, or left blank.',
    );
  }
  const normalized = getAddress(trimmed);
  if (normalized.toLowerCase() === ZERO_ADDRESS.toLowerCase()) {
    return ZERO_ADDRESS;
  }
  if (normalized.toLowerCase() === keeperAddress.toLowerCase()) {
    throw new Error('Trusted Successor Account cannot be the same as your Keeper address.');
  }
  if (
    registryAddress !== undefined &&
    registryAddress !== null &&
    normalized.toLowerCase() === registryAddress.toLowerCase()
  ) {
    throw new Error('Trusted Successor Account cannot be the registry contract address.');
  }
  return normalized;
}

/**
 * Strictly validates a required proposed Keeper address for two-step keepership transfer.
 */
export function validateProposedKeeperAddress(
  rawInput: string,
  keeperAddress: `0x${string}`,
  registryAddress?: `0x${string}` | null,
): `0x${string}` {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    throw new Error('Please enter the recipient Keeper address.');
  }
  if (!isAddress(trimmed)) {
    throw new Error(
      'Recipient Keeper Account must be a valid 0x address with a correct checksum.',
    );
  }
  const normalized = getAddress(trimmed);
  if (normalized.toLowerCase() === ZERO_ADDRESS.toLowerCase()) {
    throw new Error('Recipient Keeper Account cannot be the zero address.');
  }
  if (normalized.toLowerCase() === keeperAddress.toLowerCase()) {
    throw new Error('That address is already the current Keeper of this monument.');
  }
  if (
    registryAddress !== undefined &&
    registryAddress !== null &&
    normalized.toLowerCase() === registryAddress.toLowerCase()
  ) {
    throw new Error('Keepership cannot be transferred to the registry contract address.');
  }
  return normalized;
}

export function mapRelicStatusToMeta(
  status: number,
): 'ACTIVE' | 'SEALED' | 'REVOKED' {
  if (status === RELIC_STATUS_SEALED) {
    return 'SEALED';
  }
  if (status === RELIC_STATUS_REVOKED) {
    return 'REVOKED';
  }
  return 'ACTIVE';
}

export function formatRelicStatusLabel(status: RelicStatusCode): string {
  switch (status) {
    case RELIC_STATUS_ACTIVE:
      return 'Active Archive';
    case RELIC_STATUS_SEALED:
      return 'Sealed Archive';
    case RELIC_STATUS_REVOKED:
      return 'Revoked Archive';
  }
}

/**
 * Decodes either a named-component object or a 9-element positional tuple returned
 * by `FamilyRelicRegistry.relics(uint256)` or `get_relics(uint256[])`.
 * Returns `null` when `status === 0` or unrecognized.
 */
export function decodeVyperRelicTuple(relicId: number, raw: unknown): RelicRecord | null {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return null;
  }

  let keeper: unknown;
  let coGuardian: unknown;
  let primaryUri: unknown;
  let mirrorUri: unknown;
  let contentHash: unknown;
  let edition: unknown;
  let status: unknown;
  let createdAt: unknown;
  let updatedAt: unknown;

  if (Array.isArray(raw)) {
    if (raw.length < 9) {
      return null;
    }
    [keeper, coGuardian, primaryUri, mirrorUri, contentHash, edition, status, createdAt, updatedAt] =
      raw;
  } else {
    const obj = raw as Record<string, unknown>;
    keeper = obj.keeper;
    coGuardian = obj.co_guardian;
    primaryUri = obj.primary_uri;
    mirrorUri = obj.mirror_uri;
    contentHash = obj.content_hash;
    edition = obj.edition;
    status = obj.status;
    createdAt = obj.created_at;
    updatedAt = obj.updated_at;
  }

  const statusNum = Number(status);
  if (statusNum === 0) {
    return null;
  }
  if (
    statusNum !== RELIC_STATUS_ACTIVE &&
    statusNum !== RELIC_STATUS_SEALED &&
    statusNum !== RELIC_STATUS_REVOKED
  ) {
    return null;
  }

  if (
    typeof keeper !== 'string' ||
    typeof coGuardian !== 'string' ||
    typeof primaryUri !== 'string' ||
    typeof mirrorUri !== 'string' ||
    typeof contentHash !== 'string'
  ) {
    throw new Error(`Archive No. ${relicId} returned an unexpected on-chain record format.`);
  }

  return {
    relicId,
    keeper: getAddress(keeper),
    coGuardian: getAddress(coGuardian),
    primaryUri,
    mirrorUri,
    contentHash: contentHash as `0x${string}`,
    edition: Number(edition),
    status: statusNum,
    createdAt: Number(createdAt),
    updatedAt: Number(updatedAt),
  };
}

/**
 * Decodes either a named-component object or a 4-element positional tuple returned
 * by `FamilyRelicRegistry.claims(uint256)` or `get_claims(uint256[])`.
 */
export function decodeVyperClaimTuple(
  relicId: number,
  raw: unknown,
): InheritanceClaimRecord | null {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return null;
  }

  let claimant: unknown;
  let initiatedAt: unknown;
  let unlockAt: unknown;
  let active: unknown;

  if (Array.isArray(raw)) {
    if (raw.length < 4) {
      return null;
    }
    [claimant, initiatedAt, unlockAt, active] = raw;
  } else {
    const obj = raw as Record<string, unknown>;
    claimant = obj.claimant;
    initiatedAt = obj.initiated_at;
    unlockAt = obj.unlock_at;
    active = obj.active;
  }

  if (typeof claimant !== 'string' || !isAddress(claimant, { strict: false })) {
    return null;
  }

  return {
    relicId,
    claimant: getAddress(claimant),
    initiatedAt: Number(initiatedAt ?? 0),
    unlockAt: Number(unlockAt ?? 0),
    active: Boolean(active),
  };
}

function claimMetaKey(relicId: number): string {
  return `claim:${relicId}`;
}

function pendingKeeperMetaKey(relicId: number): string {
  return `pending_keeper:${relicId}`;
}

function throwSandboxError(revertReason: string): never {
  throw new KeeperRegistryError({
    message: formatKeeperProviderError(new Error(revertReason), 'Local Sandbox'),
    revertReason,
    technicalDetail: revertReason,
  });
}

export class LocalSandboxRegistryAdapter implements RelicRegistryAdapter {
  readonly isSandbox = true;
  readonly networkLabel = 'Local Sandbox Registry';
  readonly registryAddress = null;

  async getKeeperAddress(): Promise<`0x${string}`> {
    return LOCAL_SANDBOX_KEEPER_ADDRESS;
  }

  async getMintFee(): Promise<bigint> {
    return 0n;
  }

  private resolveCaller(signer?: KeeperSigner): `0x${string}` {
    if (signer?.account) {
      return getAddress(signer.account);
    }
    return LOCAL_SANDBOX_KEEPER_ADDRESS;
  }

  private async allocateRelicId(): Promise<number> {
    const current = (await idbGet<number>('chain_meta', 'next_relic_id')) ?? 1;
    await idbSet('chain_meta', 'next_relic_id', current + 1);
    return current;
  }

  private async clearClaim(relicId: number): Promise<void> {
    const existing = await idbGet<InheritanceClaimRecord>('chain_meta', claimMetaKey(relicId));
    if (existing?.active) {
      await idbDelete('chain_meta', claimMetaKey(relicId));
    }
  }

  private async clearPendingOffer(relicId: number): Promise<void> {
    await idbDelete('chain_meta', pendingKeeperMetaKey(relicId));
  }

  private async assertKeeper(relicId: number, caller: `0x${string}`): Promise<RelicRecord> {
    const record = await this.getRelic(relicId);
    if (record === null) {
      throwSandboxError('relic: does not exist');
    }
    if (record.keeper.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('relic: caller is not keeper');
    }
    return record;
  }

  async createRelic(params: CreateRelicParams): Promise<RegistryWriteResult> {
    if (params.primaryUri.trim().length === 0) {
      throwSandboxError('relic: empty primary_uri');
    }
    validateRelicUriByteLength(params.primaryUri, 'Primary archive pointer');
    validateRelicUriByteLength(params.mirrorUri, 'Mirror archive pointer');
    if (params.contentHash.toLowerCase() === ZERO_BYTES32) {
      throwSandboxError('relic: empty content_hash');
    }

    const keeper = this.resolveCaller(params.signer);
    const coGuardian = getAddress(params.coGuardian);
    if (coGuardian.toLowerCase() === keeper.toLowerCase()) {
      throwSandboxError('relic: keeper cannot be co_guardian');
    }

    const existing = await this.getKeeperRelics(keeper);
    if (existing.length >= MAX_RELICS_PER_KEEPER) {
      throwSandboxError('shelf: keeper relic limit reached');
    }
    if (coGuardian !== ZERO_ADDRESS) {
      const guardianExisting = await this.getGuardianRelics(coGuardian);
      if (guardianExisting.length >= MAX_RELICS_PER_KEEPER) {
        throwSandboxError('shelf: guardian relic limit reached');
      }
    }

    const relicId = await this.allocateRelicId();
    const nowSec = Math.floor(Date.now() / 1000);
    const record: RelicRecord = {
      relicId,
      keeper,
      coGuardian,
      primaryUri: params.primaryUri,
      mirrorUri: params.mirrorUri,
      contentHash: params.contentHash,
      edition: 1,
      status: RELIC_STATUS_ACTIVE,
      createdAt: nowSec,
      updatedAt: nowSec,
    };
    await idbSet('chain_records', String(relicId), record);
    return { record };
  }

  async publishEdition(params: PublishEditionParams): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(params.signer);
    const record = await this.assertKeeper(params.relicId, caller);
    if (record.status !== RELIC_STATUS_ACTIVE) {
      throwSandboxError('relic: not active');
    }
    if (params.newPrimaryUri.trim().length === 0) {
      throwSandboxError('relic: empty primary_uri');
    }
    validateRelicUriByteLength(params.newPrimaryUri, 'Primary archive pointer');
    validateRelicUriByteLength(params.newMirrorUri, 'Mirror archive pointer');
    if (params.newContentHash.toLowerCase() === ZERO_BYTES32) {
      throwSandboxError('relic: empty content_hash');
    }

    await this.clearClaim(params.relicId);
    const updated: RelicRecord = {
      ...record,
      primaryUri: params.newPrimaryUri,
      mirrorUri: params.newMirrorUri,
      contentHash: params.newContentHash,
      edition: record.edition + 1,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(params.relicId), updated);
    return { record: updated };
  }

  async setMirrorUri(
    relicId: number,
    newMirrorUri: string,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    validateRelicUriByteLength(newMirrorUri, 'Mirror archive pointer');
    if (
      record.status === RELIC_STATUS_SEALED &&
      record.mirrorUri.length > 0 &&
      newMirrorUri.length === 0
    ) {
      throwSandboxError('mirror: cannot clear on sealed relic');
    }

    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      mirrorUri: newMirrorUri,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async sealRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    if (record.status !== RELIC_STATUS_ACTIVE) {
      throwSandboxError('relic: not active');
    }

    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      status: RELIC_STATUS_SEALED,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async revokeRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: already revoked');
    }

    await this.clearClaim(relicId);
    await this.clearPendingOffer(relicId);
    const updated: RelicRecord = {
      ...record,
      coGuardian: ZERO_ADDRESS,
      status: RELIC_STATUS_REVOKED,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async setCoGuardian(
    relicId: number,
    newCoGuardian: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    const normalizedGuardian = getAddress(newCoGuardian);
    if (normalizedGuardian.toLowerCase() === caller.toLowerCase()) {
      throwSandboxError('relic: keeper cannot be co_guardian');
    }

    if (
      normalizedGuardian !== ZERO_ADDRESS &&
      normalizedGuardian.toLowerCase() !== record.coGuardian.toLowerCase()
    ) {
      const guardianExisting = await this.getGuardianRelics(normalizedGuardian);
      if (guardianExisting.length >= MAX_RELICS_PER_KEEPER) {
        throwSandboxError('shelf: guardian relic limit reached');
      }
    }

    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      coGuardian: normalizedGuardian,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async renounceCoGuardian(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.getRelic(relicId);
    if (record === null) {
      throwSandboxError('relic: does not exist');
    }
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    if (record.coGuardian === ZERO_ADDRESS) {
      throwSandboxError('guardian: no co_guardian');
    }
    if (record.coGuardian.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('guardian: caller is not co_guardian');
    }

    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      coGuardian: ZERO_ADDRESS,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async offerKeepership(
    relicId: number,
    newKeeper: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    const normalizedProposed = getAddress(newKeeper);
    if (normalizedProposed === ZERO_ADDRESS) {
      throwSandboxError('relic: zero new_keeper');
    }
    if (normalizedProposed.toLowerCase() === record.keeper.toLowerCase()) {
      throwSandboxError('relic: already keeper');
    }

    await this.clearClaim(relicId);
    await idbSet('chain_meta', pendingKeeperMetaKey(relicId), normalizedProposed);
    const updated: RelicRecord = {
      ...record,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async cancelKeepershipOffer(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    const pending = await this.getPendingKeeper(relicId);
    if (pending === ZERO_ADDRESS) {
      throwSandboxError('keepership: no active offer');
    }

    await this.clearClaim(relicId);
    await this.clearPendingOffer(relicId);
    const updated: RelicRecord = {
      ...record,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async acceptKeepership(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.getRelic(relicId);
    if (record === null) {
      throwSandboxError('relic: does not exist');
    }
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    const pending = await this.getPendingKeeper(relicId);
    if (pending === ZERO_ADDRESS) {
      throwSandboxError('keepership: no active offer');
    }
    if (pending.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('keepership: caller is not pending keeper');
    }
    const recipientRelics = await this.getKeeperRelics(caller);
    if (recipientRelics.length >= MAX_RELICS_PER_KEEPER) {
      throwSandboxError('shelf: keeper relic limit reached');
    }

    await this.clearPendingOffer(relicId);
    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      keeper: caller,
      coGuardian: ZERO_ADDRESS,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async initiateInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<ClaimWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.getRelic(relicId);
    if (record === null) {
      throwSandboxError('relic: does not exist');
    }
    if (record.coGuardian === ZERO_ADDRESS) {
      throwSandboxError('inheritance: no co_guardian');
    }
    if (record.coGuardian.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('inheritance: caller is not co_guardian');
    }
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    const existingClaim = await this.getClaim(relicId);
    if (existingClaim?.active) {
      throwSandboxError('inheritance: claim already active');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const claim: InheritanceClaimRecord = {
      relicId,
      claimant: caller,
      initiatedAt: nowSec,
      unlockAt: nowSec + DEFAULT_TIMELOCK_SECONDS,
      active: true,
    };
    await idbSet('chain_meta', claimMetaKey(relicId), claim);
    return { claim };
  }

  async cancelInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<ClaimWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.assertKeeper(relicId, caller);
    const existingClaim = await this.getClaim(relicId);
    if (!existingClaim?.active) {
      throwSandboxError('inheritance: no active claim');
    }

    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return {
      claim: {
        ...existingClaim,
        active: false,
      },
    };
  }

  async finalizeInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const caller = this.resolveCaller(signer);
    const record = await this.getRelic(relicId);
    if (record === null) {
      throwSandboxError('relic: does not exist');
    }
    const claim = await this.getClaim(relicId);
    if (!claim?.active) {
      throwSandboxError('inheritance: no active claim');
    }
    if (record.coGuardian.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('inheritance: caller is not co_guardian');
    }
    if (claim.claimant.toLowerCase() !== caller.toLowerCase()) {
      throwSandboxError('inheritance: caller is not claimant');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec < claim.unlockAt) {
      throwSandboxError('inheritance: timelock not elapsed');
    }
    if (record.status === RELIC_STATUS_REVOKED) {
      throwSandboxError('relic: revoked');
    }
    const recipientRelics = await this.getKeeperRelics(caller);
    if (recipientRelics.length >= MAX_RELICS_PER_KEEPER) {
      throwSandboxError('shelf: keeper relic limit reached');
    }

    await this.clearPendingOffer(relicId);
    await this.clearClaim(relicId);
    const updated: RelicRecord = {
      ...record,
      keeper: caller,
      coGuardian: ZERO_ADDRESS,
      updatedAt: nowSec,
    };
    await idbSet('chain_records', String(relicId), updated);
    return { record: updated };
  }

  async getRelic(relicId: number): Promise<RelicRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    return idbGet<RelicRecord>('chain_records', String(relicId));
  }

  async getRelics(relicIds: readonly number[]): Promise<Array<RelicRecord | null>> {
    return Promise.all(relicIds.map((id) => this.getRelic(id)));
  }

  async getKeeperRelics(keeperAddress?: `0x${string}`): Promise<number[]> {
    const target = (keeperAddress ?? (await this.getKeeperAddress())).toLowerCase();
    const all = await idbGetAll<RelicRecord>('chain_records');
    return all
      .filter(
        (r) =>
          r.status !== RELIC_STATUS_REVOKED && r.keeper.toLowerCase() === target,
      )
      .map((r) => r.relicId)
      .sort((a, b) => a - b);
  }

  async getGuardianRelics(guardianAddress: `0x${string}`): Promise<number[]> {
    const target = guardianAddress.toLowerCase();
    const all = await idbGetAll<RelicRecord>('chain_records');
    return all
      .filter(
        (r) =>
          r.status !== RELIC_STATUS_REVOKED &&
          r.coGuardian !== ZERO_ADDRESS &&
          r.coGuardian.toLowerCase() === target,
      )
      .map((r) => r.relicId)
      .sort((a, b) => a - b);
  }

  async getClaim(relicId: number): Promise<InheritanceClaimRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    return idbGet<InheritanceClaimRecord>('chain_meta', claimMetaKey(relicId));
  }

  async getClaims(
    relicIds: readonly number[],
  ): Promise<Array<InheritanceClaimRecord | null>> {
    return Promise.all(relicIds.map((id) => this.getClaim(id)));
  }

  async getPendingKeeper(relicId: number): Promise<`0x${string}`> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return ZERO_ADDRESS;
    }
    const stored = await idbGet<string>('chain_meta', pendingKeeperMetaKey(relicId));
    if (stored === null || !isAddress(stored, { strict: false })) {
      return ZERO_ADDRESS;
    }
    return getAddress(stored);
  }
}

export type BaseRegistryPublicClient = PublicClient<Transport, Chain>;
export type BaseSepoliaPublicClient = PublicClient<Transport, typeof baseSepolia>;

export interface BaseRegistryAdapterOptions {
  registryAddress: `0x${string}`;
  chain?: Chain;
  rpcUrl?: string;
  publicClient?: BaseRegistryPublicClient | BaseSepoliaPublicClient;
  walletClientFactory?: (provider: Eip1193Provider) => WalletClient;
}

export type BaseSepoliaRegistryAdapterOptions = BaseRegistryAdapterOptions;

function chunkIds(ids: readonly number[], chunkSize: number): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    chunks.push(ids.slice(i, i + chunkSize));
  }
  return chunks;
}

export class BaseRegistryAdapter implements RelicRegistryAdapter {
  readonly isSandbox = false;
  readonly registryAddress: `0x${string}`;
  readonly networkLabel: string;
  readonly chain: Chain;

  private readonly rpcUrl: string;
  private readonly publicClient: BaseRegistryPublicClient;
  private readonly walletClientFactory: (provider: Eip1193Provider) => WalletClient;

  constructor(options: BaseRegistryAdapterOptions) {
    this.registryAddress = getAddress(options.registryAddress);
    this.chain = options.chain ?? baseSepolia;
    this.rpcUrl =
      options.rpcUrl ??
      this.chain.rpcUrls.default.http[0] ??
      DEFAULT_BASE_SEPOLIA_RPC_URL;
    this.networkLabel = `${this.chain.name} Registry (${formatShortAddress(this.registryAddress, '...')})`;
    this.publicClient =
      (options.publicClient as BaseRegistryPublicClient | undefined) ??
      createPublicClient({
        chain: this.chain,
        transport: http(this.rpcUrl),
      });
    this.walletClientFactory =
      options.walletClientFactory ??
      ((provider) =>
        createWalletClient({
          chain: this.chain,
          transport: custom(provider),
        }));
  }

  private resolveSigner(signer?: KeeperSigner): {
    account: `0x${string}`;
    walletClient: WalletClient;
  } {
    if (signer === undefined || typeof signer.provider?.request !== 'function') {
      throw new Error('Please sign in as Keeper before issuing an Ownership Deed.');
    }
    return {
      account: getAddress(signer.account),
      walletClient: this.walletClientFactory(signer.provider),
    };
  }

  private wrapWriteError(err: unknown): KeeperRegistryError {
    if (err instanceof KeeperRegistryError) {
      return err;
    }
    return new KeeperRegistryError({
      message: formatKeeperProviderError(err, this.chain.name),
      revertReason: extractVyperRevertReason(err),
      technicalDetail: extractKeeperTechnicalDetail(err),
      cause: err,
    });
  }

  async getKeeperAddress(): Promise<`0x${string}`> {
    throw new Error('Please sign in as Keeper before issuing an Ownership Deed.');
  }

  async getMintFee(): Promise<bigint> {
    const fee = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'mint_fee',
    });
    return BigInt(fee as bigint | number | string);
  }

  async getRelic(relicId: number): Promise<RelicRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    const raw = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'relics',
      args: [BigInt(relicId)],
    });
    return decodeVyperRelicTuple(relicId, raw);
  }

  async getRelics(relicIds: readonly number[]): Promise<Array<RelicRecord | null>> {
    if (relicIds.length === 0) {
      return [];
    }
    const out: Array<RelicRecord | null> = [];
    for (const slice of chunkIds(relicIds, MAX_BATCH_QUERY)) {
      const rawList = await this.publicClient.readContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'get_relics',
        args: [slice.map((id) => BigInt(id))],
      });
      if (!Array.isArray(rawList)) {
        throw new Error('Registry returned an unexpected batch relic response.');
      }
      for (let i = 0; i < slice.length; i += 1) {
        const relicId = slice[i];
        if (relicId === undefined) continue;
        out.push(decodeVyperRelicTuple(relicId, rawList[i]));
      }
    }
    return out;
  }

  async getKeeperRelics(keeperAddress: `0x${string}`): Promise<number[]> {
    const rawIds = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'get_keeper_relics',
      args: [getAddress(keeperAddress)],
    });
    if (!Array.isArray(rawIds)) {
      return [];
    }
    return rawIds.map((id) => Number(id)).sort((a, b) => a - b);
  }

  async getGuardianRelics(guardianAddress: `0x${string}`): Promise<number[]> {
    const rawIds = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'get_guardian_relics',
      args: [getAddress(guardianAddress)],
    });
    if (!Array.isArray(rawIds)) {
      return [];
    }
    return rawIds.map((id) => Number(id)).sort((a, b) => a - b);
  }

  async getClaim(relicId: number): Promise<InheritanceClaimRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    const raw = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'claims',
      args: [BigInt(relicId)],
    });
    return decodeVyperClaimTuple(relicId, raw);
  }

  async getClaims(
    relicIds: readonly number[],
  ): Promise<Array<InheritanceClaimRecord | null>> {
    if (relicIds.length === 0) {
      return [];
    }
    const out: Array<InheritanceClaimRecord | null> = [];
    for (const slice of chunkIds(relicIds, MAX_BATCH_QUERY)) {
      const rawList = await this.publicClient.readContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'get_claims',
        args: [slice.map((id) => BigInt(id))],
      });
      if (!Array.isArray(rawList)) {
        throw new Error('Registry returned an unexpected batch claim response.');
      }
      for (let i = 0; i < slice.length; i += 1) {
        const relicId = slice[i];
        if (relicId === undefined) continue;
        out.push(decodeVyperClaimTuple(relicId, rawList[i]));
      }
    }
    return out;
  }

  async getPendingKeeper(relicId: number): Promise<`0x${string}`> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return ZERO_ADDRESS;
    }
    const raw = await this.publicClient.readContract({
      address: this.registryAddress,
      abi: FAMILY_RELIC_REGISTRY_ABI,
      functionName: 'pending_keepers',
      args: [BigInt(relicId)],
    });
    if (typeof raw !== 'string' || !isAddress(raw, { strict: false })) {
      return ZERO_ADDRESS;
    }
    return getAddress(raw);
  }

  async createRelic(params: CreateRelicParams): Promise<RegistryWriteResult> {
    if (params.primaryUri.trim().length === 0) {
      throw new Error('primary_uri must not be empty.');
    }
    validateRelicUriByteLength(params.primaryUri, 'Primary archive pointer');
    validateRelicUriByteLength(params.mirrorUri, 'Mirror archive pointer');
    if (params.contentHash.toLowerCase() === ZERO_BYTES32) {
      throw new Error('Archive integrity checksum must not be empty.');
    }

    try {
      const { account, walletClient } = this.resolveSigner(params.signer);
      const mintFee = await this.getMintFee();

      const { request, result: simulatedResult } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'create_relic',
        args: [params.primaryUri, params.mirrorUri, params.contentHash, params.coGuardian],
        account,
        value: mintFee,
        chain: this.chain,
      });

      const txHash = await walletClient.writeContract(request);
      params.onTxSubmitted?.(txHash);

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error(
          `The ${this.chain.name} registry transaction did not succeed. Please try again.`,
        );
      }

      // L-11: filter logs strictly by registryAddress so foreign contracts cannot spoof RelicCreated.
      const registryLogs = receipt.logs.filter(
        (log) =>
          typeof log.address === 'string' &&
          log.address.toLowerCase() === this.registryAddress.toLowerCase(),
      );

      const parsedLogs = parseEventLogs({
        abi: FAMILY_RELIC_REGISTRY_ABI,
        eventName: 'RelicCreated',
        logs: registryLogs,
      });

      let relicId: number | null = null;
      const firstLog = parsedLogs[0] as { args?: { relic_id?: bigint | number } } | undefined;
      if (firstLog?.args?.relic_id !== undefined) {
        relicId = Number(firstLog.args.relic_id);
      } else if (simulatedResult !== undefined && simulatedResult !== null) {
        relicId = Number(simulatedResult);
      }

      if (relicId === null || !Number.isSafeInteger(relicId) || relicId < 1) {
        throw new Error(
          'Ownership Deed transaction confirmed, but the assigned Archive number could not be read.',
        );
      }

      const fetched = await this.getRelic(relicId);
      if (fetched !== null) {
        return { record: fetched, txHash };
      }

      const nowSec = Math.floor(Date.now() / 1000);
      return {
        txHash,
        record: {
          relicId,
          keeper: account,
          coGuardian: getAddress(params.coGuardian),
          primaryUri: params.primaryUri,
          mirrorUri: params.mirrorUri,
          contentHash: params.contentHash,
          edition: 1,
          status: RELIC_STATUS_ACTIVE,
          createdAt: nowSec,
          updatedAt: nowSec,
        },
      };
    } catch (err) {
      throw this.wrapWriteError(err);
    }
  }

  async publishEdition(params: PublishEditionParams): Promise<RegistryWriteResult> {
    if (params.newPrimaryUri.trim().length === 0) {
      throw new Error('primary_uri must not be empty.');
    }
    validateRelicUriByteLength(params.newPrimaryUri, 'Primary archive pointer');
    validateRelicUriByteLength(params.newMirrorUri, 'Mirror archive pointer');
    if (params.newContentHash.toLowerCase() === ZERO_BYTES32) {
      throw new Error('Archive integrity checksum must not be empty.');
    }

    try {
      const { account, walletClient } = this.resolveSigner(params.signer);
      const previous = await this.getRelic(params.relicId);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'publish_edition',
        args: [
          BigInt(params.relicId),
          params.newPrimaryUri,
          params.newMirrorUri,
          params.newContentHash,
        ],
        account,
        chain: this.chain,
      });

      const txHash = await walletClient.writeContract(request);
      params.onTxSubmitted?.(txHash);

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error(
          `The ${this.chain.name} edition update did not succeed. Please try again.`,
        );
      }

      const fetched = await this.getRelic(params.relicId);
      if (fetched !== null) {
        return { record: fetched, txHash };
      }

      const nowSec = Math.floor(Date.now() / 1000);
      return {
        txHash,
        record: {
          relicId: params.relicId,
          keeper: account,
          coGuardian: previous?.coGuardian ?? ZERO_ADDRESS,
          primaryUri: params.newPrimaryUri,
          mirrorUri: params.newMirrorUri,
          contentHash: params.newContentHash,
          edition: (previous?.edition ?? 1) + 1,
          status: previous?.status ?? RELIC_STATUS_ACTIVE,
          createdAt: previous?.createdAt ?? nowSec,
          updatedAt: nowSec,
        },
      };
    } catch (err) {
      throw this.wrapWriteError(err);
    }
  }

  private async runRelicMutator(params: {
    relicId: number;
    functionName:
      | 'set_mirror_uri'
      | 'seal_relic'
      | 'revoke_relic'
      | 'set_co_guardian'
      | 'renounce_co_guardian'
      | 'offer_keepership'
      | 'cancel_keepership_offer'
      | 'accept_keepership'
      | 'finalize_inheritance';
    args: readonly unknown[];
    signer?: KeeperSigner;
    failureLabel: string;
    fallbackTransform: (previous: RelicRecord, account: `0x${string}`) => RelicRecord;
  }): Promise<RegistryWriteResult> {
    try {
      const { account, walletClient } = this.resolveSigner(params.signer);
      const previous = await this.getRelic(params.relicId);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: params.functionName,
        args: params.args,
        account,
        chain: this.chain,
      });

      const txHash = await walletClient.writeContract(request);
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error(`${params.failureLabel} did not succeed. Please try again.`);
      }

      const fetched = await this.getRelic(params.relicId);
      if (fetched !== null) {
        return { record: fetched, txHash };
      }
      if (previous === null) {
        throw new Error(`Archive No. ${params.relicId} could not be read after update.`);
      }

      return {
        txHash,
        record: params.fallbackTransform(previous, account),
      };
    } catch (err) {
      throw this.wrapWriteError(err);
    }
  }

  async setMirrorUri(
    relicId: number,
    newMirrorUri: string,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    validateRelicUriByteLength(newMirrorUri, 'Mirror archive pointer');
    return this.runRelicMutator({
      relicId,
      functionName: 'set_mirror_uri',
      args: [BigInt(relicId), newMirrorUri],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Updating the mirror archive record',
      fallbackTransform: (prev) => ({
        ...prev,
        mirrorUri: newMirrorUri,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async sealRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'seal_relic',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Finalizing this archive',
      fallbackTransform: (prev) => ({
        ...prev,
        status: RELIC_STATUS_SEALED,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async revokeRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'revoke_relic',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Revoking this registry record',
      fallbackTransform: (prev) => ({
        ...prev,
        coGuardian: ZERO_ADDRESS,
        status: RELIC_STATUS_REVOKED,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async setCoGuardian(
    relicId: number,
    newCoGuardian: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const normalized = getAddress(newCoGuardian);
    return this.runRelicMutator({
      relicId,
      functionName: 'set_co_guardian',
      args: [BigInt(relicId), normalized],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Updating the trusted successor',
      fallbackTransform: (prev) => ({
        ...prev,
        coGuardian: normalized,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async renounceCoGuardian(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'renounce_co_guardian',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Stepping down as successor',
      fallbackTransform: (prev) => ({
        ...prev,
        coGuardian: ZERO_ADDRESS,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async offerKeepership(
    relicId: number,
    newKeeper: `0x${string}`,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    const normalized = getAddress(newKeeper);
    return this.runRelicMutator({
      relicId,
      functionName: 'offer_keepership',
      args: [BigInt(relicId), normalized],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Offering keepership',
      fallbackTransform: (prev) => ({
        ...prev,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async cancelKeepershipOffer(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'cancel_keepership_offer',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Cancelling the keepership offer',
      fallbackTransform: (prev) => ({
        ...prev,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async acceptKeepership(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'accept_keepership',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Accepting keepership',
      fallbackTransform: (prev, account) => ({
        ...prev,
        keeper: account,
        coGuardian: ZERO_ADDRESS,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }

  async initiateInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<ClaimWriteResult> {
    try {
      const { account, walletClient } = this.resolveSigner(signer);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'initiate_inheritance',
        args: [BigInt(relicId)],
        account,
        chain: this.chain,
      });

      const txHash = await walletClient.writeContract(request);
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('Starting the inheritance handover did not succeed. Please try again.');
      }

      const fetched = await this.getClaim(relicId);
      if (fetched !== null) {
        return { claim: fetched, txHash };
      }

      const nowSec = Math.floor(Date.now() / 1000);
      return {
        txHash,
        claim: {
          relicId,
          claimant: account,
          initiatedAt: nowSec,
          unlockAt: nowSec + DEFAULT_TIMELOCK_SECONDS,
          active: true,
        },
      };
    } catch (err) {
      throw this.wrapWriteError(err);
    }
  }

  async cancelInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<ClaimWriteResult> {
    try {
      const { account, walletClient } = this.resolveSigner(signer);
      const previous = await this.getClaim(relicId);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'cancel_inheritance',
        args: [BigInt(relicId)],
        account,
        chain: this.chain,
      });

      const txHash = await walletClient.writeContract(request);
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('Cancelling the inheritance claim did not succeed. Please try again.');
      }

      const fetched = await this.getClaim(relicId);
      if (fetched !== null) {
        return { claim: fetched, txHash };
      }

      return {
        txHash,
        claim: {
          relicId,
          claimant: previous?.claimant ?? ZERO_ADDRESS,
          initiatedAt: previous?.initiatedAt ?? 0,
          unlockAt: previous?.unlockAt ?? 0,
          active: false,
        },
      };
    } catch (err) {
      throw this.wrapWriteError(err);
    }
  }

  async finalizeInheritance(
    relicId: number,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    return this.runRelicMutator({
      relicId,
      functionName: 'finalize_inheritance',
      args: [BigInt(relicId)],
      ...(signer !== undefined ? { signer } : {}),
      failureLabel: 'Finalizing the inheritance handover',
      fallbackTransform: (prev, account) => ({
        ...prev,
        keeper: account,
        coGuardian: ZERO_ADDRESS,
        updatedAt: Math.floor(Date.now() / 1000),
      }),
    });
  }
}

export const BaseSepoliaRegistryAdapter = BaseRegistryAdapter;

let cachedAdapterKey: string | null = null;
let cachedAdapter: RelicRegistryAdapter | null = null;

function buildAdapterForConfig(config: NetworkConfig): RelicRegistryAdapter {
  if (
    (config.mode === 'base-sepolia' || config.mode === 'base') &&
    config.registryAddress !== null
  ) {
    return new BaseRegistryAdapter({
      registryAddress: config.registryAddress,
      chain: getActiveRegistryChain(config),
      rpcUrl: config.rpcUrl,
    });
  }
  return new LocalSandboxRegistryAdapter();
}

export function getActiveRegistryAdapter(): RelicRegistryAdapter {
  const config = getActiveNetworkConfig();
  const key = `${config.mode}:${config.chainId}:${config.registryAddress ?? ''}:${config.rpcUrl}`;
  if (cachedAdapter !== null && cachedAdapterKey === key) {
    return cachedAdapter;
  }
  cachedAdapterKey = key;
  cachedAdapter = buildAdapterForConfig(config);
  return cachedAdapter;
}

export const defaultRegistryAdapter: RelicRegistryAdapter = getActiveRegistryAdapter();
