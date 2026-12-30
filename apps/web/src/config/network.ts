import { defineChain, type Chain } from 'viem';
import { base, baseSepolia } from 'viem/chains';

export const BASE_SEPOLIA_CHAIN_ID = 84532 as const;
export const BASE_SEPOLIA_CHAIN_ID_HEX = '0x14a34' as const;
export const DEFAULT_BASE_SEPOLIA_RPC_URL = 'https://sepolia.base.org' as const;
export const BASE_SEPOLIA_EXPLORER_URL = 'https://sepolia.basescan.org' as const;
export const DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS =
  '0x40F12D8EBE4Fd32F665Db316170E0D0e8C013B11' as const;

export const BASE_MAINNET_CHAIN_ID = 8453 as const;
export const BASE_MAINNET_CHAIN_ID_HEX = '0x2105' as const;
export const DEFAULT_BASE_MAINNET_RPC_URL = 'https://mainnet.base.org' as const;
export const BASE_MAINNET_EXPLORER_URL = 'https://basescan.org' as const;

export const TURBO_SANDBOX_UPLOAD_URL = 'https://upload.services.ar-io.dev' as const;
export const TURBO_SANDBOX_PAYMENT_URL = 'https://payment.services.ar-io.dev' as const;
export const TURBO_SANDBOX_GATEWAY_URL = 'https://ar-io.dev' as const;

export const TURBO_MAINNET_UPLOAD_URL = 'https://upload.ardrive.io' as const;
export const TURBO_MAINNET_PAYMENT_URL = 'https://payment.ardrive.io' as const;
export const TURBO_MAINNET_GATEWAY_URL = 'https://arweave.net' as const;

export const ARWEAVE_MAINNET_FALLBACK_GATEWAYS = [
  TURBO_MAINNET_GATEWAY_URL,
  TURBO_SANDBOX_GATEWAY_URL,
  'https://g8way.io',
] as const;

export const DEFAULT_TURBO_TOKEN = 'base-eth' as const;

export const ZEROG_GALILEO_CHAIN_ID = 16602 as const;
export const ZEROG_GALILEO_CHAIN_ID_HEX = '0x40da' as const;
export const ZEROG_GALILEO_RPC_URL = 'https://evmrpc-testnet.0g.ai' as const;
export const ZEROG_GALILEO_INDEXER_URL =
  'https://indexer-storage-testnet-turbo.0g.ai' as const;
export const ZEROG_GALILEO_EXPLORER_URL = 'https://chainscan-galileo.0g.ai' as const;
export const ZEROG_GALILEO_FAUCET_URL = 'https://faucet.0g.ai' as const;
export const DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI = 105 as const;
export const MIN_CAPPED_ZEROG_MAX_FEE_WEI = 1_000_000_000n;

export const ZEROG_MAINNET_CHAIN_ID = 16661 as const;
export const ZEROG_MAINNET_CHAIN_ID_HEX = '0x4115' as const;
export const ZEROG_MAINNET_RPC_URL = 'https://evmrpc.0g.ai' as const;
export const ZEROG_MAINNET_INDEXER_URL = 'https://indexer-storage-turbo.0g.ai' as const;
export const ZEROG_MAINNET_EXPLORER_URL = 'https://chainscan.0g.ai' as const;

export const zeroGGalileoChain = defineChain({
  id: ZEROG_GALILEO_CHAIN_ID,
  name: '0G Galileo Testnet',
  nativeCurrency: { name: '0G', symbol: '0G', decimals: 18 },
  rpcUrls: {
    default: { http: [ZEROG_GALILEO_RPC_URL] },
  },
  blockExplorers: {
    default: { name: '0G ChainScan', url: ZEROG_GALILEO_EXPLORER_URL },
  },
  testnet: true,
});

export const zeroGMainnetChain = defineChain({
  id: ZEROG_MAINNET_CHAIN_ID,
  name: '0G Mainnet',
  nativeCurrency: { name: '0G', symbol: '0G', decimals: 18 },
  rpcUrls: {
    default: { http: [ZEROG_MAINNET_RPC_URL] },
  },
  blockExplorers: {
    default: { name: '0G ChainScan', url: ZEROG_MAINNET_EXPLORER_URL },
  },
});

export type RegistryMode = 'sandbox' | 'base-sepolia' | 'base';
export type ArweaveMode = 'sandbox' | 'turbo-sandbox' | 'turbo-mainnet';
export type ZeroGMode = 'sandbox' | 'galileo' | 'mainnet';

export interface NetworkConfig {
  readonly mode: RegistryMode;
  readonly isTestnet: boolean;
  readonly chainId: typeof BASE_SEPOLIA_CHAIN_ID | typeof BASE_MAINNET_CHAIN_ID;
  readonly chainIdHex: typeof BASE_SEPOLIA_CHAIN_ID_HEX | typeof BASE_MAINNET_CHAIN_ID_HEX;
  readonly chainName: 'Base Sepolia' | 'Base';
  readonly rpcUrl: string;
  readonly registryAddress: `0x${string}` | null;
  readonly explorerBaseUrl: string;
  readonly privyAppId: string | null;
  readonly arweaveMode: ArweaveMode;
  readonly arweaveGatewayUrl: string;
  readonly arweaveFallbackGateways: readonly string[];
  readonly turboUploadUrl: string;
  readonly turboPaymentUrl: string;
  readonly turboToken: typeof DEFAULT_TURBO_TOKEN;
  readonly zeroGMode: ZeroGMode;
  readonly zeroGChainId: number;
  readonly zeroGChainName: string;
  readonly zeroGRpcUrl: string;
  readonly zeroGIndexerUrl: string;
  readonly zeroGExplorerUrl: string;
  readonly zeroGMaxPriorityFeeGwei: number | null;
}

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export interface RawNetworkEnv {
  readonly MODE?: string;
  readonly VITE_REGISTRY_MODE?: string;
  readonly VITE_NETWORK_MODE?: string;
  readonly VITE_BASE_SEPOLIA_RPC_URL?: string;
  readonly VITE_BASE_RPC_URL?: string;
  readonly VITE_BASE_EXPLORER_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_PRIVY_APP_ID?: string;
  readonly VITE_ARWEAVE_MODE?: string;
  readonly VITE_ARWEAVE_GATEWAY_URL?: string;
  readonly VITE_TURBO_UPLOAD_URL?: string;
  readonly VITE_TURBO_PAYMENT_URL?: string;
  readonly VITE_0G_MODE?: string;
  readonly VITE_0G_CHAIN_ID?: string;
  readonly VITE_0G_RPC_URL?: string;
  readonly VITE_0G_INDEXER_URL?: string;
  readonly VITE_0G_EXPLORER_URL?: string;
  readonly VITE_0G_MAX_PRIORITY_FEE_GWEI?: string;
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function resolveArweaveUrl(rawValue: string | undefined, fallback: string): string {
  const trimmed = rawValue?.trim();
  if (trimmed !== undefined && trimmed.length > 0) {
    return stripTrailingSlashes(trimmed);
  }
  return stripTrailingSlashes(fallback);
}

function parsePositiveInt(rawValue: string | undefined, fallback: number): number {
  const trimmed = rawValue?.trim();
  if (trimmed !== undefined && /^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallback;
}

function resolveZeroGMaxPriorityFeeGwei(
  rawValue: string | undefined,
  zeroGMode: ZeroGMode,
): number | null {
  const fallback =
    zeroGMode === 'galileo' ? DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI : null;
  if (rawValue === undefined) {
    return fallback;
  }
  const trimmed = rawValue.trim().toLowerCase();
  if (trimmed.length === 0) {
    return fallback;
  }
  if (trimmed === '0' || trimmed === 'none' || trimmed === 'off') {
    return null;
  }
  const parsed = Number(trimmed);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return fallback;
}

export interface CappedZeroGFees {
  readonly maxPriorityFeePerGas: bigint;
  readonly maxFeePerGas: bigint;
  readonly wasCapped: boolean;
}

/**
 * Clamps an inflated 0G RPC priority-fee suggestion (e.g. Galileo's 2000 gwei oracle spike
 * while baseFeePerGas is ~7 wei) to a sane EIP-1559 fee cap when configured.
 */
export function computeCappedZeroGFees(params: {
  baseFeeWei: bigint;
  rpcPriorityFeeWei: bigint;
  capPriorityFeeGwei: number | null;
}): CappedZeroGFees {
  const safeBaseFee = params.baseFeeWei > 0n ? params.baseFeeWei : 0n;
  const safeRpcPriority = params.rpcPriorityFeeWei > 0n ? params.rpcPriorityFeeWei : 0n;

  if (
    params.capPriorityFeeGwei !== null &&
    Number.isFinite(params.capPriorityFeeGwei) &&
    params.capPriorityFeeGwei > 0
  ) {
    const capWei = BigInt(Math.round(params.capPriorityFeeGwei * 1e9));
    if (safeRpcPriority > capWei) {
      const maxPriorityFeePerGas = capWei;
      let maxFeePerGas = safeBaseFee * 2n + maxPriorityFeePerGas;
      const minSum = maxPriorityFeePerGas + safeBaseFee;
      if (maxFeePerGas < minSum) {
        maxFeePerGas = minSum;
      }
      if (maxFeePerGas < MIN_CAPPED_ZEROG_MAX_FEE_WEI) {
        maxFeePerGas = MIN_CAPPED_ZEROG_MAX_FEE_WEI;
      }
      return { maxPriorityFeePerGas, maxFeePerGas, wasCapped: true };
    }
  }

  return {
    maxPriorityFeePerGas: safeRpcPriority,
    maxFeePerGas: safeBaseFee * 2n + safeRpcPriority,
    wasCapped: false,
  };
}

function dedupeGateways(gateways: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const gw of gateways) {
    const normalized = stripTrailingSlashes(gw.trim());
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export function resolveNetworkConfig(rawEnv: RawNetworkEnv = import.meta.env): NetworkConfig {
  const sepoliaRpcCandidate = rawEnv.VITE_BASE_SEPOLIA_RPC_URL?.trim();
  const baseRpcCandidate = rawEnv.VITE_BASE_RPC_URL?.trim();
  const explorerCandidate = rawEnv.VITE_BASE_EXPLORER_URL?.trim();

  const addressCandidate = rawEnv.VITE_REGISTRY_ADDRESS?.trim();
  const hasValidAddress =
    addressCandidate !== undefined && EVM_ADDRESS_REGEX.test(addressCandidate);

  const privyCandidate = rawEnv.VITE_PRIVY_APP_ID?.trim();
  const privyAppId =
    privyCandidate !== undefined && privyCandidate.length > 0 ? privyCandidate : null;

  const requestedRegistryMode = (
    rawEnv.VITE_REGISTRY_MODE ?? rawEnv.VITE_NETWORK_MODE
  )
    ?.trim()
    .toLowerCase();
  const requestedArweaveMode = rawEnv.VITE_ARWEAVE_MODE?.trim().toLowerCase();
  const requestedZeroGMode = rawEnv.VITE_0G_MODE?.trim().toLowerCase();

  let arweaveMode: ArweaveMode = 'sandbox';
  if (rawEnv.MODE !== 'test') {
    if (requestedArweaveMode === 'turbo-sandbox') {
      arweaveMode = 'turbo-sandbox';
    } else if (requestedArweaveMode === 'turbo-mainnet') {
      arweaveMode = 'turbo-mainnet';
    }
  }

  let zeroGMode: ZeroGMode = 'sandbox';
  if (rawEnv.MODE !== 'test') {
    if (requestedZeroGMode === 'galileo') {
      zeroGMode = 'galileo';
    } else if (requestedZeroGMode === 'mainnet') {
      zeroGMode = 'mainnet';
    }
  }

  const isMainnetStorage = arweaveMode === 'turbo-mainnet';
  const arweaveGatewayUrl = resolveArweaveUrl(
    rawEnv.VITE_ARWEAVE_GATEWAY_URL,
    isMainnetStorage ? TURBO_MAINNET_GATEWAY_URL : TURBO_SANDBOX_GATEWAY_URL,
  );
  const turboUploadUrl = resolveArweaveUrl(
    rawEnv.VITE_TURBO_UPLOAD_URL,
    isMainnetStorage ? TURBO_MAINNET_UPLOAD_URL : TURBO_SANDBOX_UPLOAD_URL,
  );
  const turboPaymentUrl = resolveArweaveUrl(
    rawEnv.VITE_TURBO_PAYMENT_URL,
    isMainnetStorage ? TURBO_MAINNET_PAYMENT_URL : TURBO_SANDBOX_PAYMENT_URL,
  );
  const arweaveFallbackGateways = isMainnetStorage
    ? dedupeGateways([arweaveGatewayUrl, ...ARWEAVE_MAINNET_FALLBACK_GATEWAYS])
    : dedupeGateways([arweaveGatewayUrl, TURBO_SANDBOX_GATEWAY_URL]);

  const isZeroGMainnet = zeroGMode === 'mainnet';
  const zeroGChainId = parsePositiveInt(
    rawEnv.VITE_0G_CHAIN_ID,
    isZeroGMainnet ? ZEROG_MAINNET_CHAIN_ID : ZEROG_GALILEO_CHAIN_ID,
  );
  const zeroGChainName = isZeroGMainnet ? '0G Mainnet' : '0G Galileo Testnet';
  const zeroGRpcUrl = resolveArweaveUrl(
    rawEnv.VITE_0G_RPC_URL,
    isZeroGMainnet ? ZEROG_MAINNET_RPC_URL : ZEROG_GALILEO_RPC_URL,
  );
  const zeroGIndexerUrl = resolveArweaveUrl(
    rawEnv.VITE_0G_INDEXER_URL,
    isZeroGMainnet ? ZEROG_MAINNET_INDEXER_URL : ZEROG_GALILEO_INDEXER_URL,
  );
  const zeroGExplorerUrl = resolveArweaveUrl(
    rawEnv.VITE_0G_EXPLORER_URL,
    isZeroGMainnet ? ZEROG_MAINNET_EXPLORER_URL : ZEROG_GALILEO_EXPLORER_URL,
  );
  const zeroGMaxPriorityFeeGwei = resolveZeroGMaxPriorityFeeGwei(
    rawEnv.VITE_0G_MAX_PRIORITY_FEE_GWEI,
    zeroGMode,
  );

  const sepoliaRpcUrl =
    sepoliaRpcCandidate !== undefined && sepoliaRpcCandidate.length > 0
      ? sepoliaRpcCandidate
      : DEFAULT_BASE_SEPOLIA_RPC_URL;
  const sepoliaExplorerUrl =
    explorerCandidate !== undefined && explorerCandidate.length > 0
      ? stripTrailingSlashes(explorerCandidate)
      : BASE_SEPOLIA_EXPLORER_URL;

  const isLiveBaseMainnet =
    rawEnv.MODE !== 'test' && requestedRegistryMode === 'base' && hasValidAddress;
  const isLiveBaseSepolia =
    rawEnv.MODE !== 'test' && requestedRegistryMode === 'base-sepolia' && hasValidAddress;

  if (isLiveBaseMainnet) {
    const rpcUrl =
      baseRpcCandidate !== undefined && baseRpcCandidate.length > 0
        ? baseRpcCandidate
        : DEFAULT_BASE_MAINNET_RPC_URL;
    const explorerBaseUrl =
      explorerCandidate !== undefined && explorerCandidate.length > 0
        ? stripTrailingSlashes(explorerCandidate)
        : BASE_MAINNET_EXPLORER_URL;

    return {
      mode: 'base',
      isTestnet: false,
      chainId: BASE_MAINNET_CHAIN_ID,
      chainIdHex: BASE_MAINNET_CHAIN_ID_HEX,
      chainName: 'Base',
      rpcUrl,
      registryAddress: addressCandidate as `0x${string}`,
      explorerBaseUrl,
      privyAppId,
      arweaveMode,
      arweaveGatewayUrl,
      arweaveFallbackGateways,
      turboUploadUrl,
      turboPaymentUrl,
      turboToken: DEFAULT_TURBO_TOKEN,
      zeroGMode,
      zeroGChainId,
      zeroGChainName,
      zeroGRpcUrl,
      zeroGIndexerUrl,
      zeroGExplorerUrl,
      zeroGMaxPriorityFeeGwei,
    };
  }

  if (!isLiveBaseSepolia) {
    return {
      mode: 'sandbox',
      isTestnet: true,
      chainId: BASE_SEPOLIA_CHAIN_ID,
      chainIdHex: BASE_SEPOLIA_CHAIN_ID_HEX,
      chainName: 'Base Sepolia',
      rpcUrl: sepoliaRpcUrl,
      registryAddress: null,
      explorerBaseUrl: sepoliaExplorerUrl,
      privyAppId,
      arweaveMode,
      arweaveGatewayUrl,
      arweaveFallbackGateways,
      turboUploadUrl,
      turboPaymentUrl,
      turboToken: DEFAULT_TURBO_TOKEN,
      zeroGMode,
      zeroGChainId,
      zeroGChainName,
      zeroGRpcUrl,
      zeroGIndexerUrl,
      zeroGExplorerUrl,
      zeroGMaxPriorityFeeGwei,
    };
  }

  return {
    mode: 'base-sepolia',
    isTestnet: true,
    chainId: BASE_SEPOLIA_CHAIN_ID,
    chainIdHex: BASE_SEPOLIA_CHAIN_ID_HEX,
    chainName: 'Base Sepolia',
    rpcUrl: sepoliaRpcUrl,
    registryAddress: addressCandidate as `0x${string}`,
    explorerBaseUrl: sepoliaExplorerUrl,
    privyAppId,
    arweaveMode,
    arweaveGatewayUrl,
    arweaveFallbackGateways,
    turboUploadUrl,
    turboPaymentUrl,
    turboToken: DEFAULT_TURBO_TOKEN,
    zeroGMode,
    zeroGChainId,
    zeroGChainName,
    zeroGRpcUrl,
    zeroGIndexerUrl,
    zeroGExplorerUrl,
    zeroGMaxPriorityFeeGwei,
  };
}

export function getActiveNetworkConfig(): NetworkConfig {
  return resolveNetworkConfig();
}

export function getActiveRegistryChain(
  config: NetworkConfig = getActiveNetworkConfig(),
): Chain {
  const defaultChain = config.mode === 'base' ? base : baseSepolia;
  const defaultRpc = defaultChain.rpcUrls.default.http[0];
  const defaultExplorer = defaultChain.blockExplorers.default.url;

  if (config.rpcUrl === defaultRpc && config.explorerBaseUrl === defaultExplorer) {
    return defaultChain;
  }

  return defineChain({
    id: config.chainId,
    name: config.chainName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: {
      default: { http: [config.rpcUrl] },
    },
    blockExplorers: {
      default: { name: defaultChain.blockExplorers.default.name, url: config.explorerBaseUrl },
    },
    testnet: config.isTestnet,
  });
}

export function getActiveZeroGChain(config: NetworkConfig = getActiveNetworkConfig()): Chain {
  const base = config.zeroGMode === 'mainnet' ? zeroGMainnetChain : zeroGGalileoChain;
  if (
    config.zeroGChainId === base.id &&
    config.zeroGRpcUrl === base.rpcUrls.default.http[0] &&
    config.zeroGExplorerUrl === base.blockExplorers.default.url
  ) {
    return base;
  }
  return defineChain({
    id: config.zeroGChainId,
    name: config.zeroGChainName,
    nativeCurrency: { name: '0G', symbol: '0G', decimals: 18 },
    rpcUrls: {
      default: { http: [config.zeroGRpcUrl] },
    },
    blockExplorers: {
      default: { name: '0G ChainScan', url: config.zeroGExplorerUrl },
    },
    testnet: config.zeroGMode !== 'mainnet',
  });
}

export function buildZeroGExplorerTxUrl(
  txHash: string,
  explorerBaseUrl: string = getActiveNetworkConfig().zeroGExplorerUrl,
): string {
  const base = explorerBaseUrl.replace(/\/+$/, '');
  return `${base}/tx/${txHash}`;
}

export function buildArweaveGatewayUrl(
  uri: string,
  gatewayBaseUrl: string = TURBO_SANDBOX_GATEWAY_URL,
): string | null {
  const trimmed = uri.trim();
  if (!trimmed.startsWith('ar://') || trimmed.startsWith('ar://local-')) {
    return null;
  }
  const txId = trimmed.slice('ar://'.length).replace(/^\/+/, '');
  if (txId.length === 0) {
    return null;
  }
  return `${stripTrailingSlashes(gatewayBaseUrl)}/${txId}`;
}

export function buildTxExplorerUrl(
  txHash: string,
  explorerBaseUrl: string = getActiveNetworkConfig().explorerBaseUrl,
): string {
  const base = explorerBaseUrl.replace(/\/+$/, '');
  return `${base}/tx/${txHash}`;
}

export function buildAddressExplorerUrl(
  address: string,
  explorerBaseUrl: string = getActiveNetworkConfig().explorerBaseUrl,
): string {
  const base = explorerBaseUrl.replace(/\/+$/, '');
  return `${base}/address/${address}`;
}

export function formatShortAddress(address: string, separator = '…'): string {
  if (address.length < 10) {
    return address;
  }
  return `${address.slice(0, 6)}${separator}${address.slice(-4)}`;
}
