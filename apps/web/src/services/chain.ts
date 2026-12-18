import { idbGet, idbGetAll, idbSet } from './idbStore.js';

export const RELIC_STATUS_ACTIVE = 1 as const;
export const RELIC_STATUS_SEALED = 2 as const;
export const RELIC_STATUS_REVOKED = 3 as const;
export const DEFAULT_TIMELOCK_SECONDS = 2_592_000 as const;
export const MAX_RELICS_PER_KEEPER = 256 as const;

export type RelicStatusCode =
  | typeof RELIC_STATUS_ACTIVE
  | typeof RELIC_STATUS_SEALED
  | typeof RELIC_STATUS_REVOKED;

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
export const LOCAL_SANDBOX_KEEPER_ADDRESS =
  '0x71C0000000000000000000000000000000000001' as const;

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

export interface CreateRelicParams {
  primaryUri: string;
  mirrorUri: string;
  contentHash: `0x${string}`;
  coGuardian: `0x${string}`;
}

export interface PublishEditionParams {
  relicId: number;
  newPrimaryUri: string;
  newMirrorUri: string;
  newContentHash: `0x${string}`;
}

export interface RelicRegistryAdapter {
  readonly isSandbox: boolean;
  readonly networkLabel: string;
  getKeeperAddress(): Promise<`0x${string}`>;
  createRelic(params: CreateRelicParams): Promise<RelicRecord>;
  publishEdition(params: PublishEditionParams): Promise<RelicRecord>;
  setMirrorUri(relicId: number, newMirrorUri: string): Promise<RelicRecord>;
  sealRelic(relicId: number): Promise<RelicRecord>;
  getRelic(relicId: number): Promise<RelicRecord | null>;
  getKeeperRelics(keeperAddress?: `0x${string}`): Promise<RelicRecord[]>;
}

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

/**
 * Strictly validates an optional Trusted Successor EVM address (`^0x[a-fA-F0-9]{40}$`).
 * Rejects names, emails, or self-assignment per Zero PII On-Chain and FamilyRelicRegistry rules.
 */
export function validateOptionalSuccessorAddress(
  rawInput: string,
  keeperAddress: `0x${string}` = LOCAL_SANDBOX_KEEPER_ADDRESS,
): `0x${string}` {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return ZERO_ADDRESS;
  }
  if (!EVM_ADDRESS_REGEX.test(trimmed)) {
    throw new Error(
      'Trusted Successor Account must be a valid 0x EVM address (40 hexadecimal characters), or left blank.',
    );
  }
  if (trimmed.toLowerCase() === keeperAddress.toLowerCase()) {
    throw new Error('Trusted Successor Account cannot be the same as your Keeper address.');
  }
  return trimmed as `0x${string}`;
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

export class LocalSandboxRegistryAdapter implements RelicRegistryAdapter {
  readonly isSandbox = true;
  readonly networkLabel = 'Local Sandbox Registry';

  async getKeeperAddress(): Promise<`0x${string}`> {
    return LOCAL_SANDBOX_KEEPER_ADDRESS;
  }

  private async allocateRelicId(): Promise<number> {
    const current = (await idbGet<number>('chain_meta', 'next_relic_id')) ?? 1;
    await idbSet('chain_meta', 'next_relic_id', current + 1);
    return current;
  }

  async createRelic(params: CreateRelicParams): Promise<RelicRecord> {
    if (params.primaryUri.trim().length === 0) {
      throw new Error('primary_uri must not be empty.');
    }
    const keeper = await this.getKeeperAddress();
    const existing = await this.getKeeperRelics(keeper);
    if (existing.length >= MAX_RELICS_PER_KEEPER) {
      throw new Error('Family Shelf limit of 256 relics reached.');
    }

    const relicId = await this.allocateRelicId();
    const nowSec = Math.floor(Date.now() / 1000);
    const record: RelicRecord = {
      relicId,
      keeper,
      coGuardian: params.coGuardian,
      primaryUri: params.primaryUri,
      mirrorUri: params.mirrorUri,
      contentHash: params.contentHash,
      edition: 1,
      status: RELIC_STATUS_ACTIVE,
      createdAt: nowSec,
      updatedAt: nowSec,
    };
    await idbSet('chain_records', String(relicId), record);
    return record;
  }

  async publishEdition(params: PublishEditionParams): Promise<RelicRecord> {
    const record = await this.getRelic(params.relicId);
    if (record === null) {
      throw new Error(`Relic #${params.relicId} does not exist.`);
    }
    if (record.status !== RELIC_STATUS_ACTIVE) {
      throw new Error(`Relic #${params.relicId} is not active.`);
    }
    const updated: RelicRecord = {
      ...record,
      primaryUri: params.newPrimaryUri,
      mirrorUri: params.newMirrorUri,
      contentHash: params.newContentHash,
      edition: record.edition + 1,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(params.relicId), updated);
    return updated;
  }

  async setMirrorUri(relicId: number, newMirrorUri: string): Promise<RelicRecord> {
    const record = await this.getRelic(relicId);
    if (record === null) {
      throw new Error(`Relic #${relicId} does not exist.`);
    }
    if (record.status === RELIC_STATUS_REVOKED) {
      throw new Error(`Relic #${relicId} has been revoked.`);
    }
    const updated: RelicRecord = {
      ...record,
      mirrorUri: newMirrorUri,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return updated;
  }

  async sealRelic(relicId: number): Promise<RelicRecord> {
    const record = await this.getRelic(relicId);
    if (record === null) {
      throw new Error(`Relic #${relicId} does not exist.`);
    }
    if (record.status !== RELIC_STATUS_ACTIVE) {
      throw new Error(`Relic #${relicId} cannot be sealed from current status.`);
    }
    const updated: RelicRecord = {
      ...record,
      status: RELIC_STATUS_SEALED,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    await idbSet('chain_records', String(relicId), updated);
    return updated;
  }

  async getRelic(relicId: number): Promise<RelicRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    return idbGet<RelicRecord>('chain_records', String(relicId));
  }

  async getKeeperRelics(keeperAddress?: `0x${string}`): Promise<RelicRecord[]> {
    const target = (keeperAddress ?? (await this.getKeeperAddress())).toLowerCase();
    const all = await idbGetAll<RelicRecord>('chain_records');
    return all
      .filter((r) => r.keeper.toLowerCase() === target)
      .sort((a, b) => a.relicId - b.relicId);
  }
}

export const defaultRegistryAdapter: RelicRegistryAdapter = new LocalSandboxRegistryAdapter();
