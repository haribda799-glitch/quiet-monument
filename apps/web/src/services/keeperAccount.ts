import { createContext, useContext } from 'react';
import { getAddress, type Chain } from 'viem';
import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_EXPLORER_URL,
  DEFAULT_BASE_SEPOLIA_RPC_URL,
} from '../config/network.js';

export interface EvmChainTarget {
  readonly id: number;
  readonly name: string;
  readonly nativeCurrency: {
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number;
  };
  readonly rpcUrls: readonly string[];
  readonly blockExplorerUrls?: readonly string[];
}

export function viemChainToTarget(chain: Chain, rpcUrlOverride?: string): EvmChainTarget {
  const rpcUrl = rpcUrlOverride?.trim() || chain.rpcUrls.default.http[0] || '';
  const explorerUrl = chain.blockExplorers?.default.url;
  return {
    id: chain.id,
    name: chain.name,
    nativeCurrency: {
      name: chain.nativeCurrency.name,
      symbol: chain.nativeCurrency.symbol,
      decimals: chain.nativeCurrency.decimals,
    },
    rpcUrls: rpcUrl.length > 0 ? [rpcUrl] : chain.rpcUrls.default.http,
    ...(explorerUrl !== undefined ? { blockExplorerUrls: [explorerUrl] } : {}),
  };
}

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
  readonly chainId?: string | number | null;
  readonly walletClientType?: string;
  switchChain(targetChainId: number | `0x${string}`): Promise<void>;
  getEthereumProvider(): Promise<Eip1193Provider>;
}

export interface SwitchPrivyWalletOptions {
  verifyLiveChainId?: boolean;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

export class KeeperChainSwitchError extends Error {
  readonly targetChainName: string;
  readonly expectedChainId: number;
  readonly actualChainId: number | null;
  readonly technicalDetail: string;

  constructor(params: {
    targetChainName: string;
    expectedChainId: number;
    actualChainId: number | null;
    message?: string;
    technicalDetail?: string;
    cause?: unknown;
  }) {
    const defaultMessage = `Could not switch your account to ${params.targetChainName}. Please try again.`;
    super(
      params.message ?? defaultMessage,
      params.cause !== undefined ? { cause: params.cause } : undefined,
    );
    this.name = 'KeeperChainSwitchError';
    this.targetChainName = params.targetChainName;
    this.expectedChainId = params.expectedChainId;
    this.actualChainId = params.actualChainId;
    this.technicalDetail =
      params.technicalDetail ??
      `Expected expectedChainId=${params.expectedChainId} (${params.targetChainName}), got actualChainId=${String(params.actualChainId)}.`;
  }
}

export function toHexChainId(chainId: number): `0x${string}` {
  return `0x${chainId.toString(16)}`;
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
  switchToBaseSepolia: () => Promise<Eip1193Provider | void>;
  switchToZeroGChain: () => Promise<Eip1193Provider | void>;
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
  switchToZeroGChain: async () => {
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
  if (
    err instanceof Error &&
    (err.name === 'InsufficientStorageCreditsError' ||
      err.name === 'InsufficientZeroGBalanceError' ||
      err.name === 'KeeperChainSwitchError' ||
      err.name === 'ZeroGMirrorError')
  ) {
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
    /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase|network_error|call_exception)\b/i.test(
      firstLine,
    ) ||
    /network changed/i.test(firstLine)
  ) {
    return 'Could not complete confirmation with your Keeper account. Please check your connection and try again.';
  }

  return firstLine;
}

export async function addEvmChain(
  provider: Eip1193Provider,
  target: EvmChainTarget,
): Promise<void> {
  const chainIdHex = toHexChainId(target.id);
  await provider.request({
    method: 'wallet_addEthereumChain',
    params: [
      {
        chainId: chainIdHex,
        chainName: target.name,
        nativeCurrency: {
          name: target.nativeCurrency.name,
          symbol: target.nativeCurrency.symbol,
          decimals: target.nativeCurrency.decimals,
        },
        rpcUrls: [...target.rpcUrls],
        ...(target.blockExplorerUrls !== undefined
          ? { blockExplorerUrls: [...target.blockExplorerUrls] }
          : {}),
      },
    ],
  });
}

export function makeBaseSepoliaTarget(
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): EvmChainTarget {
  return {
    id: BASE_SEPOLIA_CHAIN_ID,
    name: 'Base Sepolia',
    nativeCurrency: {
      name: 'Ether',
      symbol: 'ETH',
      decimals: 18,
    },
    rpcUrls: [rpcUrl],
    blockExplorerUrls: [BASE_SEPOLIA_EXPLORER_URL],
  };
}

export async function addBaseSepoliaChain(
  provider: Eip1193Provider,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  await addEvmChain(provider, makeBaseSepoliaTarget(rpcUrl));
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
 * Ensures an EIP-1193 provider is connected to `target`.
 * Falls back to `wallet_addEthereumChain` on code `4902` or unrecognized-chain errors.
 */
export async function ensureEvmChain(
  provider: Eip1193Provider,
  target: EvmChainTarget,
): Promise<void> {
  const chainIdHex = toHexChainId(target.id);
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainIdHex }],
    });
  } catch (err) {
    const code = extractProviderErrorCode(err);
    if (code === 4001) {
      throw new Error(`Switching to ${target.name} was cancelled.`);
    }
    if (!isUnrecognizedChainError(err)) {
      throw new Error(formatKeeperProviderError(err));
    }

    try {
      await addEvmChain(provider, target);
    } catch (addErr) {
      const addCode = extractProviderErrorCode(addErr);
      if (addCode === 4001) {
        throw new Error(`Switching to ${target.name} was cancelled.`);
      }
      throw new Error(formatKeeperProviderError(addErr));
    }
  }
}

export async function ensureBaseSepoliaChain(
  provider: Eip1193Provider,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  await ensureEvmChain(provider, makeBaseSepoliaTarget(rpcUrl));
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function readLiveProviderChainId(provider: Eip1193Provider): Promise<number | null> {
  try {
    const raw = await provider.request({ method: 'eth_chainId' });
    return parseWalletChainId(raw);
  } catch {
    return null;
  }
}

/**
 * Switches a Privy `ConnectedWallet` (embedded or external) to `target`.
 * Verifies live `eth_chainId` directly on the EIP-1193 provider (never trusting
 * cached `wallet.chainId` alone), falls through to direct `wallet_switchEthereumChain`
 * when needed, polls until the provider matches `target.id`, and returns the verified provider.
 */
export async function switchPrivyWalletToChain(
  wallet: SwitchableKeeperWallet,
  target: EvmChainTarget,
  options: SwitchPrivyWalletOptions = {},
): Promise<Eip1193Provider> {
  const verifyLiveChainId = options.verifyLiveChainId ?? true;

  if (!verifyLiveChainId) {
    try {
      await wallet.switchChain(target.id);
      return await wallet.getEthereumProvider();
    } catch (err) {
      const code = extractProviderErrorCode(err);
      if (code === 4001) {
        throw new Error(`Switching to ${target.name} was cancelled.`);
      }
      if (!isUnrecognizedChainError(err)) {
        throw new Error(formatKeeperProviderError(err));
      }

      try {
        const provider = await wallet.getEthereumProvider();
        await addEvmChain(provider, target);
        await wallet.switchChain(target.id);
        return await wallet.getEthereumProvider();
      } catch (retryErr) {
        const retryCode = extractProviderErrorCode(retryErr);
        if (retryCode === 4001) {
          throw new Error(`Switching to ${target.name} was cancelled.`);
        }
        throw new Error(formatKeeperProviderError(retryErr));
      }
    }
  }

  const pollIntervalMs = options.pollIntervalMs ?? 150;
  const pollTimeoutMs = options.pollTimeoutMs ?? 3_000;
  const targetHex = toHexChainId(target.id);

  const provider = await wallet.getEthereumProvider();
  const liveChainIdBefore = await readLiveProviderChainId(provider);

  console.info('[Quiet Monument · 0G]', 'switchPrivyWalletToChain', {
    targetChainId: target.id,
    walletChainId: wallet.chainId ?? null,
    liveChainIdBefore,
  });

  if (liveChainIdBefore === target.id) {
    console.info('[Quiet Monument · 0G]', 'switchPrivyWalletToChain:verified', {
      targetChainId: target.id,
      walletChainId: wallet.chainId ?? null,
      liveChainIdBefore,
      liveChainIdAfter: liveChainIdBefore,
    });
    return provider;
  }

  // 1) Request chain switch via Privy wallet wrapper (keeping unrecognized-chain fallback).
  try {
    await wallet.switchChain(target.id);
  } catch (err) {
    const code = extractProviderErrorCode(err);
    if (code === 4001) {
      throw new Error(`Switching to ${target.name} was cancelled.`);
    }
    if (!isUnrecognizedChainError(err)) {
      const detail = collectErrorText(err) || getErrorMessageText(err);
      throw new KeeperChainSwitchError({
        targetChainName: target.name,
        expectedChainId: target.id,
        actualChainId: liveChainIdBefore,
        technicalDetail: `wallet.switchChain(${target.id}) failed (expectedChainId=${target.id}, actualChainId=${String(liveChainIdBefore)}): ${detail}`,
        cause: err,
      });
    }

    try {
      await addEvmChain(provider, target);
      await wallet.switchChain(target.id);
    } catch (retryErr) {
      const retryCode = extractProviderErrorCode(retryErr);
      if (retryCode === 4001) {
        throw new Error(`Switching to ${target.name} was cancelled.`);
      }
      const detail = collectErrorText(retryErr) || getErrorMessageText(retryErr);
      throw new KeeperChainSwitchError({
        targetChainName: target.name,
        expectedChainId: target.id,
        actualChainId: liveChainIdBefore,
        technicalDetail: `addEvmChain + wallet.switchChain(${target.id}) failed (expectedChainId=${target.id}, actualChainId=${String(liveChainIdBefore)}): ${detail}`,
        cause: retryErr,
      });
    }
  }

  // 2) Re-fetch provider and verify live eth_chainId directly on it.
  const postProvider = await wallet.getEthereumProvider();
  let liveChainIdAfter = await readLiveProviderChainId(postProvider);

  // 3) If postProvider still reports another chain, switch directly on postProvider.
  if (liveChainIdAfter !== target.id) {
    try {
      await postProvider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: targetHex }],
      });
    } catch (directErr) {
      const code = extractProviderErrorCode(directErr);
      if (code === 4001) {
        throw new Error(`Switching to ${target.name} was cancelled.`);
      }
      if (!isUnrecognizedChainError(directErr)) {
        const detail = collectErrorText(directErr) || getErrorMessageText(directErr);
        throw new KeeperChainSwitchError({
          targetChainName: target.name,
          expectedChainId: target.id,
          actualChainId: liveChainIdAfter,
          technicalDetail: `Direct wallet_switchEthereumChain(${targetHex}) failed (expectedChainId=${target.id}, actualChainId=${String(liveChainIdAfter)}): ${detail}`,
          cause: directErr,
        });
      }

      try {
        await addEvmChain(postProvider, target);
        await postProvider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: targetHex }],
        });
      } catch (addRetryErr) {
        const addRetryCode = extractProviderErrorCode(addRetryErr);
        if (addRetryCode === 4001) {
          throw new Error(`Switching to ${target.name} was cancelled.`);
        }
        const detail = collectErrorText(addRetryErr) || getErrorMessageText(addRetryErr);
        throw new KeeperChainSwitchError({
          targetChainName: target.name,
          expectedChainId: target.id,
          actualChainId: liveChainIdAfter,
          technicalDetail: `Direct addEvmChain + wallet_switchEthereumChain(${targetHex}) failed (expectedChainId=${target.id}, actualChainId=${String(liveChainIdAfter)}): ${detail}`,
          cause: addRetryErr,
        });
      }
    }

    liveChainIdAfter = await readLiveProviderChainId(postProvider);
  }

  // 4) Poll briefly until postProvider reports target.id.
  if (liveChainIdAfter !== target.id) {
    const deadline = Date.now() + pollTimeoutMs;
    while (liveChainIdAfter !== target.id && Date.now() < deadline) {
      await delayMs(pollIntervalMs);
      liveChainIdAfter = await readLiveProviderChainId(postProvider);
    }
  }

  console.info('[Quiet Monument · 0G]', 'switchPrivyWalletToChain:verified', {
    targetChainId: target.id,
    walletChainId: wallet.chainId ?? null,
    liveChainIdBefore,
    liveChainIdAfter,
  });

  if (liveChainIdAfter !== target.id) {
    throw new KeeperChainSwitchError({
      targetChainName: target.name,
      expectedChainId: target.id,
      actualChainId: liveChainIdAfter,
      technicalDetail: `Provider eth_chainId remained at actualChainId=${String(liveChainIdAfter)} instead of expectedChainId=${target.id} (${target.name}, walletClientType=${wallet.walletClientType ?? 'unknown'}).`,
    });
  }

  return postProvider;
}

export async function switchPrivyWalletToBaseSepolia(
  wallet: SwitchableKeeperWallet,
  rpcUrl: string = DEFAULT_BASE_SEPOLIA_RPC_URL,
): Promise<void> {
  await switchPrivyWalletToChain(wallet, makeBaseSepoliaTarget(rpcUrl), {
    verifyLiveChainId: false,
  });
}
