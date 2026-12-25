import {
  createPublicClient,
  createWalletClient,
  custom,
  getAddress,
  http,
  parseEventLogs,
  type Abi,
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
  type NetworkConfig,
} from '../config/network.js';
import { idbGet, idbGetAll, idbSet } from './idbStore.js';
import {
  formatKeeperProviderError,
  type Eip1193Provider,
} from './keeperAccount.js';

export const FAMILY_RELIC_REGISTRY_ABI = familyRelicRegistryAbiJson as Abi;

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

export interface RegistryWriteResult {
  record: RelicRecord;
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
  getRelic(relicId: number): Promise<RelicRecord | null>;
  getKeeperRelics(keeperAddress: `0x${string}`): Promise<number[]>;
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

/**
 * Decodes either a named-component object or a 9-element positional tuple returned
 * by `FamilyRelicRegistry.relics(uint256)`. Returns `null` when `status === 0`.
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

  private async allocateRelicId(): Promise<number> {
    const current = (await idbGet<number>('chain_meta', 'next_relic_id')) ?? 1;
    await idbSet('chain_meta', 'next_relic_id', current + 1);
    return current;
  }

  async createRelic(params: CreateRelicParams): Promise<RegistryWriteResult> {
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
    return { record };
  }

  async publishEdition(params: PublishEditionParams): Promise<RegistryWriteResult> {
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
    return { record: updated };
  }

  async setMirrorUri(relicId: number, newMirrorUri: string): Promise<RegistryWriteResult> {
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
    return { record: updated };
  }

  async sealRelic(relicId: number): Promise<RegistryWriteResult> {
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
    return { record: updated };
  }

  async getRelic(relicId: number): Promise<RelicRecord | null> {
    if (!Number.isInteger(relicId) || relicId < 1) {
      return null;
    }
    return idbGet<RelicRecord>('chain_records', String(relicId));
  }

  async getKeeperRelics(keeperAddress?: `0x${string}`): Promise<number[]> {
    const target = (keeperAddress ?? (await this.getKeeperAddress())).toLowerCase();
    const all = await idbGetAll<RelicRecord>('chain_records');
    return all
      .filter((r) => r.keeper.toLowerCase() === target)
      .map((r) => r.relicId)
      .sort((a, b) => a - b);
  }
}

export type BaseSepoliaPublicClient = PublicClient<Transport, typeof baseSepolia>;

export interface BaseSepoliaRegistryAdapterOptions {
  registryAddress: `0x${string}`;
  rpcUrl?: string;
  publicClient?: BaseSepoliaPublicClient;
  walletClientFactory?: (provider: Eip1193Provider) => WalletClient;
}

export class BaseSepoliaRegistryAdapter implements RelicRegistryAdapter {
  readonly isSandbox = false;
  readonly registryAddress: `0x${string}`;
  readonly networkLabel: string;

  private readonly rpcUrl: string;
  private readonly publicClient: BaseSepoliaPublicClient;
  private readonly walletClientFactory: (provider: Eip1193Provider) => WalletClient;

  constructor(options: BaseSepoliaRegistryAdapterOptions) {
    this.registryAddress = getAddress(options.registryAddress);
    this.rpcUrl = options.rpcUrl ?? DEFAULT_BASE_SEPOLIA_RPC_URL;
    this.networkLabel = `Base Sepolia Registry (${formatShortAddress(this.registryAddress, '...')})`;
    this.publicClient =
      options.publicClient ??
      createPublicClient({
        chain: baseSepolia,
        transport: http(this.rpcUrl),
      });
    this.walletClientFactory =
      options.walletClientFactory ??
      ((provider) =>
        createWalletClient({
          chain: baseSepolia,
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

  async createRelic(params: CreateRelicParams): Promise<RegistryWriteResult> {
    if (params.primaryUri.trim().length === 0) {
      throw new Error('primary_uri must not be empty.');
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
        chain: baseSepolia,
      });

      const txHash = await walletClient.writeContract(request);
      params.onTxSubmitted?.(txHash);

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('The Base Sepolia registry transaction did not succeed. Please try again.');
      }

      const parsedLogs = parseEventLogs({
        abi: FAMILY_RELIC_REGISTRY_ABI,
        eventName: 'RelicCreated',
        logs: receipt.logs,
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
      throw new Error(formatKeeperProviderError(err));
    }
  }

  async publishEdition(params: PublishEditionParams): Promise<RegistryWriteResult> {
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
        chain: baseSepolia,
      });

      const txHash = await walletClient.writeContract(request);
      params.onTxSubmitted?.(txHash);

      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('The Base Sepolia edition update did not succeed. Please try again.');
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
      throw new Error(formatKeeperProviderError(err));
    }
  }

  async setMirrorUri(
    relicId: number,
    newMirrorUri: string,
    signer?: KeeperSigner,
  ): Promise<RegistryWriteResult> {
    try {
      const { account, walletClient } = this.resolveSigner(signer);
      const previous = await this.getRelic(relicId);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'set_mirror_uri',
        args: [BigInt(relicId), newMirrorUri],
        account,
        chain: baseSepolia,
      });

      const txHash = await walletClient.writeContract(request);
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('Updating the mirror archive record did not succeed. Please try again.');
      }

      const fetched = await this.getRelic(relicId);
      if (fetched !== null) {
        return { record: fetched, txHash };
      }

      if (previous === null) {
        throw new Error(`Archive No. ${relicId} could not be read after update.`);
      }

      return {
        txHash,
        record: {
          ...previous,
          mirrorUri: newMirrorUri,
          updatedAt: Math.floor(Date.now() / 1000),
        },
      };
    } catch (err) {
      throw new Error(formatKeeperProviderError(err));
    }
  }

  async sealRelic(relicId: number, signer?: KeeperSigner): Promise<RegistryWriteResult> {
    try {
      const { account, walletClient } = this.resolveSigner(signer);
      const previous = await this.getRelic(relicId);

      const { request } = await this.publicClient.simulateContract({
        address: this.registryAddress,
        abi: FAMILY_RELIC_REGISTRY_ABI,
        functionName: 'seal_relic',
        args: [BigInt(relicId)],
        account,
        chain: baseSepolia,
      });

      const txHash = await walletClient.writeContract(request);
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status === 'reverted') {
        throw new Error('Finalizing this archive did not succeed. Please try again.');
      }

      const fetched = await this.getRelic(relicId);
      if (fetched !== null) {
        return { record: fetched, txHash };
      }

      if (previous === null) {
        throw new Error(`Archive No. ${relicId} could not be read after finalizing.`);
      }

      return {
        txHash,
        record: {
          ...previous,
          status: RELIC_STATUS_SEALED,
          updatedAt: Math.floor(Date.now() / 1000),
        },
      };
    } catch (err) {
      throw new Error(formatKeeperProviderError(err));
    }
  }
}

let cachedAdapterKey: string | null = null;
let cachedAdapter: RelicRegistryAdapter | null = null;

function buildAdapterForConfig(config: NetworkConfig): RelicRegistryAdapter {
  if (config.mode === 'base-sepolia' && config.registryAddress !== null) {
    return new BaseSepoliaRegistryAdapter({
      registryAddress: config.registryAddress,
      rpcUrl: config.rpcUrl,
    });
  }
  return new LocalSandboxRegistryAdapter();
}

export function getActiveRegistryAdapter(): RelicRegistryAdapter {
  const config = getActiveNetworkConfig();
  const key = `${config.mode}:${config.registryAddress ?? ''}:${config.rpcUrl}`;
  if (cachedAdapter !== null && cachedAdapterKey === key) {
    return cachedAdapter;
  }
  cachedAdapterKey = key;
  cachedAdapter = buildAdapterForConfig(config);
  return cachedAdapter;
}

export const defaultRegistryAdapter: RelicRegistryAdapter = getActiveRegistryAdapter();
