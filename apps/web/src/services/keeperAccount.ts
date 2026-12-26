import { createContext, useContext } from 'react';
import { getAddress } from 'viem';
import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID_HEX,
  BASE_SEPOLIA_EXPLORER_URL,
  DEFAULT_BASE_SEPOLIA_RPC_URL,
} from '../config/network.js';

export interface Eip1193RequestArgs {
  readonly method: string;
  readonly params?: readonly unknown[] | object;
}

export interface Eip1193Provider {
  request(args: Eip1193RequestArgs): Promise<unknown>;
  on?(event: 'accountsChanged' | 'chainChanged', listener: (...args: unknown[]) => void): void;
  removeListener?(
    event: 'accountsChanged' | 'chainChanged',
    listener: (...args: unknown[]) => void,
  ): void;
}

export interface ConnectedKeeperAccount {
  address: `0x${string}`;
  chainId: number;
}

export interface SwitchableKeeperWallet {
  switchChain(targetChainId: number | `0x${string}`): Promise<void>;
  getEthereumProvider(): Promise<Eip1193Provider>;
}

export type KeeperAuthProviderKind = 'privy' | 'sandbox' | 'missing-config';
export type KeeperWalletKind = 'embedded' | 'external';

export interface KeeperWalletOption {
  address: `0x${string}`;
  walletType: KeeperWalletKind;
  walletClientType: string;
  chainId: number | null;
}

export interface KeeperSession {
  ready: boolean;
  authenticated: boolean;
  authProvider: KeeperAuthProviderKind;
  activeAddress: `0x${string}` | null;
  activeWalletType: KeeperWalletKind | null;
  wallets: KeeperWalletOption[];
  chainId: number | null;
  isOnTargetChain: boolean;
  signIn: () => void;
  connectExternalWallet: () => void;
  selectWallet: (address: `0x${string}`) => void;
  switchToBaseSepolia: () => Promise<void>;
  getEip1193Provider: () => Promise<Eip1193Provider>;
  signOut: () => Promise<void>;
}

const DEFAULT_FALLBACK_SESSION: KeeperSession = {
  ready: true,
  authenticated: false,
  authProvider: 'missing-config',
  activeAddress: null,
  activeWalletType: null,
  wallets: [],
  chainId: null,
  isOnTargetChain: false,
  signIn: () => {
    // No-op when KeeperAuthProvider is not mounted.
  },
  connectExternalWallet: () => {
    // No-op when KeeperAuthProvider is not mounted.
  },
  selectWallet: () => {
    // No-op when KeeperAuthProvider is not mounted.
  },
  switchToBaseSepolia: async () => {
    throw new Error('Keeper sign-in is not configured yet.');
  },
  getEip1193Provider: async () => {
    throw new Error('Please sign in as Keeper before issuing an Ownership Deed.');
  },
  signOut: async () => {
    // No-op when KeeperAuthProvider is not mounted.
  },
};

export const KeeperSessionContext = createContext<KeeperSession>(DEFAULT_FALLBACK_SESSION);

export function useKeeperSession(): KeeperSession {
  return useContext(KeeperSessionContext);
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function parseWalletChainId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (trimmed.toLowerCase().startsWith('eip155:')) {
      const decimal = Number.parseInt(trimmed.slice('eip155:'.length), 10);
      return Number.isFinite(decimal) && decimal > 0 ? decimal : null;
    }
    if (trimmed.startsWith('0x') || trimmed.startsWith('0X')) {
      const parsedHex = Number.parseInt(trimmed, 16);
      return Number.isFinite(parsedHex) && parsedHex > 0 ? parsedHex : null;
    }
    const parsedDec = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsedDec) && parsedDec > 0 ? parsedDec : null;
  }
  return null;
}

function parseChainIdValue(raw: unknown): number {
  const parsed = parseWalletChainId(raw);
  if (parsed === null) {
    throw new Error('Could not determine the active network from your Keeper account.');
  }
  return parsed;
}

function extractFirstAccount(raw: unknown): `0x${string}` | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const first = raw[0];
  if (typeof first !== 'string' || first.trim().length === 0) {
    return null;
  }
  return getAddress(first.trim());
}

export function getInjectedProvider(): Eip1193Provider | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const candidate = window.ethereum;
  if (candidate !== undefined && typeof candidate.request === 'function') {
    return candidate;
  }
  return null;
}

export function hasInjectedProvider(provider?: Eip1193Provider | null): boolean {
  if (provider !== undefined) {
    return provider !== null && typeof provider.request === 'function';
  }
  return getInjectedProvider() !== null;
}

export function extractProviderErrorCode(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) {
    return undefined;
  }

  const record = err as {
    code?: unknown;
    data?: { originalError?: { code?: unknown } };
    cause?: unknown;
  };

  if (typeof record.code === 'number') {
    return record.code;
  }
  if (typeof record.data?.originalError?.code === 'number') {
    return record.data.originalError.code;
  }
  if (record.cause !== undefined && record.cause !== err) {
    return extractProviderErrorCode(record.cause);
  }
  return undefined;
}

function collectErrorText(err: unknown, depth = 0): string {
  if (depth > 4 || err === null || err === undefined) {
    return '';
  }
  if (typeof err === 'string') {
    return err;
  }
  if (typeof err !== 'object') {
    return '';
  }

  const parts: string[] = [];
  const record = err as {
    message?: unknown;
    shortMessage?: unknown;
    details?: unknown;
    data?: { message?: unknown; originalError?: { message?: unknown } };
    cause?: unknown;
  };

  if (typeof record.message === 'string') parts.push(record.message);
  if (typeof record.shortMessage === 'string') parts.push(record.shortMessage);
  if (typeof record.details === 'string') parts.push(record.details);
  if (typeof record.data?.message === 'string') parts.push(record.data.message);
  if (typeof record.data?.originalError?.message === 'string') {
    parts.push(record.data.originalError.message);
  }
  if (record.cause !== undefined && record.cause !== err) {
    const nested = collectErrorText(record.cause, depth + 1);
    if (nested.length > 0) parts.push(nested);
  }
  return parts.join(' | ');
}

function getErrorMessageText(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string') {
      return msg;
    }
  }
  if (typeof err === 'string') {
    return err;
  }
  return '';
}

/**
 * Detects EIP-1193 error `4902` as well as external-wallet unrecognized-chain errors
 * (e.g. Rabby throwing `"Unrecognized chain ID \"0x14a34\""` without code `4902`).
 */
export function isUnrecognizedChainError(err: unknown): boolean {
  if (extractProviderErrorCode(err) === 4902) {
    return true;
  }
  const combined = collectErrorText(err);
  return /unrecognized chain|unknown chain|chain .* not added|try adding the chain|wallet_addEthereumChain|\b4902\b/i.test(
    combined,
  );
}

export function formatKeeperProviderError(err: unknown): string {
  if (err instanceof Error && err.name === 'InsufficientStorageCreditsError') {
    return err.message;
  }

  const code = extractProviderErrorCode(err);
  const rawMessage = getErrorMessageText(err);
  const combined = collectErrorText(err);

  if (
    code === 4001 ||
    /user rejected|denied transaction|rejected the request|user denied/i.test(combined)
  ) {
    return 'Confirmation was cancelled in your Keeper account. No changes were sealed.';
  }

  if (/insufficient funds|exceeds the balance|insufficient balance/i.test(combined)) {
    return 'Your Keeper account on Base Sepolia needs a small amount of test ETH to cover the network registration fee.';
  }

  if (rawMessage.trim().length === 0) {
    return 'Could not complete confirmation with your Keeper account. Please try again.';
  }

  // Strip verbose RPC details / JSON payloads and avoid exposing crypto jargon.
  const firstLine = rawMessage.split('\n')[0]?.trim() ?? '';
  if (
    firstLine.length === 0 ||
    firstLine.length > 180 ||
    firstLine.includes('{') ||
    /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/i.test(firstLine)
  ) {
    return 'Could not complete confirmation with your Keeper account. Please check your connection and try again.';
  }

  return firstLine;
}

export async function addBaseSepoliaChain(
  provider: Eip1193Provider,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  await provider.request({
    method: 'wallet_addEthereumChain',
    params: [
      {
        chainId: BASE_SEPOLIA_CHAIN_ID_HEX,
        chainName: 'Base Sepolia',
        nativeCurrency: {
          name: 'Ether',
          symbol: 'ETH',
          decimals: 18,
        },
        rpcUrls: [rpcUrl],
        blockExplorerUrls: [BASE_SEPOLIA_EXPLORER_URL],
      },
    ],
  });
}

/**
 * Reads the already-authorized Keeper account via `eth_accounts`.
 * NEVER prompts the user on page load.
 */
export async function getConnectedKeeperAccount(
  provider?: Eip1193Provider | null,
): Promise<ConnectedKeeperAccount | null> {
  const activeProvider = provider === undefined ? getInjectedProvider() : provider;
  if (activeProvider === null) {
    return null;
  }

  const accounts = await activeProvider.request({ method: 'eth_accounts' });
  const address = extractFirstAccount(accounts);
  if (address === null) {
    return null;
  }

  const rawChainId = await activeProvider.request({ method: 'eth_chainId' });
  const chainId = parseChainIdValue(rawChainId);
  return { address, chainId };
}

/**
 * Ensures an EIP-1193 provider is connected to Base Sepolia (`0x14a34`).
 * Falls back to `wallet_addEthereumChain` on code `4902` or unrecognized-chain errors.
 */
export async function ensureBaseSepoliaChain(
  provider: Eip1193Provider,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: BASE_SEPOLIA_CHAIN_ID_HEX }],
    });
  } catch (err) {
    const code = extractProviderErrorCode(err);
    if (code === 4001) {
      throw new Error('Switching to Base Sepolia was cancelled.');
    }
    if (!isUnrecognizedChainError(err)) {
      throw new Error(formatKeeperProviderError(err));
    }

    try {
      await addBaseSepoliaChain(provider, rpcUrl);
    } catch (addErr) {
      const addCode = extractProviderErrorCode(addErr);
      if (addCode === 4001) {
        throw new Error('Switching to Base Sepolia was cancelled.');
      }
      throw new Error(formatKeeperProviderError(addErr));
    }
  }
}

/**
 * Switches a Privy `ConnectedWallet` (embedded or external) to Base Sepolia (`84532`).
 * If an external extension (such as Rabby) throws an unrecognized-chain error without
 * code `4902`, registers Base Sepolia via `wallet_addEthereumChain` and retries `switchChain`.
 */
export async function switchPrivyWalletToBaseSepolia(
  wallet: SwitchableKeeperWallet,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  try {
    await wallet.switchChain(BASE_SEPOLIA_CHAIN_ID);
    return;
  } catch (err) {
    const code = extractProviderErrorCode(err);
    if (code === 4001) {
      throw new Error('Switching to Base Sepolia was cancelled.');
    }
    if (!isUnrecognizedChainError(err)) {
      throw new Error(formatKeeperProviderError(err));
    }

    try {
      const provider = await wallet.getEthereumProvider();
      await addBaseSepoliaChain(provider, rpcUrl);
      await wallet.switchChain(BASE_SEPOLIA_CHAIN_ID);
    } catch (retryErr) {
      const retryCode = extractProviderErrorCode(retryErr);
      if (retryCode === 4001) {
        throw new Error('Switching to Base Sepolia was cancelled.');
      }
      throw new Error(formatKeeperProviderError(retryErr));
    }
  }
}
