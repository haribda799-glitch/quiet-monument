import { sha256Hex, toArrayBuffer } from '@quiet-monument/crypto-core';
import { keccak256 } from 'viem';
import {
  DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI,
  ZEROG_GALILEO_CHAIN_ID,
  ZEROG_GALILEO_FAUCET_URL,
  ZEROG_GALILEO_INDEXER_URL,
  ZEROG_GALILEO_RPC_URL,
  ZEROG_MAINNET_CHAIN_ID,
  ZEROG_MAINNET_INDEXER_URL,
  ZEROG_MAINNET_RPC_URL,
  computeCappedZeroGFees,
  getActiveNetworkConfig,
  type CappedZeroGFees,
  type NetworkConfig,
  type ZeroGMode,
} from '../config/network.js';
import type { KeeperSigner } from './chain.js';
import { idbGet, idbSet, tightCopyBytes } from './idbStore.js';
import {
  extractProviderErrorCode,
  parseWalletChainId,
  type Eip1193Provider,
  type Eip1193RequestArgs,
} from './keeperAccount.js';

export type ZeroGUploadStage = 'preparing' | 'uploading-0g' | 'resuming-0g';

export const REAL_ZEROG_MIRROR_URI_REGEX = /^0g:\/\/0x[a-fA-F0-9]{64}$/;
export const DEFAULT_NETWORK_STEP_TIMEOUT_MS = 30_000;
export const DEFAULT_ZEROG_PRECHECK_TIMEOUT_MS = 8_000;
export const DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS = 360_000;
export const ZEROG_SUBMITTED_ROOTS_STORAGE_KEY = 'qm_0g_submitted_roots';
export const ZEROG_SUBMITTED_ROOT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RESUME_POLL_INTERVAL_MS = 4_000;

export interface SubmittedZeroGRootEntry {
  submittedAt: number;
  txHash?: string;
  submitter: string;
}

function getDefaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function submittedRootKey(chainId: number, rootHash: string): string {
  return `${chainId}:${rootHash.trim().toLowerCase()}`;
}

function readSubmittedRootsMap(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  nowMs: number,
): Record<string, SubmittedZeroGRootEntry> {
  if (storage === null) {
    return {};
  }
  try {
    const raw = storage.getItem(ZEROG_SUBMITTED_ROOTS_STORAGE_KEY);
    if (raw === null || raw.trim().length === 0) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) {
      return {};
    }
    const cleaned: Record<string, SubmittedZeroGRootEntry> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v !== 'object' || v === null) continue;
      const entry = v as { submittedAt?: unknown; txHash?: unknown; submitter?: unknown };
      if (typeof entry.submittedAt !== 'number' || typeof entry.submitter !== 'string') continue;
      if (nowMs - entry.submittedAt > ZEROG_SUBMITTED_ROOT_TTL_MS) continue;
      cleaned[k] = {
        submittedAt: entry.submittedAt,
        submitter: entry.submitter,
        ...(typeof entry.txHash === 'string' && entry.txHash.startsWith('0x')
          ? { txHash: entry.txHash }
          : {}),
      };
    }
    return cleaned;
  } catch {
    return {};
  }
}

function writeSubmittedRootsMap(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  map: Record<string, SubmittedZeroGRootEntry>,
): void {
  if (storage === null) {
    return;
  }
  try {
    storage.setItem(ZEROG_SUBMITTED_ROOTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore sessionStorage quota or private-browsing errors.
  }
}

export function readSubmittedZeroGRoot(
  chainId: number,
  rootHash: string,
  nowMs: number = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getDefaultSessionStorage(),
): SubmittedZeroGRootEntry | null {
  const map = readSubmittedRootsMap(storage, nowMs);
  return map[submittedRootKey(chainId, rootHash)] ?? null;
}

export function recordSubmittedZeroGRoot(
  chainId: number,
  rootHash: string,
  entry: SubmittedZeroGRootEntry,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getDefaultSessionStorage(),
): void {
  const map = readSubmittedRootsMap(storage, entry.submittedAt);
  map[submittedRootKey(chainId, rootHash)] = entry;
  writeSubmittedRootsMap(storage, map);
}

export function clearSubmittedZeroGRoot(
  chainId: number,
  rootHash: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getDefaultSessionStorage(),
): void {
  const map = readSubmittedRootsMap(storage, Date.now());
  delete map[submittedRootKey(chainId, rootHash)];
  writeSubmittedRootsMap(storage, map);
}

/**
 * Enhances raw 0G SDK sync progress messages with the chain's latest block number
 * so Keepers see calm, meaningful catch-up progress instead of an unexplained height.
 */
export function formatZeroGProgressMessage(
  sdkMessage: string,
  targetBlockNumber?: number | null,
): string {
  const match = /Waiting for storage node to sync\s*\(height=(\d+)\)/i.exec(sdkMessage);
  if (match !== null) {
    const height = match[1];
    if (
      targetBlockNumber !== undefined &&
      targetBlockNumber !== null &&
      Number.isFinite(targetBlockNumber) &&
      targetBlockNumber > 0
    ) {
      return `Waiting for 0G storage node to catch up (block ${height} of ~${targetBlockNumber})...`;
    }
    return `Waiting for 0G storage node to catch up (block ${height})...`;
  }
  return sdkMessage;
}

/**
 * Returns true only for real 0G Storage root pointers (`0g://0x<64-hex>`).
 * Explicitly rejects `0g://local-...`, empty strings, and malformed URIs.
 */
export function isRealZeroGMirrorUri(uri: string | null | undefined): boolean {
  if (typeof uri !== 'string') {
    return false;
  }
  return REAL_ZEROG_MIRROR_URI_REGEX.test(uri.trim());
}

/**
 * Returns true when a URI is a legacy local browser sandbox mock pointer (`0g://local-...`).
 */
export function isLocalSandboxZeroGMirrorUri(uri: string | null | undefined): boolean {
  if (typeof uri !== 'string') {
    return false;
  }
  return uri.trim().startsWith('0g://local-');
}

export function logZeroGStep(stage: string, detail?: unknown): void {
  const payload: { at: string; detail?: unknown } = {
    at: new Date().toISOString(),
    ...(detail !== undefined ? { detail } : {}),
  };
  console.info('[Quiet Monument · 0G]', stage, payload);
}

export interface ZeroGMirrorOptions {
  signer?: KeeperSigner;
  walletHint?: string;
  onProgress?: (stage: ZeroGUploadStage, sdkMessage?: string) => void;
}

export interface ZeroGMirrorResult {
  uri: string | null;
  status: 'mirrored' | 'pending';
  rootHash?: string;
  txHash?: string;
  error?: string;
}

export interface ZeroGUploadResult {
  uri: string;
  rootHash: string;
  txHash?: string;
  alreadySynced?: boolean;
}

export interface ZeroGMirrorAdapter {
  readonly isSandbox: boolean;
  mirrorEncryptedRelic(bytes: Uint8Array, options?: ZeroGMirrorOptions): Promise<ZeroGMirrorResult>;
  findAlreadySyncedMirror?(bytes: Uint8Array): Promise<ZeroGUploadResult | null>;
  uploadEncryptedRelic?(
    bytes: Uint8Array,
    options: {
      signer: KeeperSigner;
      walletHint?: string;
      signal?: AbortSignal;
      onProgress?: (stage: ZeroGUploadStage, sdkMessage?: string) => void;
    },
  ): Promise<ZeroGUploadResult>;
  fetchEncryptedRelic(uri: string): Promise<Uint8Array>;
}

/**
 * Typed error thrown when a 0G backup mirror operation fails, keeping a calm
 * jargon-free user message while preserving the raw underlying technical detail.
 */
export class ZeroGMirrorError extends Error {
  readonly technicalDetail?: string;

  constructor(message: string, technicalDetail?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ZeroGMirrorError';
    if (technicalDetail !== undefined && technicalDetail.trim().length > 0) {
      this.technicalDetail = technicalDetail.trim();
    }
  }
}

/**
 * Races an async network/SDK step against an explicit timeout so the mirror UI
 * can never hang silently forever without transitioning to an error state.
 */
export async function withZeroGStepTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  stageLabel: string,
  getContext?: () => string | null,
  onTimeout?: () => void,
): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timerId = setTimeout(() => {
          onTimeout?.();
          const ctx = getContext?.();
          const detail = `Step "${stageLabel}" timed out after ${timeoutMs}ms${
            ctx ? ` (${ctx})` : ''
          }`;
          const err = new ZeroGMirrorError(
            'The 0G backup mirror step took too long to respond. Your primary monument remains safely sealed.',
            detail,
          );
          console.error('[Quiet Monument · 0G Mirror]', err);
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

/**
 * Typed error thrown when the Keeper account lacks sufficient 0G balance
 * for the detached 0G Storage backup mirror upload.
 */
export class InsufficientZeroGBalanceError extends Error {
  readonly zeroGMode: Exclude<ZeroGMode, 'sandbox'>;
  readonly faucetUrl: string | null;
  readonly technicalDetail?: string;

  constructor(
    zeroGMode: Exclude<ZeroGMode, 'sandbox'> = 'galileo',
    technicalDetail?: string,
    options?: ErrorOptions,
  ) {
    const message =
      zeroGMode === 'galileo'
        ? 'Your Keeper account needs a small test 0G balance on 0G Galileo to store the backup mirror. Request test 0G funds from faucet.0g.ai and try again.'
        : 'Your Keeper account needs a small 0G balance on 0G Mainnet to store the backup mirror.';
    super(message, options);
    this.name = 'InsufficientZeroGBalanceError';
    this.zeroGMode = zeroGMode;
    this.faucetUrl = zeroGMode === 'galileo' ? ZEROG_GALILEO_FAUCET_URL : null;
    if (technicalDetail !== undefined && technicalDetail.trim().length > 0) {
      this.technicalDetail = technicalDetail.trim();
    }
  }
}

export interface ZeroGMerkleTreeLike {
  rootHash(): string | null;
}

export interface ZeroGBlobLike {
  merkleTree(): Promise<[ZeroGMerkleTreeLike | null, Error | null]>;
}

export type ZeroGUploadSdkResult =
  | { txHash: string; rootHash: string; txSeq: number }
  | { txHashes: string[]; rootHashes: string[]; txSeqs: number[] };

export interface ZeroGIndexerLike {
  upload(
    file: ZeroGBlobLike,
    blockchainRpc: string,
    signer: unknown,
    uploadOpts?: {
      submitter?: string;
      skipTx?: boolean;
      finalityRequired?: boolean;
      onProgress?: (message: string) => void;
    },
  ): Promise<[ZeroGUploadSdkResult, Error | null]>;
  /**
   * Present on the real SDK `Indexer`: `upload()` calls `this.newUploaderFromIndexerNodes(...)`,
   * so wrapping it on the instance lets us harden the exact `Uploader` the SDK uses.
   */
  newUploaderFromIndexerNodes?: (
    blockchainRpc: string,
    signer: never,
    expectedReplica: number,
    opts?: unknown,
  ) => Promise<[ZeroGSdkUploaderLike | null, Error | null]>;
}

export interface ZeroGSdkDeps {
  Blob: new (file: File) => ZeroGBlobLike;
  Indexer: new (url: string) => ZeroGIndexerLike;
  /** SDK `StorageNode` class, used to pin healthy replicas the SDK did not select itself. */
  StorageNode?: new (url: string) => { url: string };
  BrowserProvider: new (
    provider: unknown,
    network?: { chainId: number; name: string },
  ) => {
    getSigner(address?: string): Promise<unknown>;
  };
}

export interface ZeroGStorageAdapterOptions {
  zeroGMode?: Exclude<ZeroGMode, 'sandbox'>;
  chainId?: number;
  chainName?: string;
  rpcUrl?: string;
  indexerUrl?: string;
  maxPriorityFeeGwei?: number | null;
  networkStepTimeoutMs?: number;
  precheckTimeoutMs?: number;
  uploadTimeoutMs?: number;
  resumePollIntervalMs?: number;
  logEntryPollIntervalMs?: number;
  nodeProbeTimeoutMs?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  fetchFn?: typeof fetch;
  loadZeroGDeps?: () => Promise<ZeroGSdkDeps>;
}

/**
 * Sentinel thrown inside our scoped EIP-1193 provider wrapper if the 0G SDK attempts
 * a duplicate `eth_sendTransaction` while resuming an already-submitted `rootHash`.
 */
export class ZeroGDuplicateTxBlockedError extends Error {
  constructor(message = 'Skipped duplicate 0G Flow transaction while resuming existing rootHash.') {
    super(message);
    this.name = 'ZeroGDuplicateTxBlockedError';
  }
}

/**
 * Sentinel thrown when an in-flight 0G upload has been cancelled (e.g. after timeout)
 * so orphaned SDK background promises immediately stop polling and can never submit a tx.
 */
export class ZeroGUploadCancelledError extends Error {
  constructor(message = '0G Storage upload was cancelled after timeout or abort.') {
    super(message);
    this.name = 'ZeroGUploadCancelledError';
  }
}

/**
 * Wraps an EIP-1193 provider for a single 0G upload: applies optional EIP-1559 fee capping,
 * blocks duplicate `eth_sendTransaction` calls during `skipTx: true` resume retries, blocks
 * any background RPC/wallet calls after timeout/abort, and records the `txHash` as soon as
 * `eth_sendTransaction` resolves.
 */
export function createScopedZeroGUploadProvider(
  provider: Eip1193Provider,
  options: {
    cappedFees?: Pick<CappedZeroGFees, 'maxPriorityFeePerGas' | 'maxFeePerGas'> | null;
    blockSendTransaction?: boolean;
    signal?: AbortSignal;
    onTransactionSent?: (txHash: string) => void;
  },
): Eip1193Provider {
  const inner =
    options.cappedFees !== undefined && options.cappedFees !== null
      ? createZeroGFeeCappedProvider(provider, options.cappedFees)
      : provider;

  const wrapper: Eip1193Provider = {
    async request(args: Eip1193RequestArgs): Promise<unknown> {
      if (options.signal?.aborted === true) {
        throw new ZeroGUploadCancelledError();
      }
      if (args.method === 'eth_sendTransaction') {
        if (options.blockSendTransaction === true) {
          throw new ZeroGDuplicateTxBlockedError();
        }
        const result = await inner.request(args);
        if (typeof result === 'string' && result.startsWith('0x') && result.length > 2) {
          options.onTransactionSent?.(result);
        }
        return result;
      }
      return inner.request(args);
    },
  };

  if (typeof inner.on === 'function') {
    const origOn = inner.on.bind(inner);
    wrapper.on = (event, listener) => origOn(event, listener);
  }
  if (typeof inner.removeListener === 'function') {
    const origRemove = inner.removeListener.bind(inner);
    wrapper.removeListener = (event, listener) => origRemove(event, listener);
  }

  return wrapper;
}

function toHexWei(wei: bigint): `0x${string}` {
  return `0x${wei.toString(16)}`;
}

function parseBigIntQuantity(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') {
    return raw >= 0n ? raw : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw) && raw >= 0) {
    return BigInt(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (/^0x[0-9a-fA-F]+$/i.test(trimmed) || /^\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return null;
}

function isLegacyTxType(rawType: unknown): boolean {
  if (rawType === 0) return true;
  if (typeof rawType === 'string') {
    const normalized = rawType.trim().toLowerCase();
    return normalized === '0' || normalized === '0x0' || normalized === '0x00' || normalized === 'legacy';
  }
  return false;
}

/**
 * Wraps an EIP-1193 provider in a lightweight scoped proxy for a single 0G upload ONLY.
 * Clamps inflated oracle priority fees and legacy `gasPrice` values to EIP-1559 capped fees
 * across both `ethers` v6 and Privy (`toViemTransactionSerializable` + `prepareTransactionRequest`),
 * without mutating the underlying provider outside the upload.
 */
export function createZeroGFeeCappedProvider(
  provider: Eip1193Provider,
  cappedFees: Pick<CappedZeroGFees, 'maxPriorityFeePerGas' | 'maxFeePerGas'>,
): Eip1193Provider {
  const cappedPriority = cappedFees.maxPriorityFeePerGas;
  const cappedMaxFee =
    cappedFees.maxFeePerGas >= cappedPriority ? cappedFees.maxFeePerGas : cappedPriority;
  const cappedPriorityHex = toHexWei(cappedPriority);
  const cappedMaxFeeHex = toHexWei(cappedMaxFee);

  const clampTxRequest = (rawTx: Record<string, unknown>): Record<string, unknown> => {
    const tx: Record<string, unknown> = { ...rawTx };
    delete tx.gasPrice;
    if (isLegacyTxType(tx.type)) {
      delete tx.type;
    }

    const existingPriority = parseBigIntQuantity(tx.maxPriorityFeePerGas);
    const appliedPriority =
      existingPriority !== null && existingPriority <= cappedPriority
        ? existingPriority
        : cappedPriority;

    const existingMaxFee = parseBigIntQuantity(tx.maxFeePerGas);
    let appliedMaxFee =
      existingMaxFee !== null && existingMaxFee <= cappedMaxFee
        ? existingMaxFee
        : cappedMaxFee;
    if (appliedMaxFee < appliedPriority) {
      appliedMaxFee = appliedPriority;
    }

    tx.maxPriorityFeePerGas = toHexWei(appliedPriority);
    tx.maxFeePerGas = toHexWei(appliedMaxFee);
    return tx;
  };

  const proxy: Eip1193Provider = {
    async request(args: Eip1193RequestArgs): Promise<unknown> {
      if (args.method === 'eth_maxPriorityFeePerGas') {
        return cappedPriorityHex;
      }
      if (args.method === 'eth_gasPrice') {
        return cappedMaxFeeHex;
      }
      if (
        (args.method === 'eth_sendTransaction' || args.method === 'eth_estimateGas') &&
        Array.isArray(args.params) &&
        args.params.length > 0 &&
        typeof args.params[0] === 'object' &&
        args.params[0] !== null
      ) {
        const clampedTx = clampTxRequest(args.params[0] as Record<string, unknown>);
        return provider.request({
          ...args,
          params: [clampedTx, ...args.params.slice(1)],
        });
      }
      return provider.request(args);
    },
  };

  if (typeof provider.on === 'function') {
    const origOn = provider.on.bind(provider);
    proxy.on = (event, listener) => origOn(event, listener);
  }
  if (typeof provider.removeListener === 'function') {
    const origRemove = provider.removeListener.bind(provider);
    proxy.removeListener = (event, listener) => origRemove(event, listener);
  }

  return proxy;
}

// ---------------------------------------------------------------------------
// Shard-tolerant 0G log-entry confirmation
// ---------------------------------------------------------------------------
//
// ROOT CAUSE (0g-storage-ts-sdk 1.2.13, `lib.esm/transfer/Uploader.js` → `waitForLogEntry`):
//
//   while (true) {
//     await delay(1000);
//     let ok = true;
//     for (let client of this.nodes) {
//       ...
//       info = await client.getFileInfo(root, true);
//       if (info === null) { ... `Waiting for storage node to sync (height=${logSyncHeight})...`;
//                            ok = false; break; }
//     }
//     if (ok) break;
//   }
//
// `this.nodes` is the FIXED set returned by `Indexer.selectNodes(expectedReplica=1, 'min')`.
// On 0G Galileo every trusted node is `numShard: 2`, so the SDK always pins TWO nodes
// (the first `shardId: 0` node + the first `shardId: 1` node in indexer order). The loop
// demands a non-null `zgs_getFileInfo(root, true)` from EVERY pinned node in the SAME pass,
// restarts on the FIRST null, never re-selects nodes, never consults the other trusted
// replicas of the same shard, never falls back to `zgs_getFileInfoByTxSeq` (`useTxSeq` is
// hard-coded `false` with `txSeq = 0` because `submitLogEntryNoReceipt` never parses the
// receipt), and has NO deadline. A single lagging / misbehaving pinned node therefore stalls
// `indexer.upload()` forever even when `http://34.19.125.196:5678` (shard 0) already returns
// a valid `FileInfo`; the `height=` printed is the lagging node's, not the healthy one's.
//
// SECOND SDK PITFALL (`Uploader.uploadFile`): `if (!mergedOpts.skipTx || info === null)` —
// with the default `skipTx: false` the SDK submits (and charges) a NEW Flow tx even when
// `findExistingFileInfo` already found the root on-chain, which is how one root ended up
// paid as txSeq 165117, 165118, 165119 and 165120.

export interface ZeroGShardConfig {
  numShard: number;
  shardId: number;
}

export interface ZeroGShardedNodeInfo {
  url: string;
  config: ZeroGShardConfig;
}

export interface ZeroGFileInfo {
  tx: {
    seq: number;
    size?: number;
    startEntryIndex?: number;
    dataMerkleRoot?: string;
    [key: string]: unknown;
  };
  finalized: boolean;
  pruned: boolean;
  uploadedSegNum?: number;
  [key: string]: unknown;
}

/** Minimal structural view of the SDK `Uploader` instance created by `Indexer.upload`. */
export interface ZeroGSdkUploaderLike {
  nodes: Array<{ url: string; timeout?: number; retry?: number }>;
  findExistingFileInfo?: (rootHash: string) => Promise<unknown>;
  submitLogEntryNoReceipt?: (
    submission: unknown,
    opts?: unknown,
  ) => Promise<[string, Error | null]>;
  uploadTask?: (
    file: unknown,
    tree: unknown,
    uploadTask: unknown,
    retryOpts?: unknown,
  ) => Promise<number | Error>;
  waitForLogEntry(
    root: string,
    finalityRequired: boolean,
    txSeq: number,
    useTxSeq: boolean,
    onProgress?: (message: string) => void,
  ): Promise<unknown>;
}

export type ZeroGNodeRpc = (
  url: string,
  method: string,
  params: readonly unknown[],
  signal?: AbortSignal,
) => Promise<unknown>;

export interface ShardTolerantUploaderOptions {
  /** JSON-RPC call against a storage node; resolve `undefined` on transport/RPC failure. */
  rpc: ZeroGNodeRpc;
  /** Loads the indexer's trusted sharded nodes (`indexer_getShardedNodes().trusted`). */
  loadTrustedNodes: () => Promise<ZeroGShardedNodeInfo[]>;
  /** Builds an SDK `StorageNode` client for a URL that the SDK did not pin itself. */
  createStorageNode?: ((url: string) => { url: string }) | null;
  /** Healthy covering set already known before upload (e.g. from the on-chain pre-check). */
  preferredCover?: readonly ZeroGShardedNodeInfo[] | null;
  /** Optional cancellation signal so timed-out uploads stop polling and never submit late txs. */
  signal?: AbortSignal;
  deadlineMs: number;
  pollIntervalMs: number;
  sleep?: (ms: number) => Promise<void>;
}

function normalizeNodeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function coerceSafeInteger(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  if (typeof raw === 'bigint' && raw >= 0n && raw <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(raw);
  }
  return null;
}

/**
 * Validates a raw `zgs_getFileInfo` / `zgs_getFileInfoByTxSeq` result. Returns `null` for
 * `null`, malformed payloads, pruned entries, or a `dataMerkleRoot` that does not match
 * `expectedRoot` (case-insensitive), and coerces `tx.seq` / `tx.size` / `tx.startEntryIndex`
 * to safe integers so the SDK's `SegmentRange` / `uploadSegmentsByTxSeq` maths stays exact.
 */
export function parseZeroGFileInfo(raw: unknown, expectedRoot?: string): ZeroGFileInfo | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const tx = record.tx;
  if (typeof tx !== 'object' || tx === null) {
    return null;
  }
  const txRecord = tx as Record<string, unknown>;
  const seq = coerceSafeInteger(txRecord.seq);
  if (seq === null) {
    return null;
  }
  const dataRoot = txRecord.dataMerkleRoot;
  if (
    expectedRoot !== undefined &&
    typeof dataRoot === 'string' &&
    dataRoot.trim().toLowerCase() !== expectedRoot.trim().toLowerCase()
  ) {
    return null;
  }
  if (record.pruned === true) {
    return null;
  }
  const normalizedTx: ZeroGFileInfo['tx'] = { ...txRecord, seq };
  const size = coerceSafeInteger(txRecord.size);
  if (size !== null) normalizedTx.size = size;
  const startEntryIndex = coerceSafeInteger(txRecord.startEntryIndex);
  if (startEntryIndex !== null) normalizedTx.startEntryIndex = startEntryIndex;
  const uploadedSegNum = coerceSafeInteger(record.uploadedSegNum);
  return {
    ...record,
    tx: normalizedTx,
    finalized: record.finalized === true,
    pruned: false,
    ...(uploadedSegNum !== null ? { uploadedSegNum } : {}),
  };
}

function isValidShardConfig(config: unknown): config is ZeroGShardConfig {
  if (typeof config !== 'object' || config === null) return false;
  const { numShard, shardId } = config as { numShard?: unknown; shardId?: unknown };
  return (
    typeof numShard === 'number' &&
    typeof shardId === 'number' &&
    Number.isInteger(numShard) &&
    Number.isInteger(shardId) &&
    numShard > 0 &&
    (numShard & (numShard - 1)) === 0 &&
    shardId >= 0 &&
    shardId < numShard
  );
}

/** Parses `indexer_getShardedNodes` (either the full result or its `trusted` array). */
export function parseZeroGShardedNodes(raw: unknown): ZeroGShardedNodeInfo[] {
  const list =
    Array.isArray(raw)
      ? raw
      : typeof raw === 'object' && raw !== null && Array.isArray((raw as { trusted?: unknown }).trusted)
        ? ((raw as { trusted: unknown[] }).trusted)
        : [];
  const seen = new Set<string>();
  const out: ZeroGShardedNodeInfo[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const { url, config } = item as { url?: unknown; config?: unknown };
    if (typeof url !== 'string' || url.trim().length === 0 || !isValidShardConfig(config)) continue;
    const key = normalizeNodeUrl(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: url.trim(), config: { numShard: config.numShard, shardId: config.shardId } });
  }
  return out;
}

/**
 * Picks a minimal set of nodes whose shards together cover every segment (one full replica),
 * preserving the caller's order among nodes with the same `numShard` so preferred nodes win.
 * Returns `null` when the candidates cannot cover all shards.
 */
export function selectZeroGShardCover<T extends { config: ZeroGShardConfig }>(
  nodes: readonly T[],
): T[] | null {
  const valid = nodes.filter((n) => isValidShardConfig(n.config));
  if (valid.length === 0) {
    return null;
  }
  const modulus = valid.reduce((max, n) => Math.max(max, n.config.numShard), 1);
  const ordered = valid
    .map((node, index) => ({ node, index }))
    .sort((a, b) => a.node.config.numShard - b.node.config.numShard || a.index - b.index)
    .map((entry) => entry.node);
  const covered = new Array<boolean>(modulus).fill(false);
  let remaining = modulus;
  const chosen: T[] = [];
  for (const node of ordered) {
    let addsCoverage = false;
    for (let r = node.config.shardId; r < modulus; r += node.config.numShard) {
      if (!covered[r]) {
        covered[r] = true;
        remaining -= 1;
        addsCoverage = true;
      }
    }
    if (addsCoverage) {
      chosen.push(node);
    }
    if (remaining === 0) {
      return chosen;
    }
  }
  return null;
}

function abortableSleep(
  ms: number,
  signal?: AbortSignal,
  customSleep?: (ms: number) => Promise<void>,
): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(new ZeroGUploadCancelledError());
  }
  if (customSleep !== undefined && signal === undefined) {
    return customSleep(ms);
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timerId !== undefined) clearTimeout(timerId);
      reject(new ZeroGUploadCancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (customSleep !== undefined) {
      void customSleep(ms).then(
        () => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        (err) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
      return;
    }
    timerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

/**
 * Replaces the SDK's unbounded, all-pinned-nodes `waitForLogEntry` (and serial
 * `findExistingFileInfo`) on ONE `Uploader` instance (never touching `node_modules`).
 * The replacement probes every trusted node in parallel with `Promise.allSettled`,
 * confirms the log entry as soon as ANY complete shard-covering set reports a valid
 * non-pruned `FileInfo`, re-points `uploader.nodes` at that healthy covering set,
 * honors `options.signal` cancellation, and fails cleanly at `deadlineMs`.
 */
export function hardenZeroGSdkUploader(
  uploader: ZeroGSdkUploaderLike,
  options: ShardTolerantUploaderOptions,
): void {
  const assertNotAborted = (): void => {
    if (options.signal?.aborted === true) {
      throw new ZeroGUploadCancelledError();
    }
  };

  const clientsByUrl = new Map<string, { url: string; timeout?: number; retry?: number }>();
  for (const node of uploader.nodes) {
    clientsByUrl.set(normalizeNodeUrl(node.url), node);
  }

  const swapNodes = (cover: readonly ZeroGShardedNodeInfo[]): boolean => {
    const next: Array<{ url: string; timeout?: number; retry?: number }> = [];
    for (const target of cover) {
      const key = normalizeNodeUrl(target.url);
      let client = clientsByUrl.get(key);
      if (client === undefined && typeof options.createStorageNode === 'function') {
        client = options.createStorageNode(target.url);
        clientsByUrl.set(key, client);
      }
      if (client === undefined) {
        return false;
      }
      next.push(client);
    }
    uploader.nodes = next;
    return true;
  };

  if (options.preferredCover !== undefined && options.preferredCover !== null) {
    if (options.preferredCover.length > 0 && swapNodes(options.preferredCover)) {
      logZeroGStep('6a. pinned healthy 0G storage nodes', {
        nodes: options.preferredCover.map((n) => n.url),
      });
    }
  }

  let trustedCache: ZeroGShardedNodeInfo[] = [];
  const resolveCandidates = async (): Promise<ZeroGShardedNodeInfo[]> => {
    assertNotAborted();
    if (trustedCache.length === 0) {
      try {
        trustedCache = await options.loadTrustedNodes();
      } catch {
        trustedCache = [];
      }
    }
    const fromTrusted = [...trustedCache];
    const known = new Set(fromTrusted.map((n) => normalizeNodeUrl(n.url)));
    // Pinned nodes the indexer no longer lists: recover their shard config in parallel.
    const missingPinned = uploader.nodes.filter((p) => !known.has(normalizeNodeUrl(p.url)));
    if (missingPinned.length > 0) {
      const settled = await Promise.allSettled(
        missingPinned.map(async (pinned) => ({
          url: pinned.url,
          config: await options.rpc(pinned.url, 'zgs_getShardConfig', [], options.signal),
        })),
      );
      for (const entry of settled) {
        if (entry.status === 'fulfilled' && isValidShardConfig(entry.value.config)) {
          const key = normalizeNodeUrl(entry.value.url);
          if (!known.has(key)) {
            fromTrusted.push({ url: entry.value.url, config: entry.value.config });
            known.add(key);
          }
        }
      }
    }
    return fromTrusted;
  };

  const probeCandidates = async (
    root: string,
    txSeq: number,
    useTxSeq: boolean,
  ): Promise<Array<{ node: ZeroGShardedNodeInfo; info: ZeroGFileInfo | null }>> => {
    const candidates = await resolveCandidates();
    const pinnedKeys = new Set(uploader.nodes.map((n) => normalizeNodeUrl(n.url)));
    const ordered = [
      ...candidates.filter((n) => pinnedKeys.has(normalizeNodeUrl(n.url))),
      ...candidates.filter((n) => !pinnedKeys.has(normalizeNodeUrl(n.url))),
    ];
    const settled = await Promise.allSettled(
      ordered.map(async (node) => {
        let info = parseZeroGFileInfo(
          await options.rpc(node.url, 'zgs_getFileInfo', [root, true], options.signal),
          root,
        );
        if (info === null && useTxSeq && txSeq > 0) {
          info = parseZeroGFileInfo(
            await options.rpc(node.url, 'zgs_getFileInfoByTxSeq', [txSeq], options.signal),
            root,
          );
        }
        return { node, info };
      }),
    );
    return ordered.map((node, idx) => {
      const res = settled[idx];
      return res !== undefined && res.status === 'fulfilled' ? res.value : { node, info: null };
    });
  };

  if (typeof uploader.findExistingFileInfo === 'function') {
    uploader.findExistingFileInfo = async (rootHash: string) => {
      assertNotAborted();
      const probes = await probeCandidates(rootHash, 0, false);
      assertNotAborted();
      const ready = probes.filter(
        (p): p is { node: ZeroGShardedNodeInfo; info: ZeroGFileInfo } => p.info !== null,
      );
      if (ready.length === 0) {
        return null;
      }
      const cover = selectZeroGShardCover(ready.map((p) => p.node));
      if (cover !== null && cover.length > 0 && swapNodes(cover)) {
        const chosen = ready.find((p) => p.node === cover[0]);
        if (chosen !== undefined) {
          return chosen.info;
        }
      }
      return ready[0]?.info ?? null;
    };
  }

  if (typeof uploader.submitLogEntryNoReceipt === 'function') {
    const origSubmit = uploader.submitLogEntryNoReceipt.bind(uploader);
    uploader.submitLogEntryNoReceipt = async (submission, opts) => {
      if (options.signal?.aborted === true) {
        return ['', new ZeroGUploadCancelledError()];
      }
      return origSubmit(submission, opts);
    };
  }

  if (typeof uploader.uploadTask === 'function') {
    const origUploadTask = uploader.uploadTask.bind(uploader);
    uploader.uploadTask = async (file, tree, uploadTask, retryOpts) => {
      if (options.signal?.aborted === true) {
        return new ZeroGUploadCancelledError();
      }
      return origUploadTask(file, tree, uploadTask, retryOpts);
    };
  }

  uploader.waitForLogEntry = async (root, finalityRequired, txSeq, useTxSeq, onProgress) => {
    logZeroGStep('6b. shard-tolerant waitForLogEntry', {
      root,
      finalityRequired,
      pinned: uploader.nodes.map((n) => n.url),
    });
    while (true) {
      assertNotAborted();
      const probes = await probeCandidates(root, txSeq, useTxSeq);
      assertNotAborted();

      const ready = probes.filter(
        (p): p is { node: ZeroGShardedNodeInfo; info: ZeroGFileInfo } =>
          p.info !== null && (!finalityRequired || p.info.finalized),
      );
      const cover = selectZeroGShardCover(ready.map((p) => p.node));
      if (cover !== null && cover.length > 0 && swapNodes(cover)) {
        const first = ready.find((p) => p.node === cover[0]);
        if (first !== undefined) {
          logZeroGStep('6b. shard-tolerant waitForLogEntry', {
            status: 'confirmed',
            txSeq: first.info.tx.seq,
            nodes: cover.map((n) => n.url),
          });
          return first.info;
        }
      }

      const someAvailable = probes.some((p) => p.info !== null);
      const remainingMs = options.deadlineMs - Date.now();
      if (remainingMs <= 0) {
        const perNode = probes
          .map((p) =>
            `${p.node.url}[${p.node.config.shardId}/${p.node.config.numShard}]=${
              p.info === null ? 'null' : `seq:${p.info.tx.seq},finalized:${p.info.finalized}`
            }`,
          )
          .join(', ');
        throw new ZeroGMirrorError(
          finalityRequired && someAvailable
            ? 'The 0G storage network has not finalized the backup copy yet. Your primary monument remains safely sealed.'
            : 'The 0G storage nodes have not confirmed the backup submission yet. Your primary monument remains safely sealed; retry shortly and no extra 0G fee will be charged.',
          `shard-tolerant waitForLogEntry deadline reached for root=${root} (finalityRequired=${String(
            finalityRequired,
          )}): ${perNode.length > 0 ? perNode : 'no trusted storage nodes reachable'}`,
        );
      }

      let message = 'Waiting for storage node to sync...';
      if (finalityRequired && someAvailable) {
        message = 'Waiting for finality confirmation...';
      } else {
        const lagging = probes.find((p) => p.info === null);
        if (lagging !== undefined) {
          const status = await options
            .rpc(lagging.node.url, 'zgs_getStatus', [], options.signal)
            .catch(() => undefined);
          const height =
            typeof status === 'object' && status !== null
              ? coerceSafeInteger((status as { logSyncHeight?: unknown }).logSyncHeight)
              : null;
          if (height !== null) {
            message = `Waiting for storage node to sync (height=${height})...`;
          }
        }
      }
      assertNotAborted();
      onProgress?.(message);
      await abortableSleep(
        Math.max(1, Math.min(options.pollIntervalMs, options.deadlineMs - Date.now())),
        options.signal,
        options.sleep,
      );
    }
  };
}

// ---------------------------------------------------------------------------
// Self-verified Keccak-256 0G Merkle tree & Blob (immune to js-sha3 prebundle corruption)
// ---------------------------------------------------------------------------
//
// ROOT CAUSE OF BROWSER MERKLE ROOT MISMATCH (`0xcb842a81...` vs `0x279aaaf2...`):
// `@0gfoundation/0g-storage-ts-sdk/browser` (`dist/zgstorage.esm.js`) embeds an internal copy of
// `js-sha3` (`keccak256$1`) used exclusively by `LeafNode`, `Proof`, `MerkleTree`, and
// `AbstractFile.segmentRoot`. In Vite's cached dev prebundle
// (`.vite/deps/@0gfoundation_0g-storage-ts-sdk_browser.js:3445`), the Keccak-f[1600] rho rotation
// `b21 = (s[3] << 1) | (s[2] >>> 31)` was corrupted to `b21 = s[3] <= 1 | s[2] >>> 31`. That made
// `file.createSubmission()` emit corrupted subtree roots `[n0, n1]`, which the Solidity Flow
// contract folded with true EVM `keccak256(n0 || n1)` into `0x279aaaf2...` while `file.merkleTree()`
// folded them with corrupted `js-sha3` into `0xcb842a81...`.
//
// `VerifiedZeroGMerkleTree` and `VerifiedZeroGBlob` implement the exact 0G Storage chunk/segment
// tree, proofs, and Flow `Submission` nodes using self-tested `viem.keccak256`, guaranteeing that
// `tree.rootHash()`, `computeZeroGSubmissionRoot(submission.data.nodes)`, and `tree.proofAt(i)`
// always match the on-chain Flow contract and `0g-storage-node` proof verifier for every file size.

export const ZEROG_CHUNK_SIZE = 256;
export const ZEROG_SEGMENT_MAX_CHUNKS = 1024;
export const ZEROG_SEGMENT_SIZE = ZEROG_CHUNK_SIZE * ZEROG_SEGMENT_MAX_CHUNKS;
export const ZEROG_EMPTY_CHUNK_HASH =
  '0xd397b3b043d87fcd6fad1291ff0bfd16401c274896d8c63a923727f077b8e0b5' as const;
const ZEROG_ZERO_HASH =
  '0x0000000000000000000000000000000000000000000000000000000000000000' as const;
const ZEROG_ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
const GALILEO_TEST_VECTOR_N0 =
  '0x1f04e11e90a56510dea62ca025bcaf2bde80d3f2d9e70f9168ce5db593949973' as const;
const GALILEO_TEST_VECTOR_N1 =
  '0xa08ae2ceffa3e16baaa8a97b4665450db2043c1996f10116dc3f0074b45c419b' as const;
const GALILEO_TEST_VECTOR_ROOT =
  '0x279aaaf2ce02b10cbe585f6a07ceb4ed1a3e63ae50ddae2bd38ef774b73afa8b' as const;

let keccakSelfTested = false;

function writeHex32Into(hex: string, out: Uint8Array, byteOffset: number): void {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length !== 64) {
    throw new Error(`Expected 32-byte hex digest, got length ${clean.length}`);
  }
  for (let i = 0; i < 32; i += 1) {
    const hi = clean.charCodeAt(i * 2);
    const lo = clean.charCodeAt(i * 2 + 1);
    const hn = hi <= 57 ? hi - 48 : (hi & ~32) - 55;
    const ln = lo <= 57 ? lo - 48 : (lo & ~32) - 55;
    out[byteOffset + i] = (hn << 4) | ln;
  }
}

const PAIR_SCRATCH = new Uint8Array(64);

function keccak256PairHex(leftHex: string, rightHex: string): `0x${string}` {
  writeHex32Into(leftHex, PAIR_SCRATCH, 0);
  writeHex32Into(rightHex, PAIR_SCRATCH, 32);
  return keccak256(PAIR_SCRATCH);
}

/**
 * Computes the exact on-chain 0G Flow `Submission.root()` digest by folding `submission.data.nodes`
 * from smallest subtree (rightmost) to largest subtree (leftmost) with standard `keccak256`.
 */
export function computeZeroGSubmissionRoot(
  nodes: readonly { root: string; height?: number | bigint }[],
): `0x${string}` {
  if (nodes.length === 0) {
    throw new Error('0G submission has no Merkle nodes');
  }
  let digest = nodes[nodes.length - 1]!.root.toLowerCase() as `0x${string}`;
  for (let i = nodes.length - 2; i >= 0; i -= 1) {
    digest = keccak256PairHex(nodes[i]!.root, digest);
  }
  return digest;
}

export function assertVerifiedZeroGKeccak(): void {
  if (keccakSelfTested) {
    return;
  }
  const emptyDigest = keccak256(new Uint8Array(ZEROG_CHUNK_SIZE));
  const vectorDigest = keccak256PairHex(GALILEO_TEST_VECTOR_N0, GALILEO_TEST_VECTOR_N1);
  if (emptyDigest !== ZEROG_EMPTY_CHUNK_HASH || vectorDigest !== GALILEO_TEST_VECTOR_ROOT) {
    throw new Error(
      `Keccak-256 self-test failed (empty=${emptyDigest}, vector=${vectorDigest})`,
    );
  }
  keccakSelfTested = true;
}

function zeroGNumSplits(total: number, unit: number): number {
  if (total <= 0) return 0;
  return Math.floor((total - 1) / unit) + 1;
}

function zeroGNextPow2(input: number): number {
  if (input <= 1) return 1;
  if (input > 0x7fffffff) {
    return 2 ** Math.ceil(Math.log2(input));
  }
  let x = input - 1;
  x |= x >> 16;
  x |= x >> 8;
  x |= x >> 4;
  x |= x >> 2;
  x |= x >> 1;
  return x + 1;
}

export function computeZeroGPaddedChunks(chunks: number): [number, number] {
  const chunksNextPow2 = zeroGNextPow2(chunks);
  if (chunksNextPow2 === chunks) {
    return [chunksNextPow2, chunksNextPow2];
  }
  const minChunk = chunksNextPow2 >= 16 ? Math.floor(chunksNextPow2 / 16) : 1;
  const paddedChunks = zeroGNumSplits(chunks, minChunk) * minChunk;
  return [paddedChunks, chunksNextPow2];
}

function zeroGIteratorPaddedSize(dataSize: number, flowPadding: boolean): number {
  const chunks = zeroGNumSplits(dataSize, ZEROG_CHUNK_SIZE);
  if (flowPadding) {
    const [paddedChunks] = computeZeroGPaddedChunks(chunks);
    return paddedChunks * ZEROG_CHUNK_SIZE;
  }
  return chunks * ZEROG_CHUNK_SIZE;
}

interface VerifiedTreeNode {
  hash: `0x${string}`;
  parent: VerifiedTreeNode | null;
  left: VerifiedTreeNode | null;
  right: VerifiedTreeNode | null;
}

/**
 * JSON-RPC-compatible 0G `SegmentWithProof.proof` (`{ lemma, path }`) with full
 * `0g-storage-node` proof validation (`validateHash`).
 */
export class VerifiedZeroGMerkleProof {
  lemma: string[];
  path: boolean[];

  constructor(lemma: string[] = [], path: boolean[] = []) {
    this.lemma = lemma;
    this.path = path;
  }

  validateHash(
    rootHash: string,
    contentHash: string,
    position: number,
    numLeafNodes: number,
  ): string | null {
    const numSiblings = this.path.length;
    if (numSiblings === 0) {
      if (this.lemma.length !== 1) return 'invalid merkle proof format';
    } else if (numSiblings + 2 !== this.lemma.length) {
      return 'invalid merkle proof format';
    }
    if (contentHash.toLowerCase() !== this.lemma[0]?.toLowerCase()) {
      return 'merkle proof content mismatch';
    }
    if (
      this.lemma.length > 1 &&
      rootHash.toLowerCase() !== this.lemma[this.lemma.length - 1]?.toLowerCase()
    ) {
      return 'merkle proof root mismatch';
    }
    let calculatedPos = 0;
    let remaining = numLeafNodes;
    for (let i = this.path.length - 1; i >= 0; i -= 1) {
      const leftSideDepth = Math.ceil(Math.log2(remaining));
      const leftSideLeaves = 2 ** leftSideDepth / 2;
      if (this.path[i] === true) {
        remaining = leftSideLeaves;
      } else {
        calculatedPos += leftSideLeaves;
        remaining -= leftSideLeaves;
      }
    }
    if (calculatedPos !== position) {
      return 'merkle proof position mismatch';
    }
    let acc = this.lemma[0]!.toLowerCase() as `0x${string}`;
    for (let i = 0; i < this.path.length; i += 1) {
      const sibling = this.lemma[i + 1]!;
      acc = this.path[i] === true ? keccak256PairHex(acc, sibling) : keccak256PairHex(sibling, acc);
    }
    if (acc.toLowerCase() !== this.lemma[this.lemma.length - 1]?.toLowerCase()) {
      return 'failed to validate merkle proof';
    }
    return null;
  }
}

export class VerifiedZeroGMerkleTree implements ZeroGMerkleTreeLike {
  root: VerifiedTreeNode | null = null;
  leaves: VerifiedTreeNode[] = [];

  constructor() {
    assertVerifiedZeroGKeccak();
  }

  rootHash(): string | null {
    return this.root !== null ? this.root.hash : null;
  }

  addLeaf(chunkContent: Uint8Array): void {
    this.leaves.push({
      hash: keccak256(chunkContent),
      parent: null,
      left: null,
      right: null,
    });
  }

  addLeafByHash(leafHash: string): void {
    this.leaves.push({
      hash: leafHash.toLowerCase() as `0x${string}`,
      parent: null,
      left: null,
      right: null,
    });
  }

  build(): this | null {
    const n = this.leaves.length;
    if (n === 0) {
      return null;
    }
    const queue: VerifiedTreeNode[] = [];
    for (let i = 0; i < n; i += 2) {
      if (i === n - 1) {
        queue.push(this.leaves[i]!);
        continue;
      }
      const left = this.leaves[i]!;
      const right = this.leaves[i + 1]!;
      const parent: VerifiedTreeNode = {
        hash: keccak256PairHex(left.hash, right.hash),
        parent: null,
        left,
        right,
      };
      left.parent = parent;
      right.parent = parent;
      queue.push(parent);
    }
    while (queue.length > 1) {
      const levelLen = queue.length;
      const pairs = Math.floor(levelLen / 2);
      for (let i = 0; i < pairs; i += 1) {
        const left = queue.shift()!;
        const right = queue.shift()!;
        const parent: VerifiedTreeNode = {
          hash: keccak256PairHex(left.hash, right.hash),
          parent: null,
          left,
          right,
        };
        left.parent = parent;
        right.parent = parent;
        queue.push(parent);
      }
      if (levelLen % 2 === 1) {
        queue.push(queue.shift()!);
      }
    }
    this.root = queue[0] ?? null;
    return this;
  }

  proofAt(index: number): VerifiedZeroGMerkleProof {
    if (index < 0 || index >= this.leaves.length || this.root === null) {
      throw new Error('Index out of range');
    }
    const rootDigest = this.root.hash;
    if (this.leaves.length === 1) {
      return new VerifiedZeroGMerkleProof([rootDigest], []);
    }
    const lemma: string[] = [this.leaves[index]!.hash];
    const path: boolean[] = [];
    let current: VerifiedTreeNode | null = this.leaves[index]!;
    while (current !== null && current !== this.root) {
      const parentNode: VerifiedTreeNode | null = current.parent;
      if (parentNode === null) {
        throw new Error('Broken Merkle tree parent pointer');
      }
      if (parentNode.left === current) {
        lemma.push(parentNode.right!.hash);
        path.push(true);
      } else {
        lemma.push(parentNode.left!.hash);
        path.push(false);
      }
      current = parentNode;
    }
    lemma.push(rootDigest);
    return new VerifiedZeroGMerkleProof(lemma, path);
  }
}

export interface ZeroGSubmissionNode {
  root: `0x${string}`;
  height: number;
}

export interface ZeroGSubmission {
  data: {
    length: number;
    tags: string;
    nodes: ZeroGSubmissionNode[];
  };
  submitter: string;
}

/**
 * Drop-in replacement for the 0G SDK browser `Blob` (`AbstractFile`) using self-verified
 * `keccak256`. Eliminates the corrupted `js-sha3` prebundle mismatch while remaining 100%
 * compatible with `Indexer.upload` and `Uploader` (`merkleTree`, `createSubmission`,
 * `iterateWithOffsetAndBatch`, `split`, `proofAt`).
 */
export class VerifiedZeroGBlob implements ZeroGBlobLike {
  private readonly rawBytes: Uint8Array | null;
  private readonly rawBlob: globalThis.Blob | null;
  private readonly offset_: number;
  private readonly size_: number;
  private readonly paddedSize_: number;
  private cachedTreePromise: Promise<VerifiedZeroGMerkleTree> | null = null;
  lastCreateSubmissionError: Error | null = null;

  constructor(
    source: Uint8Array | File | globalThis.Blob,
    offset = 0,
    size?: number,
    paddedSize?: number,
  ) {
    assertVerifiedZeroGKeccak();
    if (source instanceof Uint8Array) {
      this.rawBytes = source;
      this.rawBlob = null;
      this.offset_ = offset;
      this.size_ = size ?? source.byteLength - offset;
    } else {
      this.rawBytes = null;
      this.rawBlob = source;
      this.offset_ = offset;
      this.size_ = size ?? source.size - offset;
    }
    this.paddedSize_ = paddedSize ?? zeroGIteratorPaddedSize(this.size_, true);
  }

  static segmentRoot(segment: Uint8Array, emptyChunksPadded = 0): `0x${string}` {
    const tree = new VerifiedZeroGMerkleTree();
    for (let offset = 0; offset < segment.byteLength; offset += ZEROG_CHUNK_SIZE) {
      const end = Math.min(offset + ZEROG_CHUNK_SIZE, segment.byteLength);
      if (end - offset === ZEROG_CHUNK_SIZE) {
        tree.addLeaf(segment.subarray(offset, end));
      } else {
        const padded = new Uint8Array(ZEROG_CHUNK_SIZE);
        padded.set(segment.subarray(offset, end), 0);
        tree.addLeaf(padded);
      }
    }
    for (let i = 0; i < emptyChunksPadded; i += 1) {
      tree.addLeafByHash(ZEROG_EMPTY_CHUNK_HASH);
    }
    tree.build();
    return (tree.rootHash() as `0x${string}` | null) ?? ZEROG_ZERO_HASH;
  }

  size(): number {
    return this.size_;
  }

  paddedSize(): number {
    return this.paddedSize_;
  }

  numChunks(): number {
    return zeroGNumSplits(this.size_, ZEROG_CHUNK_SIZE);
  }

  numSegments(): number {
    return zeroGNumSplits(this.size_, ZEROG_SEGMENT_SIZE);
  }

  numSegmentsPadded(): number {
    return zeroGNumSplits(this.paddedSize_, ZEROG_SEGMENT_SIZE);
  }

  createFragment(offset: number, size: number, paddedSize: number): VerifiedZeroGBlob {
    const source = this.rawBytes ?? this.rawBlob!;
    return new VerifiedZeroGBlob(source, offset, size, paddedSize);
  }

  split(fragmentSize: number): VerifiedZeroGBlob[] {
    const fragments: VerifiedZeroGBlob[] = [];
    for (let rel = 0; rel < this.size_; rel += fragmentSize) {
      const fragSize = Math.min(this.size_ - rel, fragmentSize);
      const fragPadded = zeroGIteratorPaddedSize(fragSize, true);
      fragments.push(this.createFragment(this.offset_ + rel, fragSize, fragPadded));
    }
    return fragments;
  }

  async readFromFile(
    start: number,
    end: number,
  ): Promise<{ bytesRead: number; buffer: Uint8Array }> {
    if (start < 0 || start >= this.size_ || start >= end) {
      throw new Error('invalid start offset');
    }
    const clampedEnd = Math.min(end, this.size_);
    const sliceStart = this.offset_ + start;
    const sliceEnd = this.offset_ + clampedEnd;
    if (this.rawBytes !== null) {
      const view = this.rawBytes.subarray(sliceStart, sliceEnd);
      return { bytesRead: view.byteLength, buffer: view };
    }
    const ab = await this.rawBlob!.slice(sliceStart, sliceEnd).arrayBuffer();
    const buf = new Uint8Array(ab);
    return { bytesRead: buf.byteLength, buffer: buf };
  }

  iterateWithOffsetAndBatch(
    offset: number,
    batch: number,
    flowPadding: boolean,
  ): {
    next(): Promise<[boolean, Error | null]>;
    current(): Uint8Array;
  } {
    if (batch <= 0 || batch % ZEROG_CHUNK_SIZE !== 0) {
      throw new Error('batch size should align with chunk size');
    }
    const paddedSize = zeroGIteratorPaddedSize(this.size_, flowPadding);
    const fileSize = this.size_;
    const buf = new Uint8Array(batch);
    let cursor = offset;
    let bufSize = 0;
    return {
      next: async (): Promise<[boolean, Error | null]> => {
        if (cursor < 0 || cursor >= paddedSize) {
          return [false, null];
        }
        const expectedBufSize = Math.min(batch, paddedSize - cursor);
        buf.fill(0, 0, expectedBufSize);
        if (cursor < fileSize) {
          const { bytesRead, buffer } = await this.readFromFile(cursor, cursor + batch);
          if (bytesRead > expectedBufSize) {
            return [false, new Error('load more data from file than expected')];
          }
          buf.set(buffer.subarray(0, bytesRead), 0);
        }
        bufSize = expectedBufSize;
        cursor += expectedBufSize;
        return [true, null];
      },
      current: (): Uint8Array => buf.subarray(0, bufSize),
    };
  }

  private async buildVerifiedTree(): Promise<VerifiedZeroGMerkleTree> {
    if (this.size_ <= 0) {
      throw new Error('Cannot build 0G Merkle tree for empty archive');
    }
    const iter = this.iterateWithOffsetAndBatch(0, ZEROG_SEGMENT_SIZE, true);
    const tree = new VerifiedZeroGMerkleTree();
    while (true) {
      const [ok, err] = await iter.next();
      if (err !== null) {
        throw err;
      }
      if (!ok) {
        break;
      }
      const current = iter.current();
      const segRoot = VerifiedZeroGBlob.segmentRoot(current);
      tree.addLeafByHash(segRoot);
    }
    if (tree.build() === null || tree.rootHash() === null) {
      throw new Error('Failed to build 0G segment Merkle tree');
    }
    return tree;
  }

  async merkleTree(): Promise<[VerifiedZeroGMerkleTree | null, Error | null]> {
    try {
      if (this.cachedTreePromise === null) {
        this.cachedTreePromise = this.buildVerifiedTree();
      }
      const tree = await this.cachedTreePromise;
      return [tree, null];
    } catch (err) {
      this.cachedTreePromise = null;
      return [null, err instanceof Error ? err : new Error(String(err))];
    }
  }

  splitNodes(): number[] {
    const nodes: number[] = [];
    const [initialPadded, chunksNextPow2] = computeZeroGPaddedChunks(this.numChunks());
    let paddedChunks = initialPadded;
    let nextChunkSize = chunksNextPow2;
    while (paddedChunks > 0) {
      if (paddedChunks >= nextChunkSize) {
        paddedChunks -= nextChunkSize;
        nodes.push(nextChunkSize);
      }
      nextChunkSize /= 2;
    }
    return nodes;
  }

  async createNode(
    offset: number,
    chunks: number,
  ): Promise<[ZeroGSubmissionNode | null, Error | null]> {
    const batch = chunks > ZEROG_SEGMENT_MAX_CHUNKS ? ZEROG_SEGMENT_MAX_CHUNKS : chunks;
    return this.createSegmentNode(
      offset,
      ZEROG_CHUNK_SIZE * batch,
      ZEROG_CHUNK_SIZE * chunks,
    );
  }

  async createSegmentNode(
    offset: number,
    batch: number,
    size: number,
  ): Promise<[ZeroGSubmissionNode | null, Error | null]> {
    const iter = this.iterateWithOffsetAndBatch(offset, batch, true);
    const tree = new VerifiedZeroGMerkleTree();
    for (let i = 0; i < size; ) {
      const [ok, err] = await iter.next();
      if (err !== null) {
        return [null, err];
      }
      if (!ok) {
        break;
      }
      const current = iter.current();
      const segRoot = VerifiedZeroGBlob.segmentRoot(current);
      tree.addLeafByHash(segRoot);
      i += current.byteLength;
    }
    if (tree.build() === null || tree.rootHash() === null) {
      return [null, new Error(`Failed to build submission subtree at offset=${offset} size=${size}`)];
    }
    const numChunks = size / ZEROG_CHUNK_SIZE;
    return [
      {
        root: tree.rootHash() as `0x${string}`,
        height: Math.log2(numChunks),
      },
      null,
    ];
  }

  private failCreateSubmission(err: Error): [null, Error] {
    this.lastCreateSubmissionError = err;
    console.error('[Quiet Monument · 0G] VerifiedZeroGBlob.createSubmission failed:', err);
    return [null, err];
  }

  async createSubmission(
    tags: string,
    submitter: string = ZEROG_ZERO_ADDRESS,
  ): Promise<[ZeroGSubmission | null, Error | null]> {
    this.lastCreateSubmissionError = null;
    try {
      const [tree, treeErr] = await this.merkleTree();
      if (treeErr !== null || tree === null) {
        return this.failCreateSubmission(treeErr ?? new Error('Merkle tree unavailable'));
      }
      const nodeChunkCounts = this.splitNodes();
      const nodes: ZeroGSubmissionNode[] = [];
      let offsetBytes = 0;

      for (const chunks of nodeChunkCounts) {
        if (chunks >= ZEROG_SEGMENT_MAX_CHUNKS && offsetBytes % ZEROG_SEGMENT_SIZE === 0) {
          // Fast path: full-segment-aligned power-of-2 subtrees reuse the already-hashed segment leaves.
          const startLeaf = offsetBytes / ZEROG_SEGMENT_SIZE;
          const segCount = chunks / ZEROG_SEGMENT_MAX_CHUNKS;
          const subTree = new VerifiedZeroGMerkleTree();
          for (let i = 0; i < segCount; i += 1) {
            const leaf = tree.leaves[startLeaf + i];
            if (leaf === undefined) {
              return this.failCreateSubmission(
                new Error(
                  `Submission segment index out of range (startLeaf=${startLeaf}, segCount=${segCount}, leaves=${tree.leaves.length})`,
                ),
              );
            }
            subTree.addLeafByHash(leaf.hash);
          }
          subTree.build();
          const subRoot = subTree.rootHash();
          if (subRoot === null) {
            return this.failCreateSubmission(new Error('Failed to build submission subtree'));
          }
          nodes.push({
            root: subRoot as `0x${string}`,
            height: Math.log2(chunks),
          });
        } else {
          // Sub-segment nodes (< 1024 chunks) may share a single trailing/only segment, so hash
          // each power-of-2 chunk slice directly via `createNode` matching SDK `AbstractFile`.
          const [node, nodeErr] = await this.createNode(offsetBytes, chunks);
          if (nodeErr !== null || node === null) {
            return this.failCreateSubmission(
              nodeErr ?? new Error(`Failed to build sub-segment node (offset=${offsetBytes}, chunks=${chunks})`),
            );
          }
          nodes.push(node);
        }
        offsetBytes += chunks * ZEROG_CHUNK_SIZE;
      }

      const submissionDigest = computeZeroGSubmissionRoot(nodes);
      const treeDigest = (tree.rootHash() ?? '').toLowerCase();
      if (submissionDigest.toLowerCase() !== treeDigest) {
        return this.failCreateSubmission(
          new Error(
            `0G Merkle root mismatch: tree=${treeDigest} vs submission=${submissionDigest}`,
          ),
        );
      }

      return [
        {
          data: {
            length: this.size_,
            tags,
            nodes,
          },
          submitter,
        },
        null,
      ];
    } catch (err) {
      return this.failCreateSubmission(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

/**
 * Executes a single `fetch` with an explicit per-request `AbortController` timeout (and optional
 * parent `AbortSignal`) so stalled HTTP / JSON-RPC sockets are aborted immediately and mock
 * `fetchFn` implementations that ignore `init.signal` also reject promptly on time.
 */
async function fetchWithAbortTimeout(
  fetchFn: typeof fetch,
  input: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<Response> {
  if (parentSignal?.aborted === true) {
    throw new ZeroGUploadCancelledError();
  }
  const controller = new AbortController();
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new ZeroGUploadCancelledError());
  };
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    return await Promise.race([
      fetchFn(input, { ...init, signal: controller.signal }),
      new Promise<never>((_resolve, reject) => {
        if (parentSignal !== undefined) {
          parentSignal.addEventListener(
            'abort',
            () => reject(new ZeroGUploadCancelledError()),
            { once: true },
          );
        }
        timerId = setTimeout(() => {
          const timeoutReason = new Error(`0G pre-check request timed out after ${timeoutMs}ms`);
          controller.abort(timeoutReason);
          reject(timeoutReason);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

const DEFAULT_MIRROR_TIMEOUT_MS = 8000;
const DEFAULT_LOG_ENTRY_POLL_INTERVAL_MS = 1_500;
const DEFAULT_NODE_PROBE_TIMEOUT_MS = DEFAULT_ZEROG_PRECHECK_TIMEOUT_MS;
const MIN_FRESH_UPLOAD_ATTEMPT_BUDGET_MS = 15_000;
const ROOT_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;
const HEX_BALANCE_REGEX = /^0x[0-9a-fA-F]+$/i;

function hasRlc1MagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x43 &&
    bytes[3] === 0x31
  );
}

function stripTrailingSlashes(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function collectDiagnosticParts(err: unknown, out: string[], depth = 0): void {
  if (depth > 4 || err === null || err === undefined) {
    return;
  }
  if (typeof err === 'string') {
    const trimmed = err.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
    return;
  }
  if (typeof err !== 'object') {
    return;
  }

  const record = err as {
    technicalDetail?: unknown;
    code?: unknown;
    shortMessage?: unknown;
    reason?: unknown;
    message?: unknown;
    info?: { error?: { code?: unknown; message?: unknown } };
    data?: { message?: unknown; originalError?: { message?: unknown } };
    cause?: unknown;
  };

  if (typeof record.technicalDetail === 'string') {
    const trimmed = record.technicalDetail.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.code === 'string' || typeof record.code === 'number') {
    const codePart = `code=${String(record.code)}`;
    if (!out.includes(codePart)) {
      out.push(codePart);
    }
  }
  if (typeof record.shortMessage === 'string') {
    const trimmed = record.shortMessage.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.reason === 'string') {
    const trimmed = record.reason.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.message === 'string') {
    const trimmed = record.message.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.info?.error?.message === 'string') {
    const trimmed = record.info.error.message.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.data?.message === 'string') {
    const trimmed = record.data.message.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (typeof record.data?.originalError?.message === 'string') {
    const trimmed = record.data.originalError.message.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) {
      out.push(trimmed);
    }
  }
  if (record.cause !== undefined && record.cause !== err) {
    collectDiagnosticParts(record.cause, out, depth + 1);
  }
}

/**
 * Extracts a concise, non-empty diagnostic string from SDK/RPC/ethers v6/Privy errors
 * without discarding nested `code`, `shortMessage`, `reason`, `info.error`, or `cause`.
 */
export function extractZeroGTechnicalDetail(err: unknown): string | null {
  const parts: string[] = [];
  collectDiagnosticParts(err, parts);
  if (parts.length === 0) {
    return null;
  }
  return parts.join(' | ');
}

function extractErrorText(err: unknown): string {
  return extractZeroGTechnicalDetail(err) ?? '';
}

function isInsufficientBalanceError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  if (code === 'INSUFFICIENT_FUNDS') {
    return true;
  }
  const text = extractErrorText(err);
  return /INSUFFICIENT_FUNDS|insufficient funds|insufficient balance|exceeds (?:the )?balance|not enough funds|sender doesn't have enough funds/i.test(
    text,
  );
}

function isUserRejectedError(err: unknown): boolean {
  if (extractProviderErrorCode(err) === 4001) {
    return true;
  }
  const text = extractErrorText(err);
  return /user rejected|user denied|rejected the request|denied transaction/i.test(text);
}

function inferWalletHint(provider: Eip1193Provider, explicitHint?: string): string {
  if (explicitHint !== undefined && explicitHint.trim().length > 0) {
    return explicitHint.trim();
  }
  const candidate = provider as {
    isRabby?: boolean;
    isMetaMask?: boolean;
    isPrivy?: boolean;
  };
  if (candidate.isRabby === true) return 'rabby';
  if (candidate.isPrivy === true) return 'privy';
  if (candidate.isMetaMask === true) return 'metamask';
  return 'eip1193';
}

function calmChainSwitchMessage(chainName: string): string {
  const shortName = /galileo/i.test(chainName) ? '0G Galileo' : chainName;
  return `Could not switch your account to ${shortName} to finish the backup copy. Your primary monument remains safely sealed.`;
}

function mapZeroGUploadError(
  err: unknown,
  zeroGMode: Exclude<ZeroGMode, 'sandbox'>,
  chainName?: string,
): Error {
  console.error('[Quiet Monument · 0G Mirror]', err);

  const technicalDetail = extractZeroGTechnicalDetail(err) ?? undefined;
  if (err instanceof InsufficientZeroGBalanceError) {
    return err;
  }
  if (err instanceof ZeroGMirrorError) {
    return err;
  }
  if (isInsufficientBalanceError(err)) {
    return new InsufficientZeroGBalanceError(zeroGMode, technicalDetail, { cause: err });
  }
  if (isUserRejectedError(err)) {
    return new ZeroGMirrorError(
      'Confirmation was cancelled in your Keeper account. Your primary monument remains safely sealed.',
      technicalDetail,
      { cause: err },
    );
  }

  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined;
  const fullText = extractErrorText(err);
  if (
    /underpriced|gas price below minimum|minimum gas price|fee cap less than block base fee|max fee per gas less than block base fee/i.test(
      fullText,
    )
  ) {
    return new ZeroGMirrorError(
      'The 0G Storage network rejected the current fee cap as too low. Your primary monument remains safely sealed.',
      technicalDetail,
      { cause: err },
    );
  }
  if (code === 'NETWORK_ERROR' || /network changed|NETWORK_ERROR|eth_chainId/i.test(fullText)) {
    const resolvedChainName =
      chainName ?? (zeroGMode === 'mainnet' ? '0G Mainnet' : '0G Galileo');
    return new ZeroGMirrorError(
      calmChainSwitchMessage(resolvedChainName),
      technicalDetail,
      { cause: err },
    );
  }

  const raw =
    (err instanceof Error ? err.message : fullText).split('\n')[0]?.trim() ?? '';
  if (
    raw.length === 0 ||
    raw.length > 180 ||
    raw.includes('{') ||
    /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase|call_exception|network_error)\b/i.test(
      raw,
    )
  ) {
    return new ZeroGMirrorError(
      'Could not complete the backup copy on 0G Storage. Your primary monument remains safely sealed.',
      technicalDetail,
      { cause: err },
    );
  }
  return new ZeroGMirrorError(raw, technicalDetail, { cause: err });
}

function wrapBytesAsBrowserFile(bytes: Uint8Array): File {
  const payload = tightCopyBytes(bytes);
  if (typeof File !== 'undefined') {
    return new File([toArrayBuffer(payload)], 'monument.relic.enc', {
      type: 'application/octet-stream',
    });
  }
  return new globalThis.Blob([toArrayBuffer(payload)], {
    type: 'application/octet-stream',
  }) as unknown as File;
}

async function defaultLoadZeroGDeps(): Promise<ZeroGSdkDeps> {
  const [zgSdk, ethersMod] = await Promise.all([
    import('@0gfoundation/0g-storage-ts-sdk/browser'),
    import('ethers'),
  ]);
  return {
    Blob: VerifiedZeroGBlob as unknown as ZeroGSdkDeps['Blob'],
    Indexer: zgSdk.Indexer as unknown as ZeroGSdkDeps['Indexer'],
    StorageNode: zgSdk.StorageNode as unknown as NonNullable<ZeroGSdkDeps['StorageNode']>,
    BrowserProvider: ethersMod.BrowserProvider as unknown as ZeroGSdkDeps['BrowserProvider'],
  };
}

export class LocalSandboxZeroGAdapter implements ZeroGMirrorAdapter {
  readonly isSandbox = true;
  private readonly timeoutMs: number;

  constructor(timeoutMs = DEFAULT_MIRROR_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  async mirrorEncryptedRelic(bytes: Uint8Array): Promise<ZeroGMirrorResult> {
    let timerId: ReturnType<typeof setTimeout> | undefined;
    try {
      const mirrorWork = (async (): Promise<ZeroGMirrorResult> => {
        const hex = await sha256Hex(bytes);
        const uri = `0g://local-${hex.slice(0, 16)}`;
        await idbSet('zerog_blobs', uri, bytes);
        return { uri, status: 'mirrored' };
      })();

      const timeoutPromise = new Promise<ZeroGMirrorResult>((resolve) => {
        timerId = setTimeout(() => {
          resolve({
            uri: null,
            status: 'pending',
            error: '0G Storage mirror timed out; primary archive remains sealed.',
          });
        }, this.timeoutMs);
      });

      return await Promise.race([mirrorWork, timeoutPromise]);
    } catch (err) {
      return {
        uri: null,
        status: 'pending',
        error: err instanceof Error ? err.message : '0G mirror deferred.',
      };
    } finally {
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('0g://local-')) {
      const bytes = await idbGet<Uint8Array>('zerog_blobs', trimmed);
      if (bytes === null) {
        throw new Error(`Sandbox 0G mirror archive not found for "${trimmed}".`);
      }
      return bytes;
    }

    if (trimmed.startsWith('https://')) {
      const response = await fetch(trimmed, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) {
        throw new Error(`0G mirror gateway returned HTTP ${response.status}.`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!hasRlc1MagicHeader(bytes)) {
        throw new Error(
          'The 0G Storage indexer returned a non-archive response (missing RLC1 header).',
        );
      }
      return bytes;
    }

    throw new Error(`Cannot fetch 0G pointer "${trimmed}" without an HTTPS gateway.`);
  }
}

/**
 * Serverless browser 0G Storage adapter powered by lazy-loaded
 * `@0gfoundation/0g-storage-ts-sdk/browser` and `ethers` v6.
 * Never imported statically by guest routes; `fetchEncryptedRelic` uses native
 * `fetch` against the indexer HTTP endpoint (never Node-only `indexer.download`).
 */
export class ZeroGStorageAdapter implements ZeroGMirrorAdapter {
  readonly isSandbox = false;
  readonly zeroGMode: Exclude<ZeroGMode, 'sandbox'>;
  readonly chainId: number;
  readonly chainName: string;
  readonly rpcUrl: string;
  readonly indexerUrl: string;
  readonly maxPriorityFeeGwei: number | null;
  readonly networkStepTimeoutMs: number;
  readonly precheckTimeoutMs: number;
  readonly uploadTimeoutMs: number;
  readonly resumePollIntervalMs: number;
  readonly logEntryPollIntervalMs: number;
  readonly nodeProbeTimeoutMs: number;

  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  private readonly fetchFn: typeof fetch;
  private readonly loadZeroGDeps: () => Promise<ZeroGSdkDeps>;

  constructor(options: ZeroGStorageAdapterOptions = {}) {
    const mode = options.zeroGMode ?? 'galileo';
    this.zeroGMode = mode;
    const isMainnet = mode === 'mainnet';
    this.chainId =
      options.chainId ?? (isMainnet ? ZEROG_MAINNET_CHAIN_ID : ZEROG_GALILEO_CHAIN_ID);
    this.chainName =
      options.chainName ?? (isMainnet ? '0G Mainnet' : '0G Galileo Testnet');
    this.rpcUrl = stripTrailingSlashes(
      options.rpcUrl ?? (isMainnet ? ZEROG_MAINNET_RPC_URL : ZEROG_GALILEO_RPC_URL),
    );
    this.indexerUrl = stripTrailingSlashes(
      options.indexerUrl ?? (isMainnet ? ZEROG_MAINNET_INDEXER_URL : ZEROG_GALILEO_INDEXER_URL),
    );
    this.maxPriorityFeeGwei =
      options.maxPriorityFeeGwei !== undefined
        ? options.maxPriorityFeeGwei
        : isMainnet
          ? null
          : DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI;
    this.networkStepTimeoutMs = options.networkStepTimeoutMs ?? DEFAULT_NETWORK_STEP_TIMEOUT_MS;
    this.precheckTimeoutMs =
      options.precheckTimeoutMs ??
      options.nodeProbeTimeoutMs ??
      Math.min(DEFAULT_ZEROG_PRECHECK_TIMEOUT_MS, this.networkStepTimeoutMs);
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS;
    this.resumePollIntervalMs = options.resumePollIntervalMs ?? DEFAULT_RESUME_POLL_INTERVAL_MS;
    this.logEntryPollIntervalMs =
      options.logEntryPollIntervalMs ?? DEFAULT_LOG_ENTRY_POLL_INTERVAL_MS;
    this.nodeProbeTimeoutMs = options.nodeProbeTimeoutMs ?? this.precheckTimeoutMs;
    this.storage =
      options.storage !== undefined ? options.storage : getDefaultSessionStorage();
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.loadZeroGDeps = options.loadZeroGDeps ?? defaultLoadZeroGDeps;
  }

  /**
   * Builds the upload `ZeroGBlobLike` for `bytes`. Any real SDK `Blob` (`AbstractFile` with
   * `createSubmission`) is upgraded to `VerifiedZeroGBlob` so Merkle roots, segment proofs, and
   * Flow `Submission` nodes always use self-tested `keccak256` (never the SDK browser bundle's
   * `js-sha3`), while lightweight unit-test mocks (`MockBlob`) pass through unchanged.
   */
  private prepareUploadBlob(bytes: Uint8Array, ZgBlobCtor: ZeroGSdkDeps['Blob']): ZeroGBlobLike {
    if ((ZgBlobCtor as unknown) === VerifiedZeroGBlob) {
      return new VerifiedZeroGBlob(tightCopyBytes(bytes));
    }
    const candidate = new ZgBlobCtor(wrapBytesAsBrowserFile(bytes));
    if (candidate instanceof VerifiedZeroGBlob) {
      return candidate;
    }
    if (typeof (candidate as { createSubmission?: unknown }).createSubmission === 'function') {
      return new VerifiedZeroGBlob(tightCopyBytes(bytes));
    }
    return candidate;
  }

  private async callJsonRpc(
    method: string,
    params: readonly unknown[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await fetchWithAbortTimeout(
      this.fetchFn,
      this.rpcUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      },
      this.precheckTimeoutMs,
      signal,
    );
    if (!response.ok) {
      return undefined;
    }
    const payload = (await response.json()) as { result?: unknown; error?: unknown };
    if (payload.error !== undefined) {
      return undefined;
    }
    return payload.result;
  }

  /**
   * Silent JSON-RPC call against an arbitrary 0G endpoint (storage node or indexer) with an
   * explicit per-request `AbortController` timeout (`this.precheckTimeoutMs`, 8s default).
   * Resolves `undefined` on HTTP/transport/RPC errors or timeout; `null` is a valid result.
   */
  private async callZeroGEndpointRpc(
    url: string,
    method: string,
    params: readonly unknown[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    try {
      const response = await fetchWithAbortTimeout(
        this.fetchFn,
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        },
        this.nodeProbeTimeoutMs,
        signal,
      );
      if (!response.ok) {
        return undefined;
      }
      const payload = (await response.json()) as { result?: unknown; error?: unknown };
      if (typeof payload !== 'object' || payload === null || payload.error !== undefined) {
        return undefined;
      }
      return payload.result;
    } catch {
      return undefined;
    }
  }

  /** `indexer_getShardedNodes().trusted` from `this.indexerUrl`; `[]` on any failure. */
  private async fetchTrustedStorageNodes(signal?: AbortSignal): Promise<ZeroGShardedNodeInfo[]> {
    const raw = await this.callZeroGEndpointRpc(
      this.indexerUrl,
      'indexer_getShardedNodes',
      [],
      signal,
    );
    return parseZeroGShardedNodes(raw);
  }

  /**
   * On-chain pre-check: queries every trusted storage node in parallel via `Promise.allSettled`
   * for `zgs_getFileInfo(rootHash, true)` (each bounded by an 8s `AbortController`).
   * Any valid non-pruned `FileInfo` proves the Flow submission for this root is ALREADY PAID
   * on-chain (even from a previous browser session), so no new Flow tx is needed.
   */
  private async probeOnChainFileInfo(
    rootHash: string,
    trustedNodes: readonly ZeroGShardedNodeInfo[],
    signal?: AbortSignal,
  ): Promise<{
    info: ZeroGFileInfo;
    syncedCover: ZeroGShardedNodeInfo[] | null;
    finalizedCover: ZeroGShardedNodeInfo[] | null;
    syncedNodes: string[];
  } | null> {
    if (!ROOT_HASH_REGEX.test(rootHash) || trustedNodes.length === 0) {
      return null;
    }
    const settled = await Promise.allSettled(
      trustedNodes.map(async (node) => ({
        node,
        info: parseZeroGFileInfo(
          await this.callZeroGEndpointRpc(node.url, 'zgs_getFileInfo', [rootHash, true], signal),
          rootHash,
        ),
      })),
    );
    const synced: Array<{ node: ZeroGShardedNodeInfo; info: ZeroGFileInfo }> = [];
    for (const entry of settled) {
      if (entry.status === 'fulfilled' && entry.value.info !== null) {
        synced.push({ node: entry.value.node, info: entry.value.info });
      }
    }
    const first = synced[0];
    if (first === undefined) {
      return null;
    }
    return {
      info: first.info,
      syncedCover: selectZeroGShardCover(synced.map((p) => p.node)),
      finalizedCover: selectZeroGShardCover(
        synced.filter((p) => p.info.finalized).map((p) => p.node),
      ),
      syncedNodes: synced.map((p) => p.node.url),
    };
  }

  private async fetchLatestBlockNumber(signal?: AbortSignal): Promise<number | null> {
    try {
      const raw = await this.callJsonRpc('eth_blockNumber', [], signal);
      if (typeof raw === 'string' && HEX_BALANCE_REGEX.test(raw)) {
        const parsed = Number.parseInt(raw, 16);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async fetchTransactionReceiptStatus(
    txHash: string,
    signal?: AbortSignal,
  ): Promise<'confirmed' | 'reverted' | 'pending'> {
    try {
      const raw = await this.callJsonRpc('eth_getTransactionReceipt', [txHash], signal);
      if (typeof raw === 'object' && raw !== null && 'status' in raw) {
        const status = (raw as { status?: unknown }).status;
        if (status === '0x0' || status === 0) return 'reverted';
        if (status === '0x1' || status === 1) return 'confirmed';
      }
      return 'pending';
    } catch {
      return 'pending';
    }
  }

  /**
   * Checks whether `rootHash` is already downloadable from the 0G Storage indexer
   * with a valid `RLC1` header (bounded by an 8s `AbortController`) so we can skip
   * upload and Flow payment completely.
   */
  private async isFileAlreadyOnIndexer(
    rootHash: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!ROOT_HASH_REGEX.test(rootHash)) {
      return false;
    }
    try {
      const endpoint = `${this.indexerUrl}/file?root=${encodeURIComponent(rootHash)}`;
      const response = await fetchWithAbortTimeout(
        this.fetchFn,
        endpoint,
        {
          method: 'GET',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        },
        this.precheckTimeoutMs,
        signal,
      );
      if (!response.ok) {
        return false;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return hasRlc1MagicHeader(bytes);
    } catch {
      return false;
    }
  }

  async findAlreadySyncedMirror(bytes: Uint8Array): Promise<ZeroGUploadResult | null> {
    try {
      const { Blob: ZgBlob } = await this.loadZeroGDeps();
      const zgBlob = this.prepareUploadBlob(bytes, ZgBlob);
      const [tree, treeErr] = await withZeroGStepTimeout(
        zgBlob.merkleTree(),
        this.precheckTimeoutMs,
        '5. build merkle tree',
      );
      const rootHash = treeErr === null && tree !== null ? (tree.rootHash() ?? '') : '';
      if (!ROOT_HASH_REGEX.test(rootHash)) {
        return null;
      }
      const exists = await this.isFileAlreadyOnIndexer(rootHash);
      if (!exists) {
        return null;
      }
      const prior = readSubmittedZeroGRoot(this.chainId, rootHash, Date.now(), this.storage);
      return {
        uri: `0g://${rootHash}`,
        rootHash,
        ...(prior?.txHash !== undefined ? { txHash: prior.txHash } : {}),
        alreadySynced: true,
      };
    } catch {
      return null;
    }
  }

  /**
   * Queries `eth_getBlockByNumber('latest', false)` and `eth_maxPriorityFeePerGas` directly
   * from `this.rpcUrl` (each with an 8s `AbortController`) so inflated testnet oracle
   * suggestions (e.g. 2000 gwei) are clamped before constructing `ethers.BrowserProvider`.
   */
  private async resolveCappedFees(signal?: AbortSignal): Promise<CappedZeroGFees | null> {
    try {
      const [blockSettled, prioritySettled] = await Promise.allSettled([
        this.callJsonRpc('eth_getBlockByNumber', ['latest', false], signal),
        this.callJsonRpc('eth_maxPriorityFeePerGas', [], signal),
      ]);
      const latestBlock = blockSettled.status === 'fulfilled' ? blockSettled.value : undefined;
      const rawPriority =
        prioritySettled.status === 'fulfilled' ? prioritySettled.value : undefined;

      const rawBaseFee =
        typeof latestBlock === 'object' && latestBlock !== null
          ? (latestBlock as { baseFeePerGas?: unknown }).baseFeePerGas
          : undefined;

      const baseFeeWei =
        typeof rawBaseFee === 'string' && HEX_BALANCE_REGEX.test(rawBaseFee)
          ? BigInt(rawBaseFee)
          : null;
      const rpcPriorityFeeWei =
        typeof rawPriority === 'string' && HEX_BALANCE_REGEX.test(rawPriority)
          ? BigInt(rawPriority)
          : null;

      if (baseFeeWei === null || rpcPriorityFeeWei === null) {
        return null;
      }

      const cappedFees = computeCappedZeroGFees({
        baseFeeWei,
        rpcPriorityFeeWei,
        capPriorityFeeGwei: this.maxPriorityFeeGwei,
      });

      logZeroGStep('5c. resolve 0G EIP-1559 fee cap', {
        baseFeeWei: baseFeeWei.toString(),
        rpcPriorityFeeWei: rpcPriorityFeeWei.toString(),
        appliedMaxPriorityFeePerGas: cappedFees.maxPriorityFeePerGas.toString(),
        appliedMaxFeePerGas: cappedFees.maxFeePerGas.toString(),
        wasCapped: cappedFees.wasCapped,
      });

      return cappedFees;
    } catch (err) {
      console.error('[Quiet Monument · 0G Mirror] Fee oracle check warning:', err);
      return null;
    }
  }

  /**
   * Direct read-only JSON-RPC `eth_getBalance` check against `this.rpcUrl` with an 8s
   * `AbortController` (bypasses Privy RPC quirks and fails fast before Flow contract estimation).
   */
  private async checkPreFlightBalance(
    account: `0x${string}`,
    signal?: AbortSignal,
  ): Promise<void> {
    logZeroGStep('4. pre-flight eth_getBalance', { rpcUrl: this.rpcUrl, account });
    let payload: { result?: unknown; error?: unknown };
    try {
      const response = await fetchWithAbortTimeout(
        this.fetchFn,
        this.rpcUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'eth_getBalance',
            params: [account, 'latest'],
          }),
        },
        this.precheckTimeoutMs,
        signal,
      );
      if (!response.ok) {
        console.error(
          '[Quiet Monument · 0G Mirror] Pre-flight balance check warning:',
          `HTTP ${response.status} from ${this.rpcUrl}`,
        );
        return;
      }
      payload = (await response.json()) as { result?: unknown; error?: unknown };
    } catch (err) {
      if (err instanceof ZeroGMirrorError || err instanceof ZeroGUploadCancelledError) {
        throw err;
      }
      console.error('[Quiet Monument · 0G Mirror] Pre-flight balance check warning:', err);
      return;
    }

    if (payload.error !== undefined) {
      console.error(
        '[Quiet Monument · 0G Mirror] Pre-flight balance check warning:',
        payload.error,
      );
      return;
    }

    if (typeof payload.result === 'string' && HEX_BALANCE_REGEX.test(payload.result)) {
      logZeroGStep('4. pre-flight eth_getBalance', { balanceHex: payload.result });
      if (BigInt(payload.result) === 0n) {
        const balanceErr = new InsufficientZeroGBalanceError(
          this.zeroGMode,
          `eth_getBalance on ${this.chainName} (${this.rpcUrl}) returned 0x0 for ${account}`,
        );
        console.error('[Quiet Monument · 0G Mirror]', balanceErr);
        throw balanceErr;
      }
    }
  }

  async uploadEncryptedRelic(
    bytes: Uint8Array,
    options: {
      signer: KeeperSigner;
      walletHint?: string;
      signal?: AbortSignal;
      onProgress?: (stage: ZeroGUploadStage, sdkMessage?: string) => void;
    },
  ): Promise<ZeroGUploadResult> {
    const uploadAbortController = new AbortController();
    const onCallerAbort = () => {
      uploadAbortController.abort(options.signal?.reason ?? new ZeroGUploadCancelledError());
    };
    if (options.signal?.aborted === true) {
      uploadAbortController.abort(options.signal.reason ?? new ZeroGUploadCancelledError());
      throw mapZeroGUploadError(new ZeroGUploadCancelledError(), this.zeroGMode, this.chainName);
    }
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      options.onProgress?.('preparing');

      logZeroGStep('5. build merkle tree', { byteLength: bytes.byteLength });
      const { Blob: ZgBlob, Indexer, BrowserProvider, StorageNode } = await this.loadZeroGDeps();
      const zgBlob = this.prepareUploadBlob(bytes, ZgBlob);

      const [tree, treeErr] = await withZeroGStepTimeout(
        zgBlob.merkleTree(),
        this.networkStepTimeoutMs,
        '5. build merkle tree',
        undefined,
        () => uploadAbortController.abort(),
      );
      if (treeErr !== null || tree === null) {
        console.error('[Quiet Monument · 0G Mirror]', treeErr ?? 'Merkle tree returned null');
        throw new ZeroGMirrorError(
          'Could not prepare the archive structure for 0G backup storage.',
          extractZeroGTechnicalDetail(treeErr) ?? 'merkleTree() returned null',
          treeErr !== null ? { cause: treeErr } : undefined,
        );
      }
      const localRootHash = tree.rootHash() ?? '';
      logZeroGStep('5. build merkle tree', { rootHash: localRootHash });

      let priorSubmission = ROOT_HASH_REGEX.test(localRootHash)
        ? readSubmittedZeroGRoot(this.chainId, localRootHash, Date.now(), this.storage)
        : null;

      // Phase 1 pre-check: run indexer availability, trusted-node discovery, and prior tx receipt
      // concurrently (each bounded by an 8s AbortController) so pre-checks stay well under ~15s.
      const phase1Controller = new AbortController();
      const abortPhase1 = () => phase1Controller.abort();
      uploadAbortController.signal.addEventListener('abort', abortPhase1, { once: true });
      let alreadyAvailable = false;
      let trustedNodes: ZeroGShardedNodeInfo[] = [];
      let priorReceiptStatus: 'confirmed' | 'reverted' | 'pending' = 'pending';
      try {
        if (ROOT_HASH_REGEX.test(localRootHash)) {
          const [availRes, trustedRes, receiptRes] = await Promise.allSettled([
            this.isFileAlreadyOnIndexer(localRootHash, phase1Controller.signal).then((found) => {
              if (found) {
                phase1Controller.abort();
              }
              return found;
            }),
            this.fetchTrustedStorageNodes(phase1Controller.signal),
            priorSubmission?.txHash !== undefined
              ? this.fetchTransactionReceiptStatus(priorSubmission.txHash, phase1Controller.signal)
              : Promise.resolve<'pending'>('pending'),
          ]);
          alreadyAvailable = availRes.status === 'fulfilled' && availRes.value === true;
          trustedNodes = trustedRes.status === 'fulfilled' ? trustedRes.value : [];
          priorReceiptStatus = receiptRes.status === 'fulfilled' ? receiptRes.value : 'pending';
        }
      } finally {
        phase1Controller.abort();
        uploadAbortController.signal.removeEventListener('abort', abortPhase1);
      }

      // Short-circuit BEFORE any balance check, chain switch, or paid Flow tx if already downloadable.
      if (alreadyAvailable) {
        logZeroGStep('5a. already synced on 0G indexer', {
          rootHash: localRootHash,
          txHash: priorSubmission?.txHash,
        });
        return {
          uri: `0g://${localRootHash}`,
          rootHash: localRootHash,
          ...(priorSubmission?.txHash !== undefined ? { txHash: priorSubmission.txHash } : {}),
          alreadySynced: true,
        };
      }

      if (priorSubmission?.txHash !== undefined && priorReceiptStatus === 'reverted') {
        clearSubmittedZeroGRoot(this.chainId, localRootHash, this.storage);
        priorSubmission = null;
      }

      // Phase 2 pre-check: probe all trusted storage nodes in parallel (`Promise.allSettled`, 8s each).
      let onChain = await this.probeOnChainFileInfo(
        localRootHash,
        trustedNodes,
        uploadAbortController.signal,
      );
      if (onChain !== null) {
        logZeroGStep('5d. on-chain zgs_getFileInfo pre-check', {
          rootHash: localRootHash,
          txSeq: onChain.info.tx.seq,
          finalized: onChain.info.finalized,
          uploadedSegNum: onChain.info.uploadedSegNum,
          syncedNodes: onChain.syncedNodes,
          healthyCover: onChain.syncedCover?.map((n) => n.url) ?? null,
        });
        if (onChain.finalizedCover !== null) {
          return {
            uri: `0g://${localRootHash}`,
            rootHash: localRootHash,
            ...(priorSubmission?.txHash !== undefined ? { txHash: priorSubmission.txHash } : {}),
            alreadySynced: true,
          };
        }
      }

      const isResuming = priorSubmission !== null || onChain !== null;

      if (!isResuming) {
        await this.checkPreFlightBalance(options.signer.account, uploadAbortController.signal);
      }

      // Fail fast if the EIP-1193 provider is not actually on this 0G chain before
      // constructing ethers BrowserProvider (prevents opaque NETWORK_ERROR crashes).
      const rawLiveChainId = await withZeroGStepTimeout(
        options.signer.provider.request({ method: 'eth_chainId' }),
        this.networkStepTimeoutMs,
        '5b. verify provider eth_chainId',
        undefined,
        () => uploadAbortController.abort(),
      );
      const liveChainId = parseWalletChainId(rawLiveChainId);
      if (liveChainId !== this.chainId) {
        const walletHint = inferWalletHint(options.signer.provider, options.walletHint);
        const mismatchDetail = `Provider eth_chainId mismatch before BrowserProvider: ${JSON.stringify({
          expected: this.chainId,
          actual: liveChainId,
          walletHint,
        })}`;
        const chainErr = new ZeroGMirrorError(
          calmChainSwitchMessage(this.chainName),
          mismatchDetail,
        );
        console.error('[Quiet Monument · 0G Mirror]', chainErr);
        throw chainErr;
      }

      const [feesSettled, blockSettled] = await Promise.allSettled([
        this.resolveCappedFees(uploadAbortController.signal),
        this.fetchLatestBlockNumber(uploadAbortController.signal),
      ]);
      const cappedFees = feesSettled.status === 'fulfilled' ? feesSettled.value : null;
      const targetBlockNumber = blockSettled.status === 'fulfilled' ? blockSettled.value : null;

      const effectiveProvider = createScopedZeroGUploadProvider(options.signer.provider, {
        cappedFees: cappedFees?.wasCapped === true ? cappedFees : null,
        blockSendTransaction: isResuming,
        signal: uploadAbortController.signal,
        onTransactionSent: (sentTxHash) => {
          if (ROOT_HASH_REGEX.test(localRootHash)) {
            recordSubmittedZeroGRoot(
              this.chainId,
              localRootHash,
              {
                submittedAt: Date.now(),
                txHash: sentTxHash,
                submitter: options.signer.account,
              },
              this.storage,
            );
            logZeroGStep('6. recorded submitted rootHash', {
              rootHash: localRootHash,
              txHash: sentTxHash,
            });
          }
        },
      });

      // Explicit 0G network prevents ethers v6 NETWORK_ERROR right after switching from Base Sepolia.
      let ethSigner: unknown;
      try {
        const browserProvider = new BrowserProvider(effectiveProvider, {
          chainId: this.chainId,
          name: this.chainName,
        });
        ethSigner = await browserProvider.getSigner(options.signer.account);
      } catch (err) {
        throw mapZeroGUploadError(err, this.zeroGMode, this.chainName);
      }

      const activeStage: ZeroGUploadStage = isResuming ? 'resuming-0g' : 'uploading-0g';
      options.onProgress?.(
        activeStage,
        isResuming ? 'Resuming backup upload (no extra 0G fee needed)...' : undefined,
      );
      logZeroGStep('6. indexer.upload', {
        indexerUrl: this.indexerUrl,
        rpcUrl: this.rpcUrl,
        submitter: options.signer.account,
        skipTx: isResuming,
        finalityRequired: false,
        targetBlockNumber,
        onChainTxSeq: onChain?.info.tx.seq ?? null,
      });

      // Give `6. indexer.upload` its OWN fresh timeout budget AFTER all pre-checks finish.
      const indexer = new Indexer(this.indexerUrl);
      let lastSdkMessage: string | null = null;
      let attemptDeadlineMs = Date.now() + this.uploadTimeoutMs;

      // Harden the exact SDK `Uploader` that `Indexer.upload()` builds: pin a healthy shard
      // cover, replace its unbounded `waitForLogEntry`, and wire `uploadAbortController.signal`.
      if (typeof indexer.newUploaderFromIndexerNodes === 'function') {
        const originalNewUploader = indexer.newUploaderFromIndexerNodes.bind(indexer);
        const StorageNodeCtor = StorageNode;
        indexer.newUploaderFromIndexerNodes = async (
          blockchainRpc,
          signer,
          expectedReplica,
          opts,
        ) => {
          if (uploadAbortController.signal.aborted) {
            return [null, new ZeroGUploadCancelledError()];
          }
          const [uploader, err] = await originalNewUploader(
            blockchainRpc,
            signer,
            expectedReplica,
            opts,
          );
          if (err === null && uploader !== null && Array.isArray(uploader.nodes)) {
            hardenZeroGSdkUploader(uploader, {
              rpc: (url, method, params, sig) =>
                this.callZeroGEndpointRpc(
                  url,
                  method,
                  params,
                  sig ?? uploadAbortController.signal,
                ),
              loadTrustedNodes: async () =>
                trustedNodes.length > 0
                  ? trustedNodes
                  : this.fetchTrustedStorageNodes(uploadAbortController.signal),
              createStorageNode:
                StorageNodeCtor !== undefined ? (url) => new StorageNodeCtor(url) : null,
              preferredCover: onChain?.syncedCover ?? null,
              signal: uploadAbortController.signal,
              deadlineMs: attemptDeadlineMs + 250,
              pollIntervalMs: this.logEntryPollIntervalMs,
            });
          }
          return [uploader, err];
        };
      }

      const runUploadAttempt = async (
        budgetMs: number,
      ): Promise<[ZeroGUploadSdkResult, Error | null]> => {
        attemptDeadlineMs = Date.now() + budgetMs;
        return withZeroGStepTimeout(
          indexer.upload(zgBlob, this.rpcUrl, ethSigner as never, {
            submitter: options.signer.account,
            skipTx: isResuming,
            finalityRequired: false,
            onProgress: (sdkMsg: string) => {
              if (uploadAbortController.signal.aborted) return;
              const formatted = formatZeroGProgressMessage(sdkMsg, targetBlockNumber);
              lastSdkMessage = formatted;
              logZeroGStep('6. indexer.upload', formatted);
              options.onProgress?.(activeStage, formatted);
            },
          }),
          budgetMs,
          '6. indexer.upload',
          () =>
            lastSdkMessage !== null
              ? `last SDK status: ${lastSdkMessage}`
              : 'waiting for storage node discovery, RPC response, or Keeper confirmation',
          () => uploadAbortController.abort(),
        );
      };

      const resumeCatchupDeadlineMs =
        Date.now() + Math.min(this.uploadTimeoutMs, this.networkStepTimeoutMs * 2);
      const minRetryBudgetMs = Math.min(MIN_FRESH_UPLOAD_ATTEMPT_BUDGET_MS, this.uploadTimeoutMs);
      let txResult: ZeroGUploadSdkResult | null = null;
      let uploadErr: Error | null = null;
      let nextAttemptBudgetMs = this.uploadTimeoutMs;

      while (true) {
        try {
          [txResult, uploadErr] = await runUploadAttempt(nextAttemptBudgetMs);
        } catch (err) {
          if (isResuming && err instanceof ZeroGDuplicateTxBlockedError) {
            uploadErr = err;
          } else {
            throw mapZeroGUploadError(err, this.zeroGMode, this.chainName);
          }
        }

        if (uploadErr === null) {
          break;
        }

        // Preserve the real inner createSubmission error when SDK Uploader.uploadFile swallows it
        // into an opaque `new Error('Failed to create submission')`.
        if (
          /Failed to create submission/i.test(uploadErr.message) &&
          zgBlob instanceof VerifiedZeroGBlob &&
          zgBlob.lastCreateSubmissionError !== null
        ) {
          const inner = zgBlob.lastCreateSubmissionError;
          const innerDetail = extractZeroGTechnicalDetail(inner) ?? inner.message;
          throw mapZeroGUploadError(
            new ZeroGMirrorError(
              'Could not prepare the backup submission for 0G Storage. Your primary monument remains safely sealed.',
              `Failed to create submission: ${innerDetail}`,
              { cause: inner },
            ),
            this.zeroGMode,
            this.chainName,
          );
        }

        // If resuming an already-paid rootHash and the SDK tried to submit a duplicate Flow tx
        // because no storage node has indexed it yet, poll lightweight pre-checks until a node
        // indexes it, then launch `indexer.upload` with its full fresh `this.uploadTimeoutMs`
        // budget (never starving `indexer.upload` down to a 2.5s leftover timeout).
        const isDuplicateBlocked =
          uploadErr instanceof ZeroGDuplicateTxBlockedError ||
          /Skipped duplicate 0G Flow transaction/i.test(uploadErr.message);
        if (isResuming && isDuplicateBlocked) {
          if (
            ROOT_HASH_REGEX.test(localRootHash) &&
            (await this.isFileAlreadyOnIndexer(localRootHash, uploadAbortController.signal))
          ) {
            return {
              uri: `0g://${localRootHash}`,
              rootHash: localRootHash,
              ...(priorSubmission?.txHash !== undefined ? { txHash: priorSubmission.txHash } : {}),
              alreadySynced: true,
            };
          }

          if (
            (priorSubmission?.txHash !== undefined && priorReceiptStatus === 'confirmed') ||
            onChain !== null
          ) {
            while (Date.now() + this.resumePollIntervalMs <= resumeCatchupDeadlineMs) {
              const waitMsg =
                'Resuming backup upload (no extra 0G fee needed) — waiting for 0G storage node to catch up...';
              lastSdkMessage = waitMsg;
              options.onProgress?.('resuming-0g', waitMsg);
              await abortableSleep(this.resumePollIntervalMs, uploadAbortController.signal);
              if (trustedNodes.length === 0) {
                trustedNodes = await this.fetchTrustedStorageNodes(uploadAbortController.signal);
              }
              if (
                ROOT_HASH_REGEX.test(localRootHash) &&
                (await this.isFileAlreadyOnIndexer(localRootHash, uploadAbortController.signal))
              ) {
                return {
                  uri: `0g://${localRootHash}`,
                  rootHash: localRootHash,
                  ...(priorSubmission?.txHash !== undefined
                    ? { txHash: priorSubmission.txHash }
                    : {}),
                  alreadySynced: true,
                };
              }
              const caughtUp = await this.probeOnChainFileInfo(
                localRootHash,
                trustedNodes,
                uploadAbortController.signal,
              );
              if (caughtUp !== null) {
                onChain = caughtUp;
                if (caughtUp.finalizedCover !== null) {
                  return {
                    uri: `0g://${localRootHash}`,
                    rootHash: localRootHash,
                    ...(priorSubmission?.txHash !== undefined
                      ? { txHash: priorSubmission.txHash }
                      : {}),
                    alreadySynced: true,
                  };
                }
                break;
              }
            }

            if (onChain !== null && this.uploadTimeoutMs >= minRetryBudgetMs) {
              nextAttemptBudgetMs = this.uploadTimeoutMs;
              continue;
            }
          }

          if (priorReceiptStatus !== 'confirmed') {
            clearSubmittedZeroGRoot(this.chainId, localRootHash, this.storage);
          }
          throw new ZeroGMirrorError(
            'Your earlier 0G backup submission has not appeared on the storage node yet. Please wait a moment and try again.',
            extractZeroGTechnicalDetail(uploadErr) ??
              `skipTx=true blocked duplicate Flow tx for rootHash=${localRootHash}`,
            { cause: uploadErr },
          );
        }

        const isMissingLogEntry =
          isResuming &&
          /log entry not found|failed to get log entry|not submitted/i.test(uploadErr.message);
        if (isMissingLogEntry) {
          if (ROOT_HASH_REGEX.test(localRootHash)) {
            clearSubmittedZeroGRoot(this.chainId, localRootHash, this.storage);
          }
          throw new ZeroGMirrorError(
            'Your earlier 0G backup submission was not found on the network. Cleared the saved attempt so you can retry cleanly.',
            extractZeroGTechnicalDetail(uploadErr) ?? uploadErr.message,
            { cause: uploadErr },
          );
        }

        throw mapZeroGUploadError(uploadErr, this.zeroGMode, this.chainName);
      }

      if (txResult === null) {
        throw new ZeroGMirrorError(
          '0G Storage did not return an upload result. Your primary monument remains safely sealed.',
        );
      }

      const candidateRoot =
        'rootHash' in txResult ? txResult.rootHash : (txResult.rootHashes[0] ?? '');
      const resolvedRoot = candidateRoot.length > 0 ? candidateRoot : localRootHash;
      if (!ROOT_HASH_REGEX.test(resolvedRoot)) {
        const formatErr = new ZeroGMirrorError(
          '0G Storage did not return a valid archive identifier after upload.',
          `Invalid root identifier returned: ${String(resolvedRoot)}`,
        );
        console.error('[Quiet Monument · 0G Mirror]', formatErr);
        throw formatErr;
      }

      const rawTx =
        'txHash' in txResult ? txResult.txHash : (txResult.txHashes[0] ?? '');
      const txHash =
        typeof rawTx === 'string' && rawTx.startsWith('0x') && rawTx.length > 2
          ? rawTx
          : priorSubmission?.txHash;

      const uri = `0g://${resolvedRoot}`;
      if (!isRealZeroGMirrorUri(uri)) {
        throw new ZeroGMirrorError(
          '0G Storage returned an unexpected archive pointer.',
          `Unexpected mirror URI: ${uri}`,
        );
      }

      logZeroGStep('6. indexer.upload', { status: 'completed', uri, txHash, resumed: isResuming });
      return {
        uri,
        rootHash: resolvedRoot,
        ...(txHash !== undefined ? { txHash } : {}),
      };
    } catch (err) {
      uploadAbortController.abort();
      throw err;
    } finally {
      options.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  async mirrorEncryptedRelic(
    bytes: Uint8Array,
    options?: ZeroGMirrorOptions,
  ): Promise<ZeroGMirrorResult> {
    if (options?.signer === undefined) {
      throw new Error('Please sign in as Keeper before adding a 0G backup mirror.');
    }
    const uploaded = await this.uploadEncryptedRelic(bytes, {
      signer: options.signer,
      ...(options.walletHint !== undefined ? { walletHint: options.walletHint } : {}),
      ...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {}),
    });
    return {
      uri: uploaded.uri,
      status: 'mirrored',
      rootHash: uploaded.rootHash,
      ...(uploaded.txHash !== undefined ? { txHash: uploaded.txHash } : {}),
    };
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('0g://local-')) {
      const localBytes = await idbGet<Uint8Array>('zerog_blobs', trimmed);
      if (localBytes === null) {
        throw new Error(`Sandbox 0G mirror archive not found for "${trimmed}".`);
      }
      return localBytes;
    }

    if (trimmed.startsWith('0g://')) {
      const rootHash = trimmed.slice('0g://'.length).replace(/^\/+/, '');
      if (!ROOT_HASH_REGEX.test(rootHash)) {
        throw new Error(
          'The 0g:// address must contain a 0x-prefixed 64-character hexadecimal archive identifier.',
        );
      }

      const primaryEndpoint = `${this.indexerUrl}/file?root=${encodeURIComponent(rootHash)}`;
      const fallbackEndpoint = `${this.indexerUrl}/file/${encodeURIComponent(rootHash)}`;

      let response = await this.fetchFn(primaryEndpoint, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (response.status === 404) {
        response = await this.fetchFn(fallbackEndpoint, {
          method: 'GET',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
      }
      if (!response.ok) {
        throw new Error(`0G Storage indexer returned HTTP ${response.status}.`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!hasRlc1MagicHeader(bytes)) {
        throw new Error(
          'The 0G Storage indexer returned a non-archive response (missing RLC1 header).',
        );
      }
      return tightCopyBytes(bytes);
    }

    if (trimmed.startsWith('https://')) {
      const response = await this.fetchFn(trimmed, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) {
        throw new Error(`0G mirror gateway returned HTTP ${response.status}.`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!hasRlc1MagicHeader(bytes)) {
        throw new Error(
          'The 0G Storage indexer returned a non-archive response (missing RLC1 header).',
        );
      }
      return tightCopyBytes(bytes);
    }

    throw new Error(`Cannot fetch 0G pointer "${trimmed}" without a supported address.`);
  }
}

export const defaultZeroGMirror: ZeroGMirrorAdapter = new LocalSandboxZeroGAdapter();

let cachedLiveZeroG: { key: string; adapter: ZeroGStorageAdapter } | null = null;

export function getActiveZeroGStorage(
  config: NetworkConfig = getActiveNetworkConfig(),
): ZeroGMirrorAdapter {
  if (config.zeroGMode === 'sandbox') {
    return defaultZeroGMirror;
  }

  const key = [
    config.zeroGMode,
    String(config.zeroGChainId),
    config.zeroGRpcUrl,
    config.zeroGIndexerUrl,
    String(config.zeroGMaxPriorityFeeGwei ?? 'none'),
  ].join('|');
  if (cachedLiveZeroG?.key === key) {
    return cachedLiveZeroG.adapter;
  }

  const adapter = new ZeroGStorageAdapter({
    zeroGMode: config.zeroGMode,
    chainId: config.zeroGChainId,
    chainName: config.zeroGChainName,
    rpcUrl: config.zeroGRpcUrl,
    indexerUrl: config.zeroGIndexerUrl,
    maxPriorityFeeGwei: config.zeroGMaxPriorityFeeGwei,
  });
  cachedLiveZeroG = { key, adapter };
  return adapter;
}

export const getActiveZeroGAdapter = getActiveZeroGStorage;
