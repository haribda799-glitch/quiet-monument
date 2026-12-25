export const BASE_SEPOLIA_CHAIN_ID = 84532 as const;
export const BASE_SEPOLIA_CHAIN_ID_HEX = '0x14a34' as const;
export const DEFAULT_BASE_SEPOLIA_RPC_URL = 'https://sepolia.base.org' as const;
export const BASE_SEPOLIA_EXPLORER_URL = 'https://sepolia.basescan.org' as const;
export const DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS =
  '0xBD1589A71e4262d6A8B8BB5d6bC202205117AE2e' as const;

export type RegistryMode = 'sandbox' | 'base-sepolia';

export interface NetworkConfig {
  readonly mode: RegistryMode;
  readonly chainId: typeof BASE_SEPOLIA_CHAIN_ID;
  readonly chainIdHex: typeof BASE_SEPOLIA_CHAIN_ID_HEX;
  readonly chainName: 'Base Sepolia';
  readonly rpcUrl: string;
  readonly registryAddress: `0x${string}` | null;
  readonly explorerBaseUrl: string;
  readonly privyAppId: string | null;
}

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export interface RawNetworkEnv {
  readonly MODE?: string;
  readonly VITE_REGISTRY_MODE?: string;
  readonly VITE_BASE_SEPOLIA_RPC_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_PRIVY_APP_ID?: string;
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

  const requestedMode = rawEnv.VITE_REGISTRY_MODE?.trim().toLowerCase();

  if (rawEnv.MODE === 'test' || requestedMode !== 'base-sepolia' || !hasValidAddress) {
    return {
      mode: 'sandbox',
      chainId: BASE_SEPOLIA_CHAIN_ID,
      chainIdHex: BASE_SEPOLIA_CHAIN_ID_HEX,
      chainName: 'Base Sepolia',
      rpcUrl,
      registryAddress: null,
      explorerBaseUrl: BASE_SEPOLIA_EXPLORER_URL,
      privyAppId,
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
  };
}

export function getActiveNetworkConfig(): NetworkConfig {
  return resolveNetworkConfig();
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
