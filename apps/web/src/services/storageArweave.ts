import { sha256Hex, toArrayBuffer } from '@quiet-monument/crypto-core';
import type {
  EthereumWalletAdapter,
  EthereumWalletSigner,
  TurboAuthenticatedClient,
  TurboUnauthenticatedClient,
} from '@ardrive/turbo-sdk/web';
import { toHex } from 'viem';
import {
  DEFAULT_BASE_SEPOLIA_RPC_URL,
  DEFAULT_TURBO_TOKEN,
  TURBO_MAINNET_GATEWAY_URL,
  TURBO_MAINNET_PAYMENT_URL,
  TURBO_MAINNET_UPLOAD_URL,
  TURBO_SANDBOX_GATEWAY_URL,
  TURBO_SANDBOX_PAYMENT_URL,
  TURBO_SANDBOX_UPLOAD_URL,
  buildArweaveGatewayUrl,
  getActiveNetworkConfig,
  type ArweaveMode,
  type NetworkConfig,
} from '../config/network.js';
import type { KeeperSigner } from './chain.js';
import { idbGet, idbSet, tightCopyBytes } from './idbStore.js';

export interface ArweaveUploadOptions {
  signer?: KeeperSigner;
  onProgress?: (pct: number) => void;
}

export interface ArweaveUploadResult {
  uri: string;
  txId: string;
  gatewayUrl?: string;
}

export interface UploadRequirementEstimate {
  byteLength: number;
  freeTierEligible: boolean;
  requiredWinc: string;
  availableWinc: string;
  deficitWinc: string;
  needsTopUp: boolean;
  estimatedEthWei?: string;
}

export interface ArweaveStorageAdapter {
  readonly isSandbox: boolean;
  readonly storageLabel?: string;
  uploadEncryptedRelic(
    bytes: Uint8Array,
    options?: ArweaveUploadOptions,
  ): Promise<ArweaveUploadResult>;
  fetchEncryptedRelic(uri: string): Promise<Uint8Array>;
  estimateUploadRequirement?(
    byteLength: number,
    signer: KeeperSigner,
  ): Promise<UploadRequirementEstimate>;
  topUpTurboWithBaseEth?(
    signer: KeeperSigner,
    ethWei: bigint,
  ): Promise<{ id: string; winc: string }>;
}

/**
 * Typed error raised when Turbo returns HTTP 402 or reports insufficient storage credits.
 */
export class InsufficientStorageCreditsError extends Error {
  constructor(
    message = 'Additional archive storage credit is needed to upload this monument. Add storage credit below and try sealing again.',
  ) {
    super(message);
    this.name = 'InsufficientStorageCreditsError';
  }
}

export interface TurboSdkModuleLike {
  TurboFactory: {
    unauthenticated(config: {
      paymentServiceConfig: { url: string };
      uploadServiceConfig: { url: string };
      token: typeof DEFAULT_TURBO_TOKEN;
    }): Pick<
      TurboUnauthenticatedClient,
      'getUploadCosts' | 'getBalance' | 'getFreeStatus' | 'getWincForToken'
    >;
    authenticated(config: {
      walletAdapter: EthereumWalletAdapter;
      token: typeof DEFAULT_TURBO_TOKEN;
      paymentServiceConfig: { url: string };
      uploadServiceConfig: { url: string };
      gatewayUrl: string;
    }): Pick<TurboAuthenticatedClient, 'uploadFile' | 'topUpWithTokens'>;
  };
}

export interface TurboArweaveAdapterOptions {
  arweaveMode?: Exclude<ArweaveMode, 'sandbox'>;
  uploadUrl?: string;
  paymentUrl?: string;
  gatewayUrl?: string;
  fallbackGateways?: readonly string[];
  baseRpcUrl?: string;
  fetchFn?: typeof fetch;
  loadTurboSdk?: () => Promise<TurboSdkModuleLike>;
}

const TX_ID_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
const ONE_ETH_WEI = 1_000_000_000_000_000_000n;
const MIN_TOP_UP_WEI = 10_000_000_000_000n; // 0.00001 ETH floor
const BASE_MAINNET_RPC_URL = 'https://mainnet.base.org';
const textEncoder = new TextEncoder();

export const RLC1_MAGIC_BYTES = [0x52, 0x4c, 0x43, 0x31] as const;

export function hasRlc1MagicHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === RLC1_MAGIC_BYTES[0] &&
    bytes[1] === RLC1_MAGIC_BYTES[1] &&
    bytes[2] === RLC1_MAGIC_BYTES[2] &&
    bytes[3] === RLC1_MAGIC_BYTES[3]
  );
}

/**
 * Strictly zero-PII ANS-104 tags attached to encrypted `.relic.enc` data items.
 */
export const QUIET_MONUMENT_ANS104_TAGS = [
  { name: 'Content-Type', value: 'application/octet-stream' },
  { name: 'App-Name', value: 'Quiet-Monument' },
  { name: 'Protocol-Version', value: '0.1' },
  { name: 'Container-Format', value: 'RLC1' },
] as const;

/**
 * Wraps an EIP-1193 `KeeperSigner` (Privy embedded or Rabby/MetaMask) as a minimal
 * `@ardrive/turbo-sdk` `EthereumWalletAdapter` using `personal_sign` and `eth_sendTransaction`.
 */
export function createKeeperEthereumWalletAdapter(signer: KeeperSigner): EthereumWalletAdapter {
  const minimalSigner = {
    async signMessage(message: string | Uint8Array): Promise<string> {
      const payloadBytes = typeof message === 'string' ? textEncoder.encode(message) : message;
      const hexPayload = toHex(payloadBytes);
      const signature = await signer.provider.request({
        method: 'personal_sign',
        params: [hexPayload, signer.account],
      });
      if (typeof signature !== 'string' || !signature.startsWith('0x')) {
        throw new Error('Could not complete signature confirmation in your Keeper account.');
      }
      return signature;
    },
    async sendTransaction(tx: {
      to?: unknown;
      value?: unknown;
      data?: unknown;
    }): Promise<{ hash: string }> {
      if (typeof tx.to !== 'string' || tx.to.length === 0) {
        throw new Error('Invalid storage funding destination returned by the upload service.');
      }
      const valueHex =
        tx.value !== undefined && tx.value !== null
          ? `0x${BigInt(String(tx.value)).toString(16)}`
          : '0x0';
      const dataHex = typeof tx.data === 'string' && tx.data.length > 0 ? tx.data : undefined;

      const txHash = await signer.provider.request({
        method: 'eth_sendTransaction',
        params: [
          {
            from: signer.account,
            to: tx.to,
            value: valueHex,
            ...(dataHex !== undefined ? { data: dataHex } : {}),
          },
        ],
      });
      if (typeof txHash !== 'string' || !txHash.startsWith('0x')) {
        throw new Error('Could not submit storage credit deposit from your Keeper account.');
      }
      return { hash: txHash };
    },
  };

  return {
    getSigner: () => minimalSigner as unknown as EthereumWalletSigner,
  };
}

function isInsufficientCreditsError(err: unknown): boolean {
  if (err instanceof InsufficientStorageCreditsError) {
    return true;
  }
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? (err as { status?: unknown }).status
      : undefined;
  if (status === 402) {
    return true;
  }
  const responseStatus =
    typeof err === 'object' &&
    err !== null &&
    'response' in err &&
    typeof (err as { response?: unknown }).response === 'object' &&
    (err as { response?: { status?: unknown } | null }).response !== null
      ? (err as { response: { status?: unknown } }).response.status
      : undefined;
  if (responseStatus === 402) {
    return true;
  }
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /\b402\b|insufficient\s*(balance|credit|credits|funds)|payment required/i.test(message);
}

function parseBigIntSafe(raw: string | undefined | null): bigint {
  if (typeof raw !== 'string') {
    return 0n;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return 0n;
  }
  return BigInt(trimmed);
}

function normalizeGatewayBase(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function dedupeUrls(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    const normalized = normalizeGatewayBase(url);
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

async function defaultLoadTurboSdk(): Promise<TurboSdkModuleLike> {
  return (await import('@ardrive/turbo-sdk/web')) as unknown as TurboSdkModuleLike;
}

export class LocalSandboxArweaveAdapter implements ArweaveStorageAdapter {
  readonly isSandbox = true;
  readonly storageLabel = 'Local Browser Sandbox';

  async uploadEncryptedRelic(bytes: Uint8Array): Promise<ArweaveUploadResult> {
    const hex = await sha256Hex(bytes);
    const txId = `local-${hex.slice(0, 16)}`;
    const uri = `ar://${txId}`;
    await idbSet('arweave_blobs', uri, bytes);
    return { uri, txId };
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('ar://local-')) {
      const localBytes = await idbGet<Uint8Array>('arweave_blobs', trimmed);
      if (localBytes === null) {
        throw new Error(`Sandbox Arweave archive not found for "${trimmed}".`);
      }
      return localBytes;
    }

    let endpoint: string;
    if (trimmed.startsWith('ar://')) {
      const txId = trimmed.slice('ar://'.length).replace(/^\/+/, '');
      if (!TX_ID_REGEX.test(txId)) {
        throw new Error(`Invalid Arweave transaction pointer "${trimmed}".`);
      }
      endpoint = `${TURBO_MAINNET_GATEWAY_URL}/${txId}`;
    } else if (trimmed.startsWith('https://')) {
      endpoint = trimmed;
    } else {
      throw new Error(`Unsupported Arweave URI "${trimmed}".`);
    }

    const response = await fetch(endpoint, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      throw new Error(`Arweave gateway returned HTTP ${response.status}.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!hasRlc1MagicHeader(bytes)) {
      throw new Error('The Arweave gateway returned a non-archive response (missing RLC1 header).');
    }
    return tightCopyBytes(bytes);
  }
}

/**
 * Serverless browser Arweave adapter powered by lazy-loaded `@ardrive/turbo-sdk/web`.
 * Never imported statically by guest routes; `fetchEncryptedRelic` uses native `fetch`
 * with multi-gateway fallback and `RLC1` header verification.
 */
export class TurboArweaveStorageAdapter implements ArweaveStorageAdapter {
  readonly isSandbox = false;
  readonly arweaveMode: Exclude<ArweaveMode, 'sandbox'>;
  readonly storageLabel: string;
  readonly uploadUrl: string;
  readonly paymentUrl: string;
  readonly gatewayUrl: string;
  readonly fallbackGateways: readonly string[];
  readonly baseRpcUrl: string;

  private readonly fetchFn: typeof fetch;
  private readonly loadTurboSdk: () => Promise<TurboSdkModuleLike>;

  constructor(options: TurboArweaveAdapterOptions = {}) {
    const mode = options.arweaveMode ?? 'turbo-sandbox';
    this.arweaveMode = mode;
    const isMainnet = mode === 'turbo-mainnet';
    this.storageLabel = isMainnet ? 'Arweave' : 'Arweave (ar.io Sandbox)';
    this.uploadUrl = normalizeGatewayBase(
      options.uploadUrl ?? (isMainnet ? TURBO_MAINNET_UPLOAD_URL : TURBO_SANDBOX_UPLOAD_URL),
    );
    this.paymentUrl = normalizeGatewayBase(
      options.paymentUrl ?? (isMainnet ? TURBO_MAINNET_PAYMENT_URL : TURBO_SANDBOX_PAYMENT_URL),
    );
    this.gatewayUrl = normalizeGatewayBase(
      options.gatewayUrl ?? (isMainnet ? TURBO_MAINNET_GATEWAY_URL : TURBO_SANDBOX_GATEWAY_URL),
    );
    this.fallbackGateways = dedupeUrls(
      options.fallbackGateways ??
        (isMainnet
          ? [this.gatewayUrl, TURBO_MAINNET_GATEWAY_URL, TURBO_SANDBOX_GATEWAY_URL, 'https://g8way.io']
          : [this.gatewayUrl, TURBO_SANDBOX_GATEWAY_URL]),
    );
    this.baseRpcUrl =
      options.baseRpcUrl ?? (isMainnet ? BASE_MAINNET_RPC_URL : DEFAULT_BASE_SEPOLIA_RPC_URL);
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.loadTurboSdk = options.loadTurboSdk ?? defaultLoadTurboSdk;
  }

  /**
   * Estimates upload cost and credit readiness without triggering any wallet signature prompt.
   */
  async estimateUploadRequirement(
    byteLength: number,
    signer: KeeperSigner,
  ): Promise<UploadRequirementEstimate> {
    const safeBytes = Math.max(1, Math.ceil(byteLength));
    const { TurboFactory } = await this.loadTurboSdk();
    const client = TurboFactory.unauthenticated({
      paymentServiceConfig: { url: this.paymentUrl },
      uploadServiceConfig: { url: this.uploadUrl },
      token: DEFAULT_TURBO_TOKEN,
    });

    const [costs, balance, freeStatus] = await Promise.all([
      client.getUploadCosts({ bytes: [safeBytes] }),
      client.getBalance(signer.account),
      client.getFreeStatus(signer.account).catch(() => ({ bytesRemaining: null })),
    ]);

    const requiredWinc = parseBigIntSafe(costs[0]?.winc);
    const availableWinc = parseBigIntSafe(balance.effectiveBalance ?? balance.winc);

    const hasFreeAllowance =
      requiredWinc === 0n ||
      (typeof freeStatus.bytesRemaining === 'number' && freeStatus.bytesRemaining >= safeBytes);

    if (hasFreeAllowance) {
      return {
        byteLength: safeBytes,
        freeTierEligible: true,
        requiredWinc: requiredWinc.toString(),
        availableWinc: availableWinc.toString(),
        deficitWinc: '0',
        needsTopUp: false,
      };
    }

    if (availableWinc >= requiredWinc) {
      return {
        byteLength: safeBytes,
        freeTierEligible: false,
        requiredWinc: requiredWinc.toString(),
        availableWinc: availableWinc.toString(),
        deficitWinc: '0',
        needsTopUp: false,
      };
    }

    const deficitWinc = requiredWinc - availableWinc;
    let estimatedEthWei: string | undefined;
    try {
      const rate = await client.getWincForToken({ tokenAmount: ONE_ETH_WEI.toString() });
      const wincPerEth = parseBigIntSafe(rate.winc);
      if (wincPerEth > 0n) {
        const rawWei = (deficitWinc * ONE_ETH_WEI + wincPerEth - 1n) / wincPerEth;
        const bufferedWei = (rawWei * 115n + 99n) / 100n;
        estimatedEthWei = (bufferedWei < MIN_TOP_UP_WEI ? MIN_TOP_UP_WEI : bufferedWei).toString();
      }
    } catch {
      estimatedEthWei = undefined;
    }

    return {
      byteLength: safeBytes,
      freeTierEligible: false,
      requiredWinc: requiredWinc.toString(),
      availableWinc: availableWinc.toString(),
      deficitWinc: deficitWinc.toString(),
      needsTopUp: true,
      ...(estimatedEthWei !== undefined ? { estimatedEthWei } : {}),
    };
  }

  /**
   * Funds Turbo upload credits directly from the Keeper's Base ETH balance.
   */
  async topUpTurboWithBaseEth(
    signer: KeeperSigner,
    ethWei: bigint,
  ): Promise<{ id: string; winc: string }> {
    if (ethWei <= 0n) {
      throw new Error('Storage credit deposit amount must be greater than zero.');
    }
    const { TurboFactory } = await this.loadTurboSdk();
    const turbo = TurboFactory.authenticated({
      walletAdapter: createKeeperEthereumWalletAdapter(signer),
      token: DEFAULT_TURBO_TOKEN,
      paymentServiceConfig: { url: this.paymentUrl },
      uploadServiceConfig: { url: this.uploadUrl },
      gatewayUrl: this.baseRpcUrl,
    });

    const result = await turbo.topUpWithTokens({
      tokenAmount: ethWei.toString(),
    });
    return {
      id: result.id,
      winc: result.winc,
    };
  }

  async uploadEncryptedRelic(
    bytes: Uint8Array,
    options?: ArweaveUploadOptions,
  ): Promise<ArweaveUploadResult> {
    if (options?.signer === undefined) {
      throw new Error('Please sign in as Keeper before uploading this encrypted archive.');
    }
    const { TurboFactory } = await this.loadTurboSdk();
    const turbo = TurboFactory.authenticated({
      walletAdapter: createKeeperEthereumWalletAdapter(options.signer),
      token: DEFAULT_TURBO_TOKEN,
      paymentServiceConfig: { url: this.paymentUrl },
      uploadServiceConfig: { url: this.uploadUrl },
      gatewayUrl: this.baseRpcUrl,
    });

    const payload = tightCopyBytes(bytes);

    try {
      const response = await turbo.uploadFile({
        fileStreamFactory: () =>
          new Blob([toArrayBuffer(payload)], { type: 'application/octet-stream' }).stream(),
        fileSizeFactory: () => payload.byteLength,
        dataItemOpts: {
          tags: QUIET_MONUMENT_ANS104_TAGS.map((tag) => ({ name: tag.name, value: tag.value })),
        },
        events: {
          onUploadProgress: ({ totalBytes, processedBytes }) => {
            if (totalBytes > 0) {
              const pct = Math.min(100, Math.max(0, Math.round((processedBytes / totalBytes) * 100)));
              options.onProgress?.(pct);
            }
          },
        },
      });

      options.onProgress?.(100);
      const txId = response.id;
      const uri = `ar://${txId}`;
      const gatewayUrl = buildArweaveGatewayUrl(uri, this.gatewayUrl) ?? `${this.gatewayUrl}/${txId}`;
      return { uri, txId, gatewayUrl };
    } catch (err) {
      if (isInsufficientCreditsError(err)) {
        throw new InsufficientStorageCreditsError();
      }
      throw err;
    }
  }

  async fetchEncryptedRelic(uri: string): Promise<Uint8Array> {
    const trimmed = uri.trim();
    if (trimmed.startsWith('ar://local-')) {
      const localBytes = await idbGet<Uint8Array>('arweave_blobs', trimmed);
      if (localBytes === null) {
        throw new Error(`Sandbox Arweave archive not found for "${trimmed}".`);
      }
      return localBytes;
    }

    let endpoints: string[];
    if (trimmed.startsWith('ar://')) {
      const txId = trimmed.slice('ar://'.length).replace(/^\/+/, '');
      if (!TX_ID_REGEX.test(txId)) {
        throw new Error(`Invalid Arweave transaction pointer "${trimmed}".`);
      }
      endpoints = this.fallbackGateways.map((gw) => `${gw}/${txId}`);
    } else if (trimmed.startsWith('https://')) {
      endpoints = [trimmed];
    } else {
      throw new Error(`Unsupported Arweave URI "${trimmed}".`);
    }

    let lastError: Error | null = null;
    for (const endpoint of endpoints) {
      try {
        const response = await this.fetchFn(endpoint, {
          method: 'GET',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
        if (!response.ok) {
          lastError = new Error(`Arweave gateway returned HTTP ${response.status}.`);
          continue;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!hasRlc1MagicHeader(bytes)) {
          lastError = new Error(
            'The Arweave gateway returned a non-archive response (missing RLC1 header).',
          );
          continue;
        }
        return tightCopyBytes(bytes);
      } catch (err) {
        lastError =
          err instanceof Error ? err : new Error('Could not reach the Arweave gateway.');
      }
    }

    throw lastError ?? new Error('Could not retrieve the encrypted archive from Arweave.');
  }
}

export const defaultArweaveStorage: ArweaveStorageAdapter = new LocalSandboxArweaveAdapter();

let cachedLiveAdapter: { key: string; adapter: TurboArweaveStorageAdapter } | null = null;

export function getActiveArweaveStorage(
  config: NetworkConfig = getActiveNetworkConfig(),
): ArweaveStorageAdapter {
  if (config.arweaveMode === 'sandbox') {
    return defaultArweaveStorage;
  }

  const baseRpcUrl =
    config.arweaveMode === 'turbo-mainnet' && config.mode !== 'base-sepolia'
      ? BASE_MAINNET_RPC_URL
      : config.rpcUrl;

  const cacheKey = [
    config.arweaveMode,
    config.turboUploadUrl,
    config.turboPaymentUrl,
    config.arweaveGatewayUrl,
    config.arweaveFallbackGateways.join(','),
    baseRpcUrl,
  ].join('|');

  if (cachedLiveAdapter?.key === cacheKey) {
    return cachedLiveAdapter.adapter;
  }

  const adapter = new TurboArweaveStorageAdapter({
    arweaveMode: config.arweaveMode,
    uploadUrl: config.turboUploadUrl,
    paymentUrl: config.turboPaymentUrl,
    gatewayUrl: config.arweaveGatewayUrl,
    fallbackGateways: config.arweaveFallbackGateways,
    baseRpcUrl,
  });
  cachedLiveAdapter = { key: cacheKey, adapter };
  return adapter;
}
