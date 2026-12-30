import { createContext, useContext } from 'react';
import {
  BaseError,
  ContractFunctionRevertedError,
  getAddress,
  type Chain,
} from 'viem';
import {
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_EXPLORER_URL,
  DEFAULT_BASE_SEPOLIA_RPC_URL,
  getActiveNetworkConfig,
  getActiveRegistryChain,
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

export class KeeperRegistryError extends Error {
  readonly revertReason: string | null;
  readonly technicalDetail: string;

  constructor(params: {
    message: string;
    revertReason?: string | null;
    technicalDetail?: string;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = 'KeeperRegistryError';
    this.revertReason = params.revertReason ?? null;
    this.technicalDetail = params.technicalDetail ?? params.message;
  }
}

export interface KeeperSession {
  ready: boolean;
  authenticated: boolean;
  authProvider: KeeperAuthProviderKind;
  activeAddress: `0x${string}` | null;
  activeWalletType: KeeperWalletKind | null;
  wallets: KeeperWalletOption[];
  chainId: number | null;
  targetChainId: number;
  targetChainName: string;
  isOnTargetChain: boolean;
  signIn: () => void;
  connectExternalWallet: () => void;
  selectWallet: (address: `0x${string}`) => void;
  switchToRegistryChain: () => Promise<Eip1193Provider | void>;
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
  targetChainId: BASE_SEPOLIA_CHAIN_ID,
  targetChainName: 'Base Sepolia',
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
  switchToRegistryChain: async () => {
    throw new Error('Keeper sign-in is not configured yet.');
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

/**
 * Extracts a Vyper revert reason string from viem `ContractFunctionRevertedError`
 * (via `err.walk()`) or nested multiline RPC error messages.
 */
export function extractVyperRevertReason(err: unknown): string | null {
  if (err instanceof KeeperRegistryError && err.revertReason !== null) {
    return err.revertReason;
  }

  if (err instanceof BaseError) {
    const revertErr = err.walk((node) => node instanceof ContractFunctionRevertedError);
    if (revertErr instanceof ContractFunctionRevertedError) {
      if (typeof revertErr.reason === 'string' && revertErr.reason.trim().length > 0) {
        return revertErr.reason.trim();
      }
      const firstArg = revertErr.data?.args?.[0];
      if (typeof firstArg === 'string' && firstArg.trim().length > 0) {
        return firstArg.trim();
      }
    }
  }

  // Fallback for duck-typed viem/RPC objects or mocked errors with `.walk()`
  if (typeof err === 'object' && err !== null && 'walk' in err) {
    const walkFn = (err as { walk?: unknown }).walk;
    if (typeof walkFn === 'function') {
      try {
        const walked = (walkFn as (fn?: (e: unknown) => boolean) => unknown)(
          (node) =>
            node instanceof ContractFunctionRevertedError ||
            (typeof node === 'object' &&
              node !== null &&
              'name' in node &&
              (node as { name?: unknown }).name === 'ContractFunctionRevertedError'),
        );
        if (typeof walked === 'object' && walked !== null) {
          const reason = (walked as { reason?: unknown }).reason;
          if (typeof reason === 'string' && reason.trim().length > 0) {
            return reason.trim();
          }
          const args = (walked as { data?: { args?: readonly unknown[] } }).data?.args;
          if (typeof args?.[0] === 'string' && args[0].trim().length > 0) {
            return args[0].trim();
          }
        }
      } catch {
        // Fall through to text parsing.
      }
    }
  }

  const combined = collectErrorText(err);
  if (combined.length === 0) {
    return null;
  }

  const patterns: readonly RegExp[] = [
    /reverted with the following reason:\s*\n?\s*([^\n|]+)/i,
    /execution reverted:\s*([^\n|]+)/i,
    /reverted with reason string ['"]([^'"]+)['"]/i,
    /Error:\s*([a-z][a-z0-9_]*:\s*[^\n|]+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(combined);
    const candidate = match?.[1]?.trim();
    if (candidate !== undefined && candidate.length > 0 && candidate.length <= 140) {
      return candidate.replace(/^['"]|['"]$/g, '').trim();
    }
  }

  // Direct Vyper reason prefix (e.g. from LocalSandboxRegistryAdapter throws)
  const rawMessage = getErrorMessageText(err).trim();
  if (
    /^(fee|shelf|guardian|relic|mirror|keepership|offer|inheritance|claim|keeper):\s+[a-z0-9 _-]+$/i.test(
      rawMessage,
    )
  ) {
    return rawMessage;
  }

  return null;
}

export function mapVyperRevertReasonToCalmMessage(
  reason: string,
  chainName?: string,
): string {
  const normalized = reason.trim().toLowerCase();
  const networkSuffix = chainName ? ` on ${chainName}` : '';

  if (normalized.includes('fee: incorrect value')) {
    return 'The registration fee amount has changed. Please refresh this page and confirm again.';
  }
  if (normalized.includes('fee: exceeds max mint fee')) {
    return 'The requested registration fee exceeds the registry safety limit.';
  }
  if (normalized.includes('shelf: keeper relic limit reached')) {
    return 'This Keeper account has reached the maximum of 256 monuments on its Family Shelf.';
  }
  if (
    normalized.includes('shelf: guardian relic limit reached') ||
    normalized.includes('guardian: shelf limit reached')
  ) {
    return 'The chosen successor account has reached its limit of 256 entrusted monuments.';
  }
  if (normalized.includes('relic: does not exist')) {
    return 'This monument record could not be found in the registry.';
  }
  if (
    normalized.includes('relic: caller is not keeper') ||
    normalized.includes('keeper: only keeper')
  ) {
    return 'Only the current Keeper account can make this change.';
  }
  if (normalized.includes('relic: empty primary_uri')) {
    return 'The encrypted archive pointer is missing. Please retry sealing.';
  }
  if (normalized.includes('relic: empty content_hash')) {
    return 'The archive integrity checksum is missing. Please retry sealing.';
  }
  if (normalized.includes('relic: keeper cannot be co_guardian')) {
    return 'Your own Keeper address cannot be designated as the successor.';
  }
  if (normalized.includes('relic: not active')) {
    return 'This monument is permanently sealed or revoked and can no longer be edited.';
  }
  if (normalized.includes('relic: already revoked') || normalized.includes('relic: revoked')) {
    return 'This registry record has already been revoked.';
  }
  if (normalized.includes('relic: zero new_keeper')) {
    return 'Please enter a valid recipient address for keepership.';
  }
  if (normalized.includes('relic: cannot transfer to registry')) {
    return 'Keepership cannot be transferred to the registry contract itself.';
  }
  if (normalized.includes('relic: already keeper')) {
    return 'That address is already the current Keeper of this monument.';
  }
  if (normalized.includes('mirror: cannot clear on sealed relic')) {
    return 'An existing backup mirror cannot be cleared after a monument is permanently sealed.';
  }
  if (normalized.includes('guardian: no co_guardian')) {
    return 'No successor is currently designated for this monument.';
  }
  if (normalized.includes('guardian: caller is not co_guardian')) {
    return 'Only the designated successor can perform this action.';
  }
  if (
    normalized.includes('keepership: no active offer') ||
    normalized.includes('offer: no active offer') ||
    normalized.includes('offer: none')
  ) {
    return 'There is no active keepership transfer offer for this monument.';
  }
  if (
    normalized.includes('keepership: caller is not pending keeper') ||
    normalized.includes('offer: not pending')
  ) {
    return 'Switch to the recipient account named in this offer to accept keepership.';
  }
  if (normalized.includes('offer:')) {
    return 'Could not update the keepership transfer offer right now. Please refresh and try again.';
  }
  if (normalized.includes('inheritance: no co_guardian')) {
    return 'No successor is currently designated for this monument.';
  }
  if (normalized.includes('inheritance: caller is not co_guardian')) {
    return 'Only the designated successor can initiate a handover claim.';
  }
  if (
    normalized.includes('inheritance: claim already active') ||
    normalized.includes('claim: already active')
  ) {
    return 'An inheritance handover claim is already active for this monument.';
  }
  if (
    normalized.includes('inheritance: no active claim') ||
    normalized.includes('claim: no active claim') ||
    normalized.includes('claim: none')
  ) {
    return 'There is no active inheritance handover claim for this monument.';
  }
  if (
    normalized.includes('inheritance: caller is not claimant') ||
    normalized.includes('claim: not claimant')
  ) {
    return 'Only the successor who initiated this claim can finalize the handover.';
  }
  if (
    normalized.includes('inheritance: timelock not elapsed') ||
    normalized.includes('claim: timelock')
  ) {
    return 'The 30-day waiting period has not finished yet. Please try again after the unlock date.';
  }
  if (normalized.includes('claim:')) {
    return 'Could not process the inheritance handover claim right now. Please refresh and try again.';
  }

  return `The registry${networkSuffix} declined this action. Please review the monument state and try again.`;
}

export function extractKeeperTechnicalDetail(err: unknown): string {
  if (err instanceof KeeperRegistryError) {
    return err.technicalDetail;
  }
  const reason = extractVyperRevertReason(err);
  const raw = collectErrorText(err) || getErrorMessageText(err) || String(err);
  if (reason !== null && !raw.includes(reason)) {
    return `${reason} | ${raw}`;
  }
  return raw;
}

export function formatKeeperProviderError(err: unknown, chainName?: string): string {
  if (
    err instanceof Error &&
    (err.name === 'InsufficientStorageCreditsError' ||
      err.name === 'InsufficientZeroGBalanceError' ||
      err.name === 'KeeperChainSwitchError' ||
      err.name === 'ZeroGMirrorError' ||
      err.name === 'KeeperRegistryError')
  ) {
    return err.message;
  }

  const activeChainName = chainName ?? getActiveNetworkConfig().chainName;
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
    const isTestnet = activeChainName.toLowerCase().includes('sepolia');
    return isTestnet
      ? `Your Keeper account on ${activeChainName} needs a small amount of test ETH to cover the network registration fee.`
      : `Your Keeper account on ${activeChainName} needs a small amount of ETH to cover the network registration fee.`;
  }

  // Always inspect Vyper revert reasons BEFORE truncating multi-line viem messages.
  const revertReason = extractVyperRevertReason(err);
  if (revertReason !== null) {
    return mapVyperRevertReasonToCalmMessage(revertReason, activeChainName);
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
    /network changed|execution reverted|contract function/i.test(firstLine)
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

export function makeRegistryChainTarget(
  chain?: Chain,
  rpcUrlOverride?: string,
): EvmChainTarget {
  const activeChain = chain ?? getActiveRegistryChain();
  return viemChainToTarget(activeChain, rpcUrlOverride);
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
