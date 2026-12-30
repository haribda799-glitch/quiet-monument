import {
  ContentHashMismatchError,
  buildFamilyPassUrl,
  decodeDek,
  normalizeRecoveryKeyInput,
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
  mapRelicStatusToMeta,
  validateOptionalSuccessorAddress,
  validateRelicUriByteLength,
  type KeeperSigner,
  type RelicRecord,
  type RelicRegistryAdapter,
  type RegistryWriteResult,
} from './chain.js';
import {
  draftToArchiveInput,
  restoreDraftFromOpenedRelic,
  saveDraft,
  type KeeperDraft,
} from './draftStore.js';
import type { Eip1193Provider } from './keeperAccount.js';
import {
  DEFAULT_NETWORK_STEP_TIMEOUT_MS,
  DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS,
  ZeroGMirrorError,
  getActiveZeroGStorage,
  isRealZeroGMirrorUri,
  logZeroGStep,
  withZeroGStepTimeout,
  type ZeroGMirrorAdapter,
} from './storage0g.js';
import { getActiveArweaveStorage, type ArweaveStorageAdapter } from './storageArweave.js';

export const DEFAULT_MIRROR_TIMEOUT_MS = 1500;

/**
 * Strictly volatile in-memory cache of Family Pass keys for the current tab session only.
 * Keys are NEVER persisted to IndexedDB, localStorage, sessionStorage, Arweave, 0G, or Base.
 */
const sessionFamilyPassKeys = new Map<string, string>();

export function rememberSessionFamilyPassKey(draftId: string, rawKey: string): string {
  const normalized = normalizeRecoveryKeyInput(rawKey);
  decodeDek(normalized);
  sessionFamilyPassKeys.set(draftId, normalized);
  return normalized;
}

export function getSessionFamilyPassKey(draftId: string): string | null {
  return sessionFamilyPassKeys.get(draftId) ?? null;
}

export function clearSessionFamilyPassKey(draftId?: string): void {
  if (draftId === undefined) {
    sessionFamilyPassKeys.clear();
  } else {
    sessionFamilyPassKeys.delete(draftId);
  }
}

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
  isNewKey: boolean;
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
export type ZeroGMirrorSyncStage =
  | 'fetching-archive'
  | 'switching-0g'
  | 'uploading-0g'
  | 'resuming-0g'
  | 'switching-base'
  | 'updating-registry';

export interface SyncZeroGMirrorResult {
  mirrorUri: string;
  zeroGTxHash?: string;
  registryTxHash?: `0x${string}`;
  record: RelicRecord;
}

function isEip1193Provider(value: unknown): value is Eip1193Provider {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { request?: unknown }).request === 'function'
  );
}

/**
 * Detached post-sealing 0G Storage backup mirror workflow.
 * Verifies the `.relic.enc` SHA-256 against `expectedContentHash` before switching networks
 * or touching any Keeper account, uploads to 0G Storage, returns to Base Sepolia, and
 * records `mirror_uri` on `FamilyRelicRegistry.vy` via `set_mirror_uri`.
 */
export async function syncZeroGMirrorForRelic(params: {
  relicId: number;
  encryptedBytes?: Uint8Array;
  primaryUri: string;
  expectedContentHash: `0x${string}`;
  switchToZeroG: () => Promise<Eip1193Provider | void>;
  switchToBase: () => Promise<Eip1193Provider | void>;
  getSigner: (verifiedProvider?: Eip1193Provider) => Promise<KeeperSigner>;
  walletHint?: string;
  adapters?: SealingAdapters;
  timeouts?: { networkStepMs?: number; uploadMs?: number };
  onProgress?: (stage: ZeroGMirrorSyncStage, substatus?: string) => void;
}): Promise<SyncZeroGMirrorResult> {
  const networkConfig = getActiveNetworkConfig();
  const arweave = params.adapters?.arweave ?? getActiveArweaveStorage(networkConfig);
  const zerog = params.adapters?.zerog ?? getActiveZeroGStorage(networkConfig);
  const chain = params.adapters?.chain ?? getActiveRegistryAdapter();
  const networkStepMs = params.timeouts?.networkStepMs ?? DEFAULT_NETWORK_STEP_TIMEOUT_MS;
  const uploadMs = params.timeouts?.uploadMs ?? DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS;
  const requireRealUri =
    networkConfig.zeroGMode !== 'sandbox' || !zerog.isSandbox;
  const switchZeroGLabel =
    networkConfig.zeroGMode === 'mainnet'
      ? '3. switch to 0G Mainnet'
      : '3. switch to 0G Galileo';

  let currentStage: ZeroGMirrorSyncStage = 'fetching-archive';
  const reportStage = (stage: ZeroGMirrorSyncStage, substatus?: string) => {
    currentStage = stage;
    params.onProgress?.(stage, substatus);
  };

  try {
    if (networkConfig.zeroGMode !== 'sandbox' && zerog.isSandbox) {
      throw new ZeroGMirrorError(
        'Live 0G backup storage is not available right now. Your primary monument remains safely sealed.',
        `Refusing to use LocalSandboxZeroGAdapter while zeroGMode="${networkConfig.zeroGMode}"`,
      );
    }

    reportStage('fetching-archive');
    logZeroGStep(
      '1. fetch archive',
      params.encryptedBytes !== undefined
        ? { source: 'memory', byteLength: params.encryptedBytes.byteLength }
        : { source: params.primaryUri },
    );
    const bytes =
      params.encryptedBytes ??
      (await withZeroGStepTimeout(
        arweave.fetchEncryptedRelic(params.primaryUri),
        networkStepMs,
        '1. fetch archive',
        () => params.primaryUri,
      ));

    logZeroGStep('2. verify sha256', { expectedContentHash: params.expectedContentHash });
    const actualHash = await sha256Bytes32(bytes);
    if (actualHash.toLowerCase() !== params.expectedContentHash.toLowerCase()) {
      throw new ContentHashMismatchError(
        `Archive checksum mismatch before 0G mirror upload (expected ${params.expectedContentHash}, got ${actualHash}).`,
      );
    }
    logZeroGStep('2. verify sha256', { verified: true, actualHash });

    let mirrorUri: string;
    let zeroGTxHash: string | undefined;

    const alreadySynced =
      zerog.findAlreadySyncedMirror !== undefined
        ? await zerog.findAlreadySyncedMirror(bytes)
        : null;

    if (alreadySynced !== null) {
      logZeroGStep('3. 0G archive already synced on indexer (skipping upload)', {
        uri: alreadySynced.uri,
        txHash: alreadySynced.txHash,
      });
      mirrorUri = alreadySynced.uri;
      zeroGTxHash = alreadySynced.txHash;
      if (requireRealUri && !isRealZeroGMirrorUri(mirrorUri)) {
        throw new ZeroGMirrorError(
          '0G Storage returned an unexpected archive pointer. Your primary monument remains safely sealed.',
          `Refusing to persist non-0G mirror URI "${mirrorUri}" in live mode`,
        );
      }
      reportStage('updating-registry');
    } else {
      try {
        reportStage('switching-0g');
        logZeroGStep(switchZeroGLabel, { chainId: networkConfig.zeroGChainId });
        const maybeZeroGProvider = await withZeroGStepTimeout(
          params.switchToZeroG(),
          networkStepMs,
          switchZeroGLabel,
        );
        const verifiedZeroGProvider = isEip1193Provider(maybeZeroGProvider)
          ? maybeZeroGProvider
          : undefined;

        const rawZeroGSigner = await withZeroGStepTimeout(
          params.getSigner(verifiedZeroGProvider),
          networkStepMs,
          switchZeroGLabel,
          () => 'waiting for post-switch Keeper provider',
        );
        const zeroGSigner: KeeperSigner =
          verifiedZeroGProvider !== undefined
            ? { ...rawZeroGSigner, provider: verifiedZeroGProvider }
            : rawZeroGSigner;
        reportStage('uploading-0g');

        if (zerog.uploadEncryptedRelic !== undefined) {
          const uploaded = await zerog.uploadEncryptedRelic(bytes, {
            signer: zeroGSigner,
            ...(params.walletHint !== undefined ? { walletHint: params.walletHint } : {}),
            onProgress: (uploadStage, sdkMsg) => {
              if (uploadStage === 'resuming-0g') {
                reportStage('resuming-0g', sdkMsg);
              } else if (sdkMsg !== undefined) {
                reportStage('uploading-0g', sdkMsg);
              }
            },
          });
          mirrorUri = uploaded.uri;
          zeroGTxHash = uploaded.txHash;
        } else {
          const mirrored = await withZeroGStepTimeout(
            zerog.mirrorEncryptedRelic(bytes, {
              signer: zeroGSigner,
              ...(params.walletHint !== undefined ? { walletHint: params.walletHint } : {}),
              onProgress: (uploadStage, sdkMsg) => {
                if (uploadStage === 'resuming-0g') {
                  reportStage('resuming-0g', sdkMsg);
                } else if (sdkMsg !== undefined) {
                  reportStage('uploading-0g', sdkMsg);
                }
              },
            }),
            uploadMs,
            '6. indexer.upload',
          );
          if (mirrored.status !== 'mirrored' || mirrored.uri === null) {
            throw new ZeroGMirrorError(
              mirrored.error ??
                'Could not complete the backup copy on 0G Storage. Your primary monument remains safely sealed.',
              mirrored.error,
            );
          }
          mirrorUri = mirrored.uri;
          zeroGTxHash = mirrored.txHash;
        }

        if (requireRealUri && !isRealZeroGMirrorUri(mirrorUri)) {
          throw new ZeroGMirrorError(
            '0G Storage returned an unexpected archive pointer. Your primary monument remains safely sealed.',
            `Refusing to persist non-0G mirror URI "${mirrorUri}" in live mode`,
          );
        }
      } catch (err) {
        // Best-effort return to Base Sepolia so the Keeper is not left on the 0G network.
        try {
          await withZeroGStepTimeout(
            params.switchToBase(),
            10_000,
            '7. switch to Base Sepolia (rollback)',
          );
        } catch {
          // Ignore secondary switch errors; surface the original upload/switch failure.
        }
        throw err;
      }
    }

    reportStage('switching-base');
    logZeroGStep('7. switch to Base Sepolia', { chainId: networkConfig.chainId });
    const maybeBaseProvider = await withZeroGStepTimeout(
      params.switchToBase(),
      networkStepMs,
      '7. switch to Base Sepolia',
    );
    const verifiedBaseProvider = isEip1193Provider(maybeBaseProvider)
      ? maybeBaseProvider
      : undefined;

    const rawBaseSigner = await withZeroGStepTimeout(
      params.getSigner(verifiedBaseProvider),
      networkStepMs,
      '7. switch to Base Sepolia',
      () => 'waiting for post-Base-switch Keeper provider',
    );
    const baseSigner: KeeperSigner =
      verifiedBaseProvider !== undefined
        ? { ...rawBaseSigner, provider: verifiedBaseProvider }
        : rawBaseSigner;
    reportStage('updating-registry');
    logZeroGStep('8. set_mirror_uri', { relicId: params.relicId, mirrorUri });
    const writeResult = await withZeroGStepTimeout(
      chain.setMirrorUri(params.relicId, mirrorUri, baseSigner),
      networkStepMs,
      '8. set_mirror_uri',
      () => `relicId=${params.relicId}`,
    );
    logZeroGStep('8. set_mirror_uri', {
      status: 'confirmed',
      registryTxHash: writeResult.txHash,
    });

    return {
      mirrorUri,
      ...(zeroGTxHash !== undefined ? { zeroGTxHash } : {}),
      ...(writeResult.txHash !== undefined ? { registryTxHash: writeResult.txHash } : {}),
      record: writeResult.record,
    };
  } catch (err) {
    console.error('[Quiet Monument · 0G Mirror]', { stage: currentStage, error: err });
    if (err instanceof Error) {
      (err as Error & { mirrorStage?: ZeroGMirrorSyncStage }).mirrorStage = currentStage;
    }
    throw err;
  }
}

export async function sealDraftToRegistry(input: {
  draft: KeeperDraft;
  coGuardianInput: string;
  origin: string;
  existingDek?: string;
  adapters?: SealingAdapters;
  signer?: KeeperSigner;
  mirrorTimeoutMs?: number;
  onProgress?: (step: SealingProgressStep) => void;
  onUploadProgress?: (pct: number) => void;
}): Promise<SealDraftResult> {
  const networkConfig = getActiveNetworkConfig();
  const arweave = input.adapters?.arweave ?? getActiveArweaveStorage(networkConfig);
  const zerog = input.adapters?.zerog ?? getActiveZeroGStorage(networkConfig);
  const chain = input.adapters?.chain ?? getActiveRegistryAdapter();
  const mirrorTimeoutMs = input.mirrorTimeoutMs ?? DEFAULT_MIRROR_TIMEOUT_MS;

  const keeperAddress =
    input.signer !== undefined
      ? getAddress(input.signer.account)
      : await chain.getKeeperAddress();
  const coGuardian = validateOptionalSuccessorAddress(
    input.coGuardianInput,
    keeperAddress,
    chain.registryAddress,
  );

  const existingRelicId = input.draft.sealedMeta?.relicId;
  let existingRecord: RelicRecord | null = null;
  if (existingRelicId !== undefined) {
    const candidate = await chain.getRelic(existingRelicId);
    if (candidate === null) {
      throw new Error(
        `Archive No. ${existingRelicId} could not be found in the current registry (${chain.networkLabel}). To avoid creating an unintended duplicate, sealing was stopped. Check that you are connected to the right registry or start a new monument.`,
      );
    }
    if (candidate.keeper.toLowerCase() !== keeperAddress.toLowerCase()) {
      throw new Error(
        `Archive No. ${existingRelicId} is now kept by a different account. Switch to the current Keeper account before publishing a new edition.`,
      );
    }
    if (candidate.status === RELIC_STATUS_REVOKED) {
      throw new Error(
        `Archive No. ${existingRelicId} has been revoked and can no longer receive new editions. Start a new monument to continue.`,
      );
    }
    if (candidate.status !== RELIC_STATUS_ACTIVE) {
      throw new Error(
        `Archive No. ${existingRelicId} is finalized and can no longer receive new editions. Start a new monument to continue.`,
      );
    }
    existingRecord = candidate;
  }

  let normalizedExistingDek: string | undefined;
  if (input.existingDek !== undefined && input.existingDek.trim().length > 0) {
    normalizedExistingDek = normalizeRecoveryKeyInput(input.existingDek);
    decodeDek(normalizedExistingDek);
  }

  input.onProgress?.('encrypting');

  const targetEdition = existingRecord !== null ? existingRecord.edition + 1 : 1;
  const { manifest: draftManifest, media } = draftToArchiveInput(input.draft, targetEdition);

  const sealed = await sealRelic({
    manifest: draftManifest,
    media,
    ...(normalizedExistingDek !== undefined ? { dek: normalizedExistingDek } : {}),
  });

  // Primary Arweave upload (mandatory)
  input.onProgress?.('uploading');
  const uploadResult = await arweave.uploadEncryptedRelic(sealed.encrypted, {
    ...(input.signer !== undefined ? { signer: input.signer } : {}),
    ...(input.onUploadProgress !== undefined ? { onProgress: input.onUploadProgress } : {}),
  });
  const primaryUri = uploadResult.uri;
  validateRelicUriByteLength(primaryUri, 'Primary archive pointer');
  const primaryGatewayUrl =
    uploadResult.gatewayUrl ??
    buildArweaveGatewayUrl(primaryUri, networkConfig.arweaveGatewayUrl) ??
    undefined;

  // Hard invariant: in live Arweave mode, 0G mirroring is completely decoupled
  // from primary sealing so a 0G outage can never delay or fail sealing.
  let mirrorUri = '';
  let mirrorStatus: 'mirrored' | 'pending' | 'not-synced' = 'not-synced';
  let mirrorError: string | undefined;

  if (arweave.isSandbox && zerog.isSandbox && networkConfig.zeroGMode === 'sandbox') {
    const mirrorResult = await attemptMirrorWithTimeout(zerog, sealed.encrypted, mirrorTimeoutMs);
    mirrorUri = mirrorResult.uri;
    mirrorStatus = mirrorResult.status;
    mirrorError = mirrorResult.error;
  }
  validateRelicUriByteLength(mirrorUri, 'Mirror archive pointer');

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
      status: mapRelicStatusToMeta(record.status),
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

  rememberSessionFamilyPassKey(updatedDraft.id, sealed.dekBase58);

  const familyPassUrl = buildFamilyPassUrl(input.origin, record.relicId, sealed.dekBase58);

  return {
    relicId: record.relicId,
    edition: record.edition,
    encrypted: sealed.encrypted,
    contentHash: sealed.contentHash,
    dekBase58: sealed.dekBase58,
    isNewKey: normalizedExistingDek === undefined,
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
  const zerog = input.adapters?.zerog ?? getActiveZeroGStorage(networkConfig);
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
  const hasVerifiedMirror =
    networkConfig.zeroGMode === 'sandbox'
      ? record.mirrorUri.trim().length > 0
      : isRealZeroGMirrorUri(record.mirrorUri);
  const dualArchivingLabel = hasVerifiedMirror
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

/**
 * Fetches an on-chain relic from Arweave (or 0G backup mirror fallback), verifies its
 * SHA-256 `contentHash`, decrypts it locally with the Keeper's Family Pass key, and
 * restores a full editable `KeeperDraft` into IndexedDB bound to `relicId`/`edition`.
 */
export async function restoreEditableDraftFromNetwork(input: {
  relicId: string | number;
  recoveryKeyInput: string;
  adapters?: SealingAdapters;
  mirrorTxHash?: string;
}): Promise<{ draft: KeeperDraft; opened: OpenedNetworkRelic }> {
  const normalizedKey = normalizeRecoveryKeyInput(input.recoveryKeyInput);
  if (normalizedKey.length === 0) {
    throw new Error('Please paste your Family Pass key or full Family Pass link.');
  }

  const opened = await resolveAndOpenRelicById({
    relicId: input.relicId,
    dekBase58: normalizedKey,
    ...(input.adapters !== undefined ? { adapters: input.adapters } : {}),
  });

  const networkConfig = getActiveNetworkConfig();
  const isSyncedMirror =
    networkConfig.zeroGMode === 'sandbox'
      ? opened.record.mirrorUri.trim().length > 0
      : isRealZeroGMirrorUri(opened.record.mirrorUri);

  const draft = await restoreDraftFromOpenedRelic({
    manifest: opened.manifest,
    media: opened.media,
    record: opened.record,
    ...(opened.deed.primaryGatewayUrl !== undefined
      ? { primaryGatewayUrl: opened.deed.primaryGatewayUrl }
      : {}),
    mirrorStatus: isSyncedMirror ? 'synced' : 'not-synced',
    ...(input.mirrorTxHash !== undefined ? { mirrorTxHash: input.mirrorTxHash } : {}),
  });

  // Hold the key in volatile RAM only for seamless Edition N+1 reuse during this tab session.
  rememberSessionFamilyPassKey(draft.id, normalizedKey);

  return { draft, opened };
}
