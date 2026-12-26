import {
  ContentHashMismatchError,
  buildFamilyPassUrl,
  openRelic,
  sealRelic,
  sha256Bytes32,
  type RelicManifest,
} from '@quiet-monument/crypto-core';
import { getAddress } from 'viem';
import {
  buildAddressExplorerUrl,
  buildArweaveGatewayUrl,
  getActiveNetworkConfig,
} from '../config/network.js';
import type { OwnershipDeedMetadata } from '../data/exampleRelic.js';
import {
  RELIC_STATUS_ACTIVE,
  RELIC_STATUS_REVOKED,
  ZERO_ADDRESS,
  formatRelicStatusLabel,
  getActiveRegistryAdapter,
  validateOptionalSuccessorAddress,
  type KeeperSigner,
  type RelicRecord,
  type RelicRegistryAdapter,
  type RegistryWriteResult,
} from './chain.js';
import { draftToArchiveInput, saveDraft, type KeeperDraft } from './draftStore.js';
import { defaultZeroGMirror, type ZeroGMirrorAdapter } from './storage0g.js';
import { getActiveArweaveStorage, type ArweaveStorageAdapter } from './storageArweave.js';

export const DEFAULT_MIRROR_TIMEOUT_MS = 1500;

export type SealingProgressStep =
  | 'encrypting'
  | 'uploading'
  | 'awaiting-signature'
  | 'confirming-deed';

export interface SealingAdapters {
  arweave?: ArweaveStorageAdapter;
  zerog?: ZeroGMirrorAdapter;
  chain?: RelicRegistryAdapter;
}

export interface SealDraftResult {
  relicId: number;
  edition: number;
  encrypted: Uint8Array;
  contentHash: `0x${string}`;
  dekBase58: string;
  manifest: RelicManifest;
  primaryUri: string;
  primaryGatewayUrl?: string;
  mirrorUri: string;
  mirrorStatus: 'mirrored' | 'pending' | 'not-synced';
  mirrorError?: string;
  familyPassUrl: string;
  record: RelicRecord;
  txHash?: `0x${string}`;
  updatedDraft: KeeperDraft;
}

export interface OpenedNetworkRelic {
  manifest: RelicManifest;
  media: Record<string, Uint8Array>;
  encrypted: Uint8Array;
  record: RelicRecord;
  deed: OwnershipDeedMetadata;
  sourceUsed: 'arweave' | '0g';
  loadedFrom: 'primary' | 'mirror';
}

async function attemptMirrorWithTimeout(
  zerog: ZeroGMirrorAdapter,
  encrypted: Uint8Array,
  timeoutMs: number,
): Promise<{ uri: string; status: 'mirrored' | 'pending'; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      zerog.mirrorEncryptedRelic(encrypted),
      new Promise<{ uri: null; status: 'pending'; error: string }>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            uri: null,
            status: 'pending',
            error: '0G mirror timed out before registry sealing.',
          });
        }, timeoutMs);
      }),
    ]);

    if (outcome.status === 'mirrored' && outcome.uri !== null) {
      return { uri: outcome.uri, status: 'mirrored' };
    }
    return {
      uri: '',
      status: 'pending',
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
    };
  } catch (err) {
    return {
      uri: '',
      status: 'pending',
      error: err instanceof Error ? err.message : '0G mirror deferred.',
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Executes the single-signature client-side zero-knowledge sealing pipeline:
 * 1. Validate draft & optional Trusted Successor EVM address.
 * 2. Pack & encrypt locally via `sealRelic` (`AES-256-GCM`).
 * 3. Upload `.relic.enc` to mandatory primary Arweave storage.
 * 4. Attempt independent 0G mirror with a short timeout cap so `mirror_uri` can be
 *    committed inside the single registry transaction (never blocks if 0G fails or times out).
 * 5. Register / publish edition on `RelicRegistryAdapter` in one confirmation.
 */
export async function sealDraftToRegistry(input: {
  draft: KeeperDraft;
  coGuardianInput: string;
  origin: string;
  adapters?: SealingAdapters;
  signer?: KeeperSigner;
  mirrorTimeoutMs?: number;
  onProgress?: (step: SealingProgressStep) => void;
  onUploadProgress?: (pct: number) => void;
}): Promise<SealDraftResult> {
  const networkConfig = getActiveNetworkConfig();
  const arweave = input.adapters?.arweave ?? getActiveArweaveStorage(networkConfig);
  const zerog = input.adapters?.zerog ?? defaultZeroGMirror;
  const chain = input.adapters?.chain ?? getActiveRegistryAdapter();
  const mirrorTimeoutMs = input.mirrorTimeoutMs ?? DEFAULT_MIRROR_TIMEOUT_MS;

  const keeperAddress =
    input.signer !== undefined
      ? getAddress(input.signer.account)
      : await chain.getKeeperAddress();
  const coGuardian = validateOptionalSuccessorAddress(input.coGuardianInput, keeperAddress);

  const existingRelicId = input.draft.sealedMeta?.relicId;
  let existingRecord: RelicRecord | null = null;
  if (existingRelicId !== undefined) {
    const candidate = await chain.getRelic(existingRelicId);
    if (
      candidate !== null &&
      candidate.keeper.toLowerCase() === keeperAddress.toLowerCase()
    ) {
      if (candidate.status !== RELIC_STATUS_ACTIVE) {
        throw new Error(
          `Archive No. ${existingRelicId} is finalized and can no longer receive new editions. Start a new monument to continue.`,
        );
      }
      existingRecord = candidate;
    }
  }

  input.onProgress?.('encrypting');

  const targetEdition = existingRecord !== null ? existingRecord.edition + 1 : 1;
  const { manifest: draftManifest, media } = draftToArchiveInput(input.draft, targetEdition);

  const sealed = await sealRelic({
    manifest: draftManifest,
    media,
  });

  // Primary Arweave upload (mandatory)
  input.onProgress?.('uploading');
  const uploadResult = await arweave.uploadEncryptedRelic(sealed.encrypted, {
    ...(input.signer !== undefined ? { signer: input.signer } : {}),
    ...(input.onUploadProgress !== undefined ? { onProgress: input.onUploadProgress } : {}),
  });
  const primaryUri = uploadResult.uri;
  const primaryGatewayUrl =
    uploadResult.gatewayUrl ??
    buildArweaveGatewayUrl(primaryUri, networkConfig.arweaveGatewayUrl) ??
    undefined;

  // Hard invariant: in live Arweave mode, 0G mirroring is completely decoupled
  // from primary sealing so a 0G outage can never delay or fail sealing.
  let mirrorUri = '';
  let mirrorStatus: 'mirrored' | 'pending' | 'not-synced' = 'not-synced';
  let mirrorError: string | undefined;

  if (arweave.isSandbox) {
    const mirrorResult = await attemptMirrorWithTimeout(zerog, sealed.encrypted, mirrorTimeoutMs);
    mirrorUri = mirrorResult.uri;
    mirrorStatus = mirrorResult.status;
    mirrorError = mirrorResult.error;
  }

  input.onProgress?.('awaiting-signature');

  // Single on-chain / Sandbox Registry commit
  let writeResult: RegistryWriteResult;
  if (existingRecord !== null) {
    writeResult = await chain.publishEdition({
      relicId: existingRecord.relicId,
      newPrimaryUri: primaryUri,
      newMirrorUri: mirrorUri,
      newContentHash: sealed.contentHash,
      ...(input.signer !== undefined ? { signer: input.signer } : {}),
      onTxSubmitted: () => input.onProgress?.('confirming-deed'),
    });
  } else {
    writeResult = await chain.createRelic({
      primaryUri,
      mirrorUri,
      contentHash: sealed.contentHash,
      coGuardian,
      ...(input.signer !== undefined ? { signer: input.signer } : {}),
      onTxSubmitted: () => input.onProgress?.('confirming-deed'),
    });
  }

  const record = writeResult.record;
  const txHash = writeResult.txHash;

  const sealedAtIso = new Date().toISOString();
  const updatedDraft = await saveDraft({
    ...input.draft,
    sealedMeta: {
      relicId: record.relicId,
      edition: record.edition,
      status: record.status === 2 ? 'SEALED' : 'ACTIVE',
      primaryUri,
      ...(primaryGatewayUrl !== undefined ? { primaryGatewayUrl } : {}),
      mirrorUri,
      mirrorStatus,
      contentHash: sealed.contentHash,
      coGuardian: record.coGuardian,
      sealedAtIso,
      ...(txHash !== undefined ? { txHash } : {}),
    },
  });

  const familyPassUrl = buildFamilyPassUrl(input.origin, record.relicId, sealed.dekBase58);

  return {
    relicId: record.relicId,
    edition: record.edition,
    encrypted: sealed.encrypted,
    contentHash: sealed.contentHash,
    dekBase58: sealed.dekBase58,
    manifest: sealed.manifest,
    primaryUri,
    ...(primaryGatewayUrl !== undefined ? { primaryGatewayUrl } : {}),
    mirrorUri,
    mirrorStatus,
    ...(mirrorError !== undefined ? { mirrorError } : {}),
    familyPassUrl,
    record,
    ...(txHash !== undefined ? { txHash } : {}),
    updatedDraft,
  };
}

/**
 * Resolves a relic by numeric ID from the registry adapter, fetches `.relic.enc`
 * from Arweave (falling back to 0G mirror on outage OR content-hash mismatch),
 * verifies `contentHash`, and decrypts.
 */
export async function resolveAndOpenRelicById(input: {
  relicId: string | number;
  dekBase58: string;
  adapters?: SealingAdapters;
}): Promise<OpenedNetworkRelic> {
  const networkConfig = getActiveNetworkConfig();
  const arweave = input.adapters?.arweave ?? getActiveArweaveStorage(networkConfig);
  const zerog = input.adapters?.zerog ?? defaultZeroGMirror;
  const chain = input.adapters?.chain ?? getActiveRegistryAdapter();

  const numericId =
    typeof input.relicId === 'number'
      ? input.relicId
      : /^\d+$/.test(input.relicId.trim())
        ? Number(input.relicId.trim())
        : NaN;

  if (!Number.isSafeInteger(numericId) || numericId < 1) {
    throw new Error(`Archive "${input.relicId}" was not found in the registry.`);
  }

  const record = await chain.getRelic(numericId);
  if (record === null) {
    throw new Error(`Archive No. ${numericId} could not be found in this registry.`);
  }
  if (record.status === RELIC_STATUS_REVOKED) {
    throw new Error(`Archive No. ${numericId} has been revoked by its Keeper.`);
  }

  const expectedHashLower = record.contentHash.toLowerCase();
  let encryptedBytes: Uint8Array;
  let sourceUsed: 'arweave' | '0g' = 'arweave';
  let loadedFrom: 'primary' | 'mirror' = 'primary';

  try {
    const candidateBytes = await arweave.fetchEncryptedRelic(record.primaryUri);
    const actualHash = await sha256Bytes32(candidateBytes);
    if (actualHash.toLowerCase() !== expectedHashLower) {
      throw new ContentHashMismatchError(
        `Primary archive checksum mismatch (expected ${record.contentHash}, got ${actualHash}).`,
      );
    }
    encryptedBytes = candidateBytes;
  } catch (primaryErr) {
    if (record.mirrorUri.trim().length === 0) {
      throw primaryErr;
    }
    const mirrorBytes = await zerog.fetchEncryptedRelic(record.mirrorUri);
    const mirrorHash = await sha256Bytes32(mirrorBytes);
    if (mirrorHash.toLowerCase() !== expectedHashLower) {
      throw new ContentHashMismatchError(
        `Backup mirror archive checksum mismatch (expected ${record.contentHash}, got ${mirrorHash}).`,
      );
    }
    encryptedBytes = mirrorBytes;
    sourceUsed = '0g';
    loadedFrom = 'mirror';
  }

  const { manifest, media } = await openRelic(
    encryptedBytes,
    input.dekBase58,
    record.contentHash,
  );

  const archiveNumber = String(record.relicId).padStart(3, '0');
  const dualArchivingLabel =
    record.mirrorUri.trim().length > 0
      ? 'Dual Permanent Archiving Verified'
      : !arweave.isSandbox && networkConfig.arweaveMode === 'turbo-sandbox'
        ? 'Arweave Sandbox Archive Verified'
        : 'Primary Permanent Archive Verified';

  const primaryGatewayUrl =
    buildArweaveGatewayUrl(record.primaryUri, networkConfig.arweaveGatewayUrl) ?? undefined;

  const keeperDisplay =
    record.coGuardian !== ZERO_ADDRESS
      ? `${record.keeper.slice(0, 6)}…${record.keeper.slice(-4)} (Successor designated)`
      : `${record.keeper.slice(0, 6)}…${record.keeper.slice(-4)}`;

  return {
    manifest,
    media,
    encrypted: encryptedBytes,
    record,
    sourceUsed,
    loadedFrom,
    deed: {
      archiveNumber,
      keeperDisplay,
      statusLabel: formatRelicStatusLabel(record.status),
      dualArchivingLabel,
      primaryUri: record.primaryUri,
      ...(primaryGatewayUrl !== undefined ? { primaryGatewayUrl } : {}),
      mirrorUri: record.mirrorUri,
      contentHash: record.contentHash,
      registryRelicId: String(record.relicId),
      networkLabel: chain.networkLabel,
      loadedFrom,
      ...(chain.registryAddress !== null
        ? {
            registryAddress: chain.registryAddress,
            registryExplorerUrl: buildAddressExplorerUrl(chain.registryAddress),
          }
        : {}),
    },
  };
}
