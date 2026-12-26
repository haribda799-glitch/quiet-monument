export const BASE_SEPOLIA_CHAIN_ID = 84532 as const;
export const BASE_SEPOLIA_CHAIN_ID_HEX = '0x14a34' as const;
export const DEFAULT_BASE_SEPOLIA_RPC_URL = 'https://sepolia.base.org' as const;
export const BASE_SEPOLIA_EXPLORER_URL = 'https://sepolia.basescan.org' as const;
export const DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS =
  '0xBD1589A71e4262d6A8B8BB5d6bC202205117AE2e' as const;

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

export type RegistryMode = 'sandbox' | 'base-sepolia';
export type ArweaveMode = 'sandbox' | 'turbo-sandbox' | 'turbo-mainnet';

export interface NetworkConfig {
  readonly mode: RegistryMode;
  readonly chainId: typeof BASE_SEPOLIA_CHAIN_ID;
  readonly chainIdHex: typeof BASE_SEPOLIA_CHAIN_ID_HEX;
  readonly chainName: 'Base Sepolia';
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
}

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export interface RawNetworkEnv {
  readonly MODE?: string;
  readonly VITE_REGISTRY_MODE?: string;
  readonly VITE_BASE_SEPOLIA_RPC_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_PRIVY_APP_ID?: string;
  readonly VITE_ARWEAVE_MODE?: string;
  readonly VITE_ARWEAVE_GATEWAY_URL?: string;
  readonly VITE_TURBO_UPLOAD_URL?: string;
  readonly VITE_TURBO_PAYMENT_URL?: string;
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
  const rpcCandidate = rawEnv.VITE_BASE_SEPOLIA_RPC_URL?.trim();
  const rpcUrl =
    rpcCandidate !== undefined && rpcCandidate.length > 0
      ? rpcCandidate
      : DEFAULT_BASE_SEPOLIA_RPC_URL;

  const addressCandidate = rawEnv.VITE_REGISTRY_ADDRESS?.trim();
  const hasValidAddress =
    addressCandidate !== undefined && EVM_ADDRESS_REGEX.test(addressCandidate);

  const privyCandidate = rawEnv.VITE_PRIVY_APP_ID?.trim();
  const privyAppId =
    privyCandidate !== undefined && privyCandidate.length > 0 ? privyCandidate : null;

  const requestedRegistryMode = rawEnv.VITE_REGISTRY_MODE?.trim().toLowerCase();
  const requestedArweaveMode = rawEnv.VITE_ARWEAVE_MODE?.trim().toLowerCase();

  let arweaveMode: ArweaveMode = 'sandbox';
  if (rawEnv.MODE !== 'test') {
    if (requestedArweaveMode === 'turbo-sandbox') {
      arweaveMode = 'turbo-sandbox';
    } else if (requestedArweaveMode === 'turbo-mainnet') {
      arweaveMode = 'turbo-mainnet';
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

  if (rawEnv.MODE === 'test' || requestedRegistryMode !== 'base-sepolia' || !hasValidAddress) {
    return {
      mode: 'sandbox',
      chainId: BASE_SEPOLIA_CHAIN_ID,
      chainIdHex: BASE_SEPOLIA_CHAIN_ID_HEX,
      chainName: 'Base Sepolia',
      rpcUrl,
      registryAddress: null,
      explorerBaseUrl: BASE_SEPOLIA_EXPLORER_URL,
      privyAppId,
      arweaveMode,
      arweaveGatewayUrl,
      arweaveFallbackGateways,
      turboUploadUrl,
      turboPaymentUrl,
      turboToken: DEFAULT_TURBO_TOKEN,
    };
  }

  return {
    mode: 'base-sepolia',
    chainId: BASE_SEPOLIA_CHAIN_ID,
    chainIdHex: BASE_SEPOLIA_CHAIN_ID_HEX,
    chainName: 'Base Sepolia',
    rpcUrl,
    registryAddress: addressCandidate as `0x${string}`,
    explorerBaseUrl: BASE_SEPOLIA_EXPLORER_URL,
    privyAppId,
    arweaveMode,
    arweaveGatewayUrl,
    arweaveFallbackGateways,
    turboUploadUrl,
    turboPaymentUrl,
    turboToken: DEFAULT_TURBO_TOKEN,
  };
}

export function getActiveNetworkConfig(): NetworkConfig {
  return resolveNetworkConfig();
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
  explorerBaseUrl: string = BASE_SEPOLIA_EXPLORER_URL,
): string {
  const base = explorerBaseUrl.replace(/\/+$/, '');
  return `${base}/tx/${txHash}`;
}

export function buildAddressExplorerUrl(
  address: string,
  explorerBaseUrl: string = BASE_SEPOLIA_EXPLORER_URL,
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
