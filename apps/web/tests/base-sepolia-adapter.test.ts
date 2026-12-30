import { renderToStaticMarkup } from 'react-dom/server';
import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, encodeEventTopics, type Abi, type WalletClient } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import familyRelicRegistryAbiJson from '../../../contracts/abi/FamilyRelicRegistry.json';
import {
  BASE_MAINNET_CHAIN_ID,
  BASE_MAINNET_CHAIN_ID_HEX,
  BASE_MAINNET_EXPLORER_URL,
  BASE_SEPOLIA_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID_HEX,
  BASE_SEPOLIA_EXPLORER_URL,
  DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS,
  DEFAULT_BASE_SEPOLIA_RPC_URL,
  buildAddressExplorerUrl,
  buildTxExplorerUrl,
  formatShortAddress,
  getActiveRegistryChain,
  resolveNetworkConfig,
} from '../src/config/network.js';
import {
  KEEPER_SELECTED_WALLET_STORAGE_KEY,
  isPrivyEmbeddedWallet,
  persistSelectedWallet,
  readPersistedSelectedWallet,
  resolveActiveKeeperWallet,
} from '../src/components/KeeperAuthProvider.js';
import { PendingInheritanceClaimBanner } from '../src/components/StewardshipPanel.js';
import {
  BaseSepoliaRegistryAdapter,
  DEFAULT_TIMELOCK_SECONDS,
  LocalSandboxRegistryAdapter,
  MAX_BATCH_QUERY,
  MAX_RELIC_URI_BYTES,
  RELIC_STATUS_ACTIVE,
  RELIC_STATUS_REVOKED,
  RELIC_STATUS_SEALED,
  ZERO_ADDRESS,
  decodeVyperRelicTuple,
  type BaseSepoliaPublicClient,
  type CreateRelicParams,
  type RelicRecord,
  type RelicRegistryAdapter,
} from '../src/services/chain.js';
import { createEmptyDraft, saveDraft, type KeeperDraft } from '../src/services/draftStore.js';
import { resetSandboxMemoryStores } from '../src/services/idbStore.js';
import {
  ensureBaseSepoliaChain,
  formatKeeperProviderError,
  getConnectedKeeperAccount,
  parseWalletChainId,
  switchPrivyWalletToBaseSepolia,
  type Eip1193Provider,
  type Eip1193RequestArgs,
} from '../src/services/keeperAccount.js';
import { sealDraftToRegistry } from '../src/services/sealingService.js';
import type { ZeroGMirrorAdapter } from '../src/services/storage0g.js';
import { LocalSandboxArweaveAdapter } from '../src/services/storageArweave.js';

const ABI = familyRelicRegistryAbiJson as Abi;
const KEEPER_ADDR = '0x12123406582b09f364BF7fDb6FF83839bb661c0B' as const;
const GUARDIAN_ADDR = '0xabCDEF1234567890ABcDEF1234567890aBCDeF12' as const;
const REGISTRY_ADDR = DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS;
const SAMPLE_HASH = `0x${'a'.repeat(64)}` as const;
const SAMPLE_TX_HASH = `0x${'b'.repeat(64)}` as const;

async function buildSampleDraft(): Promise<KeeperDraft> {
  const portraitBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04]);
  return saveDraft({
    ...createEmptyDraft(),
    fullName: 'Иван Петрович Соколов',
    birthDateDisplay: '1941',
    deathDateDisplay: '2018',
    portrait: {
      filename: 'portrait.jpg',
      path: 'media/portrait.jpg',
      mime: 'image/jpeg',
      bytes: portraitBytes,
    },
  });
}

describe('Step 4C-1 Base Sepolia registry integration', () => {
  beforeEach(() => {
    resetSandboxMemoryStores();
  });

  it('resolves network config safely (sandbox in test mode, base-sepolia only with valid address, privyAppId trimmed)', () => {
    const testDefault = resolveNetworkConfig({
      MODE: 'test',
      VITE_REGISTRY_MODE: 'base-sepolia',
      VITE_REGISTRY_ADDRESS: REGISTRY_ADDR,
      VITE_PRIVY_APP_ID: '  cm_test_app_123  ',
    });
    expect(testDefault.mode).toBe('sandbox');
    expect(testDefault.registryAddress).toBeNull();
    expect(testDefault.privyAppId).toBe('cm_test_app_123');

    const emptyPrivy = resolveNetworkConfig({
      MODE: 'production',
      VITE_REGISTRY_MODE: 'base-sepolia',
      VITE_REGISTRY_ADDRESS: REGISTRY_ADDR,
      VITE_PRIVY_APP_ID: '   ',
    });
    expect(emptyPrivy.mode).toBe('base-sepolia');
    expect(emptyPrivy.privyAppId).toBeNull();

    const live = resolveNetworkConfig({
      MODE: 'production',
      VITE_REGISTRY_MODE: 'base-sepolia',
      VITE_REGISTRY_ADDRESS: REGISTRY_ADDR,
      VITE_BASE_SEPOLIA_RPC_URL: 'https://rpc.example.org',
    });
    expect(live.mode).toBe('base-sepolia');
    expect(live.chainId).toBe(BASE_SEPOLIA_CHAIN_ID);
    expect(live.chainIdHex).toBe(BASE_SEPOLIA_CHAIN_ID_HEX);
    expect(live.rpcUrl).toBe('https://rpc.example.org');
    expect(live.registryAddress).toBe(REGISTRY_ADDR);
    expect(live.privyAppId).toBeNull();

    const invalidAddr = resolveNetworkConfig({
      MODE: 'production',
      VITE_REGISTRY_MODE: 'base-sepolia',
      VITE_REGISTRY_ADDRESS: 'not-an-address',
    });
    expect(invalidAddr.mode).toBe('sandbox');
    expect(invalidAddr.registryAddress).toBeNull();

    expect(buildTxExplorerUrl(SAMPLE_TX_HASH)).toBe(
      `${BASE_SEPOLIA_EXPLORER_URL}/tx/${SAMPLE_TX_HASH}`,
    );
    expect(buildAddressExplorerUrl(REGISTRY_ADDR)).toBe(
      `${BASE_SEPOLIA_EXPLORER_URL}/address/${REGISTRY_ADDR}`,
    );
    expect(formatShortAddress(KEEPER_ADDR)).toBe('0x1212…1c0B');
  });

  it('decodes Vyper relic tuples (named object and positional array), handles status 0, and sorts keeper relics', async () => {
    expect(
      decodeVyperRelicTuple(99, {
        keeper: ZERO_ADDRESS,
        co_guardian: ZERO_ADDRESS,
        primary_uri: '',
        mirror_uri: '',
        content_hash: `0x${'0'.repeat(64)}`,
        edition: 0,
        status: 0,
        created_at: 0n,
        updated_at: 0n,
      }),
    ).toBeNull();

    const positionalTuple = [
      KEEPER_ADDR,
      GUARDIAN_ADDR,
      'ar://tx-123',
      '0g://mirror-456',
      SAMPLE_HASH,
      3,
      RELIC_STATUS_SEALED,
      1700000000n,
      1700001000n,
    ];

    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === 'relics') {
        return positionalTuple;
      }
      if (functionName === 'get_keeper_relics') {
        return [9n, 2n, 5n];
      }
      if (functionName === 'mint_fee') {
        return 0n;
      }
      throw new Error(`Unexpected readContract call: ${functionName}`);
    });

    const adapter = new BaseSepoliaRegistryAdapter({
      registryAddress: REGISTRY_ADDR,
      rpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      publicClient: { readContract } as unknown as BaseSepoliaPublicClient,
    });

    expect(adapter.isSandbox).toBe(false);
    expect(adapter.networkLabel).toBe('Base Sepolia Registry (0x40F1...3B11)');

    const record = await adapter.getRelic(5);
    expect(record).toEqual<RelicRecord>({
      relicId: 5,
      keeper: KEEPER_ADDR,
      coGuardian: GUARDIAN_ADDR,
      primaryUri: 'ar://tx-123',
      mirrorUri: '0g://mirror-456',
      contentHash: SAMPLE_HASH,
      edition: 3,
      status: RELIC_STATUS_SEALED,
      createdAt: 1700000000,
      updatedAt: 1700001000,
    });

    const ids = await adapter.getKeeperRelics(KEEPER_ADDR);
    expect(ids).toEqual([2, 5, 9]);
  });

  it('createRelic uses injected Privy signer provider directly, reads mint_fee, decodes RelicCreated log, and rejects missing signer', async () => {
    const relicIdBigInt = 7n;
    const topics = encodeEventTopics({
      abi: ABI,
      eventName: 'RelicCreated',
      args: {
        relic_id: relicIdBigInt,
        keeper: KEEPER_ADDR,
        co_guardian: GUARDIAN_ADDR,
      },
    });
    const data = encodeAbiParameters(
      [
        { name: 'primary_uri', type: 'string' },
        { name: 'mirror_uri', type: 'string' },
        { name: 'content_hash', type: 'bytes32' },
        { name: 'edition', type: 'uint32' },
      ],
      ['ar://local-primary', '0g://local-mirror', SAMPLE_HASH, 1],
    );

    const mockProvider: Eip1193Provider = {
      async request(args) {
        throw new Error(`Unexpected direct provider call: ${args.method}`);
      },
    };
    const walletClientFactory = vi.fn(() => ({ writeContract }) as unknown as WalletClient);

    const simulatedRequest = { address: REGISTRY_ADDR, functionName: 'create_relic' };
    const simulateContract = vi.fn(async () => ({
      request: simulatedRequest,
      result: 999n, // Event log MUST take precedence as authoritative relic_id
    }));
    const writeContract = vi.fn(async () => SAMPLE_TX_HASH);
    const waitForTransactionReceipt = vi.fn(async () => ({
      status: 'success' as const,
      logs: [
        {
          address: REGISTRY_ADDR,
          topics,
          data,
        },
      ],
    }));
    const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      if (functionName === 'mint_fee') {
        return 12345n;
      }
      if (functionName === 'relics' && args?.[0] === relicIdBigInt) {
        return {
          keeper: KEEPER_ADDR,
          co_guardian: GUARDIAN_ADDR,
          primary_uri: 'ar://local-primary',
          mirror_uri: '0g://local-mirror',
          content_hash: SAMPLE_HASH,
          edition: 1,
          status: RELIC_STATUS_ACTIVE,
          created_at: 1700002000n,
          updated_at: 1700002000n,
        };
      }
      throw new Error(`Unexpected readContract: ${functionName}`);
    });

    const adapter = new BaseSepoliaRegistryAdapter({
      registryAddress: REGISTRY_ADDR,
      rpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      publicClient: {
        readContract,
        simulateContract,
        waitForTransactionReceipt,
      } as unknown as BaseSepoliaPublicClient,
      walletClientFactory,
    });

    // Missing signer must fail cleanly asking the Keeper to sign in
    await expect(
      adapter.createRelic({
        primaryUri: 'ar://local-primary',
        mirrorUri: '0g://local-mirror',
        contentHash: SAMPLE_HASH,
        coGuardian: GUARDIAN_ADDR,
      }),
    ).rejects.toThrow(/sign in as Keeper/i);

    const txSubmitted = vi.fn();
    const res = await adapter.createRelic({
      primaryUri: 'ar://local-primary',
      mirrorUri: '0g://local-mirror',
      contentHash: SAMPLE_HASH,
      coGuardian: GUARDIAN_ADDR,
      signer: { account: KEEPER_ADDR, provider: mockProvider },
      onTxSubmitted: txSubmitted,
    });

    expect(walletClientFactory).toHaveBeenCalledWith(mockProvider);
    expect(simulateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: 'create_relic',
        value: 12345n,
        account: KEEPER_ADDR,
      }),
    );
    expect(writeContract).toHaveBeenCalledWith(simulatedRequest);
    expect(txSubmitted).toHaveBeenCalledWith(SAMPLE_TX_HASH);
    expect(res.txHash).toBe(SAMPLE_TX_HASH);
    expect(res.record.relicId).toBe(7);
    expect(res.record.mirrorUri).toBe('0g://local-mirror');

    // Verify calm, jargon-free error mapping for 4001 user rejection
    const rejectedMsg = formatKeeperProviderError({ code: 4001, message: 'User rejected wallet tx' });
    expect(rejectedMsg.toLowerCase()).not.toMatch(/\b(nft|mint|gas|wallet|blockchain|hash|token)\b/);
    expect(rejectedMsg).toContain('cancelled');
  });

  it('switchPrivyWalletToBaseSepolia handles Rabby Unrecognized chain ID errors without code 4902 and parses CAIP-2 chain IDs', async () => {
    expect(parseWalletChainId('eip155:84532')).toBe(BASE_SEPOLIA_CHAIN_ID);
    expect(parseWalletChainId('0x14a34')).toBe(BASE_SEPOLIA_CHAIN_ID);
    expect(parseWalletChainId(84532)).toBe(BASE_SEPOLIA_CHAIN_ID);
    expect(parseWalletChainId('')).toBeNull();

    const providerCalls: Eip1193RequestArgs[] = [];
    const rabbyProvider: Eip1193Provider = {
      async request(args) {
        providerCalls.push(args);
        if (args.method === 'wallet_addEthereumChain') {
          return null;
        }
        throw new Error(`Unexpected provider call: ${args.method}`);
      },
    };

    let switchAttempts = 0;
    const switchChain = vi.fn(async (targetChainId: number | `0x${string}`) => {
      switchAttempts += 1;
      expect(targetChainId).toBe(BASE_SEPOLIA_CHAIN_ID);
      if (switchAttempts === 1) {
        const rabbyErr = new Error('Unrecognized chain ID "0x14a34"') as Error & { code: number };
        rabbyErr.code = -32603; // NOT 4902!
        throw rabbyErr;
      }
    });

    await switchPrivyWalletToBaseSepolia(
      {
        switchChain,
        getEthereumProvider: async () => rabbyProvider,
      },
      'https://sepolia.base.org',
    );

    expect(switchChain).toHaveBeenCalledTimes(2);
    expect(providerCalls).toEqual([
      {
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x14a34',
            chainName: 'Base Sepolia',
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: ['https://sepolia.base.org'],
            blockExplorerUrls: ['https://sepolia.basescan.org'],
          },
        ],
      },
    ]);
  });

  it('ensureBaseSepoliaChain falls back to wallet_addEthereumChain on 4902 and getConnectedKeeperAccount never prompts', async () => {
    const calls: Eip1193RequestArgs[] = [];
    const provider: Eip1193Provider = {
      async request(args) {
        calls.push(args);
        if (args.method === 'wallet_switchEthereumChain') {
          const err = new Error('Unrecognized chain') as Error & { code: number };
          err.code = 4902;
          throw err;
        }
        if (args.method === 'wallet_addEthereumChain') {
          return null;
        }
        if (args.method === 'eth_accounts') {
          return [KEEPER_ADDR];
        }
        if (args.method === 'eth_chainId') {
          return BASE_SEPOLIA_CHAIN_ID_HEX;
        }
        throw new Error(`Unexpected method: ${args.method}`);
      },
    };

    const account = await getConnectedKeeperAccount(provider);
    expect(account).toEqual({ address: KEEPER_ADDR, chainId: BASE_SEPOLIA_CHAIN_ID });
    expect(calls.map((c) => c.method)).toEqual(['eth_accounts', 'eth_chainId']);

    await ensureBaseSepoliaChain(provider, 'https://sepolia.base.org');
    expect(calls.slice(2)).toEqual([
      {
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: '0x14a34' }],
      },
      {
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: '0x14a34',
            chainName: 'Base Sepolia',
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: ['https://sepolia.base.org'],
            blockExplorerUrls: ['https://sepolia.basescan.org'],
          },
        ],
      },
    ]);
  });

  it('seals in a single signature: embeds fast mirror_uri or proceeds with empty mirror_uri on timeout/failure', async () => {
    const createRelicSpy = vi.fn(async (params: CreateRelicParams) => ({
      txHash: SAMPLE_TX_HASH,
      record: {
        relicId: 11,
        keeper: KEEPER_ADDR,
        coGuardian: params.coGuardian,
        primaryUri: params.primaryUri,
        mirrorUri: params.mirrorUri,
        contentHash: params.contentHash,
        edition: 1,
        status: RELIC_STATUS_ACTIVE,
        createdAt: 1700003000,
        updatedAt: 1700003000,
      },
    }));
    const setMirrorUriSpy = vi.fn();

    const mockChain: RelicRegistryAdapter = {
      isSandbox: false,
      networkLabel: 'Base Sepolia Registry (0x40F1...3B11)',
      registryAddress: REGISTRY_ADDR,
      async getKeeperAddress() {
        return KEEPER_ADDR;
      },
      async getMintFee() {
        return 0n;
      },
      createRelic: createRelicSpy,
      async publishEdition() {
        throw new Error('not called');
      },
      setMirrorUri: setMirrorUriSpy,
      async sealRelic() {
        throw new Error('not called');
      },
      async revokeRelic() {
        throw new Error('not called');
      },
      async setCoGuardian() {
        throw new Error('not called');
      },
      async renounceCoGuardian() {
        throw new Error('not called');
      },
      async offerKeepership() {
        throw new Error('not called');
      },
      async cancelKeepershipOffer() {
        throw new Error('not called');
      },
      async acceptKeepership() {
        throw new Error('not called');
      },
      async initiateInheritance() {
        throw new Error('not called');
      },
      async cancelInheritance() {
        throw new Error('not called');
      },
      async finalizeInheritance() {
        throw new Error('not called');
      },
      async getRelic() {
        return null;
      },
      async getRelics(ids) {
        return ids.map(() => null);
      },
      async getKeeperRelics() {
        return [];
      },
      async getGuardianRelics() {
        return [];
      },
      async getClaim() {
        return null;
      },
      async getClaims(ids) {
        return ids.map(() => null);
      },
      async getPendingKeeper() {
        return ZERO_ADDRESS;
      },
    };

    const arweave = new LocalSandboxArweaveAdapter();

    // Case A: fast 0G mirror completes -> included in the single createRelic call
    const fastZeroG: ZeroGMirrorAdapter = {
      isSandbox: true,
      async mirrorEncryptedRelic() {
        return { uri: '0g://local-fast-mirror', status: 'mirrored' };
      },
      async fetchEncryptedRelic() {
        throw new Error('unused');
      },
    };

    const draftA = await buildSampleDraft();
    const signerProvider: Eip1193Provider = {
      async request() {
        return null;
      },
    };
    const sealedA = await sealDraftToRegistry({
      draft: draftA,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
      adapters: { arweave, zerog: fastZeroG, chain: mockChain },
      signer: { account: KEEPER_ADDR, provider: signerProvider },
      mirrorTimeoutMs: 250,
    });

    expect(createRelicSpy).toHaveBeenCalledTimes(1);
    expect(createRelicSpy.mock.calls[0]?.[0]?.mirrorUri).toBe('0g://local-fast-mirror');
    expect(createRelicSpy.mock.calls[0]?.[0]?.signer?.provider).toBe(signerProvider);
    expect(createRelicSpy.mock.calls[0]?.[0]?.signer?.account).toBe(KEEPER_ADDR);
    expect(setMirrorUriSpy).not.toHaveBeenCalled();
    expect(sealedA.txHash).toBe(SAMPLE_TX_HASH);
    expect(sealedA.mirrorStatus).toBe('mirrored');

    // Case B: slow 0G mirror times out -> createRelic still succeeds immediately with mirror_uri: ''
    createRelicSpy.mockClear();
    const slowZeroG: ZeroGMirrorAdapter = {
      isSandbox: true,
      async mirrorEncryptedRelic() {
        return new Promise((resolve) => {
          setTimeout(() => resolve({ uri: '0g://too-late', status: 'mirrored' }), 200);
        });
      },
      async fetchEncryptedRelic() {
        throw new Error('unused');
      },
    };

    const draftB = await buildSampleDraft();
    const sealedB = await sealDraftToRegistry({
      draft: draftB,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
      adapters: { arweave, zerog: slowZeroG, chain: mockChain },
      mirrorTimeoutMs: 25,
    });

    expect(createRelicSpy).toHaveBeenCalledTimes(1);
    expect(createRelicSpy.mock.calls[0]?.[0]?.mirrorUri).toBe('');
    expect(setMirrorUriSpy).not.toHaveBeenCalled();
    expect(sealedB.mirrorStatus).toBe('pending');
    expect(sealedB.txHash).toBe(SAMPLE_TX_HASH);
  });

  it('enforces embedded-first wallet priority, transient boot guard, and sessionStorage persistence', () => {
    const embeddedAddr = '0x38E39a2b1c4d5e6F708192A3b4C5d6E7f809BC2A' as const;
    const rabbyAddr = KEEPER_ADDR;
    const embeddedWallet = {
      address: embeddedAddr,
      walletClientType: 'privy',
      connectorType: 'embedded',
    };
    const embeddedV2Wallet = {
      address: embeddedAddr,
      walletClientType: 'privy-v2',
      connectorType: 'embedded',
    };
    const rabbyWallet = {
      address: rabbyAddr,
      walletClientType: 'rabby_wallet',
      connectorType: 'injected',
    };

    expect(isPrivyEmbeddedWallet(embeddedWallet)).toBe(true);
    expect(isPrivyEmbeddedWallet(embeddedV2Wallet)).toBe(true);
    expect(isPrivyEmbeddedWallet(rabbyWallet)).toBe(false);

    // 1. Pre-authorized browser extension ahead of embedded wallet MUST NOT hijack default selection.
    expect(
      resolveActiveKeeperWallet({
        wallets: [rabbyWallet, embeddedWallet],
        selectedAddress: null,
        userHasEmbeddedWallet: true,
      }),
    ).toBe(embeddedWallet);

    expect(
      resolveActiveKeeperWallet({
        wallets: [rabbyWallet, embeddedV2Wallet],
        selectedAddress: null,
      }),
    ).toBe(embeddedV2Wallet);

    // 2. Transient embedded-iframe boot guard: return null instead of falling back to Rabby.
    expect(
      resolveActiveKeeperWallet({
        wallets: [rabbyWallet],
        selectedAddress: null,
        userHasEmbeddedWallet: true,
      }),
    ).toBeNull();

    // 3. Direct external wallet login (no embedded wallet exists) selects the external wallet.
    expect(
      resolveActiveKeeperWallet({
        wallets: [rabbyWallet],
        selectedAddress: null,
        userHasEmbeddedWallet: false,
      }),
    ).toBe(rabbyWallet);

    // 4. Explicit user choice persisted in sessionStorage survives route transitions and clears cleanly.
    const backing = new Map<string, string>();
    const mockStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
      removeItem: (key) => {
        backing.delete(key);
      },
    };

    expect(readPersistedSelectedWallet(mockStorage)).toBeNull();
    persistSelectedWallet(rabbyAddr, mockStorage);
    expect(backing.get(KEEPER_SELECTED_WALLET_STORAGE_KEY)).toBe(rabbyAddr);
    const restored = readPersistedSelectedWallet(mockStorage);
    expect(restored).toBe(rabbyAddr);
    expect(
      resolveActiveKeeperWallet({
        wallets: [embeddedWallet, rabbyWallet],
        selectedAddress: restored,
        userHasEmbeddedWallet: true,
      }),
    ).toBe(rabbyWallet);

    // Clearing selection restores embedded-first priority.
    persistSelectedWallet(null, mockStorage);
    expect(readPersistedSelectedWallet(mockStorage)).toBeNull();
    expect(
      resolveActiveKeeperWallet({
        wallets: [rabbyWallet, embeddedWallet],
        selectedAddress: null,
        userHasEmbeddedWallet: true,
      }),
    ).toBe(embeddedWallet);
  });

  it('FamilyRelicRegistry v2: supports Base Mainnet parametrization and defaults to v2 Base Sepolia address', () => {
    expect(DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS).toBe(
      '0x40F12D8EBE4Fd32F665Db316170E0D0e8C013B11',
    );
    const mainnet = resolveNetworkConfig({
      MODE: 'production',
      VITE_REGISTRY_MODE: 'base',
      VITE_REGISTRY_ADDRESS: REGISTRY_ADDR,
      VITE_BASE_RPC_URL: 'https://base-mainnet.example.org',
    });
    expect(mainnet.mode).toBe('base');
    expect(mainnet.isTestnet).toBe(false);
    expect(mainnet.chainId).toBe(BASE_MAINNET_CHAIN_ID);
    expect(mainnet.chainIdHex).toBe(BASE_MAINNET_CHAIN_ID_HEX);
    expect(mainnet.chainName).toBe('Base');
    expect(mainnet.explorerBaseUrl).toBe(BASE_MAINNET_EXPLORER_URL);
    expect(getActiveRegistryChain(mainnet).id).toBe(BASE_MAINNET_CHAIN_ID);
    expect(buildTxExplorerUrl(SAMPLE_TX_HASH, mainnet.explorerBaseUrl)).toBe(
      `${BASE_MAINNET_EXPLORER_URL}/tx/${SAMPLE_TX_HASH}`,
    );
  });

  it('FamilyRelicRegistry v2: surfaces Vyper revert reasons from err.walk() and multiline RPC errors', () => {
    const reverted = new ContractFunctionRevertedError({
      abi: ABI,
      data: '0x08c379a0',
      functionName: 'create_relic',
      message: 'reverted with reason string "fee: incorrect value"',
    });
    Object.defineProperty(reverted, 'reason', { value: 'fee: incorrect value' });
    const wrapped = new BaseError('Contract call failed', { cause: reverted });
    const calmFeeMsg = formatKeeperProviderError(wrapped, 'Base Sepolia');
    expect(calmFeeMsg).toMatch(/fee amount has changed/i);
    expect(calmFeeMsg.toLowerCase()).not.toMatch(/\b(nft|mint|gas|wallet|blockchain|hash|token)\b/);

    const multilineErr = new Error(
      'Execution failed for unknown reason.\nreverted with the following reason:\nshelf: keeper relic limit reached\nDetails: RPC node timeout',
    );
    expect(formatKeeperProviderError(multilineErr, 'Base')).toMatch(/maximum of 256 monuments/i);
    expect(
      formatKeeperProviderError(
        new Error('reverted with the following reason:\nmirror: cannot clear on sealed relic'),
        'Base Sepolia',
      ),
    ).toMatch(/cannot be cleared after a monument is permanently sealed/i);
    expect(
      formatKeeperProviderError(
        new Error('reverted with the following reason:\ninheritance: timelock not elapsed'),
        'Base Sepolia',
      ),
    ).toMatch(/30-day waiting period/i);
  });

  it('FamilyRelicRegistry v2: batches getRelics & getClaims in slices of 64 and propagates RPC 429 errors', async () => {
    const ids = Array.from({ length: 70 }, (_, idx) => idx + 1);
    const batchSizes: number[] = [];
    const readContract = vi.fn(
      async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName === 'get_relics') {
          const slice = args?.[0] as bigint[];
          batchSizes.push(slice.length);
          return slice.map((id) => ({
            keeper: KEEPER_ADDR,
            co_guardian: ZERO_ADDRESS,
            primary_uri: `ar://tx-${String(id)}`,
            mirror_uri: '',
            content_hash: SAMPLE_HASH,
            edition: 1,
            status: RELIC_STATUS_ACTIVE,
            created_at: 1700000000n,
            updated_at: 1700000000n,
          }));
        }
        if (functionName === 'get_claims') {
          const slice = args?.[0] as bigint[];
          return slice.map((id) => ({
            claimant: GUARDIAN_ADDR,
            initiated_at: 1700000000n,
            unlock_at: 1700000000n + BigInt(DEFAULT_TIMELOCK_SECONDS),
            active: id === 70n,
          }));
        }
        throw new Error(`Unexpected readContract: ${functionName}`);
      },
    );

    const adapter = new BaseSepoliaRegistryAdapter({
      registryAddress: REGISTRY_ADDR,
      rpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      publicClient: { readContract } as unknown as BaseSepoliaPublicClient,
    });

    const relics = await adapter.getRelics(ids);
    expect(batchSizes).toEqual([MAX_BATCH_QUERY, 6]);
    expect(relics).toHaveLength(70);
    expect(relics[69]?.relicId).toBe(70);

    const claims = await adapter.getClaims(ids);
    expect(claims).toHaveLength(70);
    expect(claims[69]?.active).toBe(true);
    expect(claims[0]?.active).toBe(false);

    // HTTP 429 must propagate instead of silently returning []
    const rateLimitedAdapter = new BaseSepoliaRegistryAdapter({
      registryAddress: REGISTRY_ADDR,
      rpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      publicClient: {
        readContract: vi.fn(async () => {
          throw new Error('HTTP 429 Too Many Requests');
        }),
      } as unknown as BaseSepoliaPublicClient,
    });
    await expect(rateLimitedAdapter.getKeeperRelics(KEEPER_ADDR)).rejects.toThrow(/429/);
  });

  it('FamilyRelicRegistry v2: filters foreign RelicCreated logs (L-11) and enforces decode statuses 0/1/2/3/unknown', async () => {
    expect(
      decodeVyperRelicTuple(1, [
        KEEPER_ADDR,
        ZERO_ADDRESS,
        'ar://revoked',
        '',
        SAMPLE_HASH,
        1,
        RELIC_STATUS_REVOKED,
        100n,
        200n,
      ])?.status,
    ).toBe(RELIC_STATUS_REVOKED);
    expect(
      decodeVyperRelicTuple(1, [
        KEEPER_ADDR,
        ZERO_ADDRESS,
        'ar://unknown',
        '',
        SAMPLE_HASH,
        1,
        99,
        100n,
        200n,
      ]),
    ).toBeNull();

    const foreignAddr = '0x9999999999999999999999999999999999999999' as const;
    const spoofedTopics = encodeEventTopics({
      abi: ABI,
      eventName: 'RelicCreated',
      args: { relic_id: 999n, keeper: KEEPER_ADDR, co_guardian: ZERO_ADDRESS },
    });
    const realTopics = encodeEventTopics({
      abi: ABI,
      eventName: 'RelicCreated',
      args: { relic_id: 42n, keeper: KEEPER_ADDR, co_guardian: ZERO_ADDRESS },
    });
    const data = encodeAbiParameters(
      [
        { name: 'primary_uri', type: 'string' },
        { name: 'mirror_uri', type: 'string' },
        { name: 'content_hash', type: 'bytes32' },
        { name: 'edition', type: 'uint32' },
      ],
      ['ar://real', '', SAMPLE_HASH, 1],
    );

    const adapter = new BaseSepoliaRegistryAdapter({
      registryAddress: REGISTRY_ADDR,
      rpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      publicClient: {
        readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
          if (functionName === 'mint_fee') return 0n;
          if (functionName === 'relics') {
            return {
              keeper: KEEPER_ADDR,
              co_guardian: ZERO_ADDRESS,
              primary_uri: 'ar://real',
              mirror_uri: '',
              content_hash: SAMPLE_HASH,
              edition: 1,
              status: RELIC_STATUS_ACTIVE,
              created_at: 100n,
              updated_at: 100n,
            };
          }
          throw new Error(`unexpected ${functionName}`);
        }),
        simulateContract: vi.fn(async () => ({ request: {}, result: 42n })),
        waitForTransactionReceipt: vi.fn(async () => ({
          status: 'success' as const,
          logs: [
            { address: foreignAddr, topics: spoofedTopics, data },
            { address: REGISTRY_ADDR, topics: realTopics, data },
          ],
        })),
      } as unknown as BaseSepoliaPublicClient,
      walletClientFactory: () =>
        ({ writeContract: vi.fn(async () => SAMPLE_TX_HASH) }) as unknown as WalletClient,
    });

    const created = await adapter.createRelic({
      primaryUri: 'ar://real',
      mirrorUri: '',
      contentHash: SAMPLE_HASH,
      coGuardian: ZERO_ADDRESS,
      signer: { account: KEEPER_ADDR, provider: { async request() { return null; } } },
    });
    expect(created.record.relicId).toBe(42);

    // URI > 256 bytes rejected before sending tx
    await expect(
      adapter.createRelic({
        primaryUri: `ar://${'x'.repeat(MAX_RELIC_URI_BYTES)}`,
        mirrorUri: '',
        contentHash: SAMPLE_HASH,
        coGuardian: ZERO_ADDRESS,
        signer: { account: KEEPER_ADDR, provider: { async request() { return null; } } },
      }),
    ).rejects.toThrow(/256-byte/i);
  });

  it('FamilyRelicRegistry v2: sealDraftToRegistry refuses to silently mint duplicate on missing or wrong-owner relic', async () => {
    const createRelicSpy = vi.fn();
    const arweave = new LocalSandboxArweaveAdapter();
    const mockChain: RelicRegistryAdapter = {
      isSandbox: false,
      networkLabel: 'Base Sepolia Registry (0x40F1...3B11)',
      registryAddress: REGISTRY_ADDR,
      async getKeeperAddress() { return KEEPER_ADDR; },
      async getMintFee() { return 0n; },
      createRelic: createRelicSpy,
      async publishEdition() { throw new Error('unused'); },
      async setMirrorUri() { throw new Error('unused'); },
      async sealRelic() { throw new Error('unused'); },
      async revokeRelic() { throw new Error('unused'); },
      async setCoGuardian() { throw new Error('unused'); },
      async renounceCoGuardian() { throw new Error('unused'); },
      async offerKeepership() { throw new Error('unused'); },
      async cancelKeepershipOffer() { throw new Error('unused'); },
      async acceptKeepership() { throw new Error('unused'); },
      async initiateInheritance() { throw new Error('unused'); },
      async cancelInheritance() { throw new Error('unused'); },
      async finalizeInheritance() { throw new Error('unused'); },
      async getRelic() { return null; },
      async getRelics(ids) { return ids.map(() => null); },
      async getKeeperRelics() { return []; },
      async getGuardianRelics() { return []; },
      async getClaim() { return null; },
      async getClaims(ids) { return ids.map(() => null); },
      async getPendingKeeper() { return ZERO_ADDRESS; },
    };

    const draftWithMissingRemote = await saveDraft({
      ...(await buildSampleDraft()),
      sealedMeta: {
        relicId: 5,
        edition: 1,
        status: 'ACTIVE',
        primaryUri: 'ar://old',
        mirrorUri: '',
        mirrorStatus: 'not-synced',
        contentHash: SAMPLE_HASH,
        coGuardian: ZERO_ADDRESS,
        sealedAtIso: new Date().toISOString(),
      },
    });

    await expect(
      sealDraftToRegistry({
        draft: draftWithMissingRemote,
        coGuardianInput: '',
        origin: 'https://quietmonument.app',
        adapters: { arweave, chain: mockChain },
        signer: { account: KEEPER_ADDR, provider: { async request() { return null; } } },
      }),
    ).rejects.toThrow(/avoid creating an unintended duplicate/i);
    expect(createRelicSpy).not.toHaveBeenCalled();

    // Ownership changed to a different Keeper account
    const differentOwnerChain: RelicRegistryAdapter = {
      ...mockChain,
      async getRelic() {
        return {
          relicId: 5,
          keeper: GUARDIAN_ADDR,
          coGuardian: ZERO_ADDRESS,
          primaryUri: 'ar://old',
          mirrorUri: '',
          contentHash: SAMPLE_HASH,
          edition: 1,
          status: RELIC_STATUS_ACTIVE,
          createdAt: 100,
          updatedAt: 200,
        };
      },
    };
    await expect(
      sealDraftToRegistry({
        draft: draftWithMissingRemote,
        coGuardianInput: '',
        origin: 'https://quietmonument.app',
        adapters: { arweave, chain: differentOwnerChain },
        signer: { account: KEEPER_ADDR, provider: { async request() { return null; } } },
      }),
    ).rejects.toThrow(/different account/i);
    expect(createRelicSpy).not.toHaveBeenCalled();

    // Relic revoked on-chain
    const revokedChain: RelicRegistryAdapter = {
      ...mockChain,
      async getRelic() {
        return {
          relicId: 5,
          keeper: KEEPER_ADDR,
          coGuardian: ZERO_ADDRESS,
          primaryUri: 'ar://old',
          mirrorUri: '',
          contentHash: SAMPLE_HASH,
          edition: 1,
          status: RELIC_STATUS_REVOKED,
          createdAt: 100,
          updatedAt: 200,
        };
      },
    };
    await expect(
      sealDraftToRegistry({
        draft: draftWithMissingRemote,
        coGuardianInput: '',
        origin: 'https://quietmonument.app',
        adapters: { arweave, chain: revokedChain },
        signer: { account: KEEPER_ADDR, provider: { async request() { return null; } } },
      }),
    ).rejects.toThrow(/revoked/i);
    expect(createRelicSpy).not.toHaveBeenCalled();
  });

  it('FamilyRelicRegistry v2: LocalSandboxRegistryAdapter enforces two-step transfer, guardian claims, proof-of-life, and revoke', async () => {
    const sandbox = new LocalSandboxRegistryAdapter();
    const dummyProvider: Eip1193Provider = { async request() { return null; } };
    const keeper = { account: KEEPER_ADDR, provider: dummyProvider };
    const guardian = { account: GUARDIAN_ADDR, provider: dummyProvider };
    const thirdParty = {
      account: '0x38E39a2B1C4D5E6F708192A3b4C5D6E7f809bc2a' as const,
      provider: dummyProvider,
    };

    const created = await sandbox.createRelic({
      primaryUri: 'ar://v2-primary',
      mirrorUri: '',
      contentHash: SAMPLE_HASH,
      coGuardian: GUARDIAN_ADDR,
      signer: keeper,
    });
    const relicId = created.record.relicId;

    expect(await sandbox.getGuardianRelics(GUARDIAN_ADDR)).toEqual([relicId]);

    // Guardian initiates claim -> proof-of-life edit clears it automatically
    const initiated = await sandbox.initiateInheritance(relicId, guardian);
    expect(initiated.claim.active).toBe(true);
    await expect(sandbox.finalizeInheritance(relicId, guardian)).rejects.toThrow(/30-day waiting period/i);

    await sandbox.publishEdition({
      relicId,
      newPrimaryUri: 'ar://v2-ed2',
      newMirrorUri: '',
      newContentHash: SAMPLE_HASH,
      signer: keeper,
    });
    expect(await sandbox.getClaim(relicId)).toBeNull();

    // Two-step keepership offer & accept
    await sandbox.offerKeepership(relicId, thirdParty.account, keeper);
    expect(await sandbox.getPendingKeeper(relicId)).toBe(thirdParty.account);
    await expect(sandbox.acceptKeepership(relicId, guardian)).rejects.toThrow(/recipient account/i);
    const accepted = await sandbox.acceptKeepership(relicId, thirdParty);
    expect(accepted.record.keeper).toBe(thirdParty.account);
    expect(accepted.record.coGuardian).toBe(ZERO_ADDRESS);
    expect(await sandbox.getGuardianRelics(GUARDIAN_ADDR)).toEqual([]);

    // Revoke removes from shelf but keeps relic readable with STATUS_REVOKED
    const revoked = await sandbox.revokeRelic(relicId, thirdParty);
    expect(revoked.record.status).toBe(RELIC_STATUS_REVOKED);
    expect(await sandbox.getKeeperRelics(thirdParty.account)).toEqual([]);
    expect((await sandbox.getRelic(relicId))?.status).toBe(RELIC_STATUS_REVOKED);
  });

  it('FamilyRelicRegistry v2: PendingInheritanceClaimBanner renders calm alert with claimant and unlock date', () => {
    const html = renderToStaticMarkup(
      PendingInheritanceClaimBanner({
        relicId: 3,
        claim: {
          relicId: 3,
          claimant: GUARDIAN_ADDR,
          initiatedAt: 1700000000,
          unlockAt: Math.floor(Date.now() / 1000) + 12 * 86_400,
          active: true,
        },
        chainName: 'Base Sepolia',
        onCancelClaim: () => {},
      }),
    );
    expect(html).toContain('Pending handover claim on Archive #003');
    expect(html).toContain('Cancel Inheritance Claim');
    expect(html).toContain('Base Sepolia');
  });
});
