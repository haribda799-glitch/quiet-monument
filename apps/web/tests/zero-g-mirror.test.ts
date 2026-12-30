import {
  Blob as SdkBlob,
  Indexer as SdkIndexer,
  MemData as SdkMemData,
  Uploader as SdkUploader,
  selectNodes as sdkSelectNodes,
  type StorageNode as SdkStorageNode,
} from '@0gfoundation/0g-storage-ts-sdk';
import { concat as ethersConcat, decodeBase64, keccak256 as ethersKeccak256 } from 'ethers';
import {
  ContentHashMismatchError,
  sha256Bytes32,
  toArrayBuffer,
} from '@quiet-monument/crypto-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS,
  DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI,
  ZEROG_GALILEO_CHAIN_ID,
  ZEROG_GALILEO_EXPLORER_URL,
  ZEROG_GALILEO_FAUCET_URL,
  ZEROG_GALILEO_INDEXER_URL,
  ZEROG_GALILEO_RPC_URL,
  ZEROG_MAINNET_CHAIN_ID,
  ZEROG_MAINNET_EXPLORER_URL,
  ZEROG_MAINNET_INDEXER_URL,
  ZEROG_MAINNET_RPC_URL,
  buildZeroGExplorerTxUrl,
  computeCappedZeroGFees,
  getActiveZeroGChain,
  resolveNetworkConfig,
  zeroGGalileoChain,
  zeroGMainnetChain,
} from '../src/config/network.js';
import {
  RELIC_STATUS_ACTIVE,
  ZERO_ADDRESS,
  type KeeperSigner,
  type RelicRecord,
  type RelicRegistryAdapter,
} from '../src/services/chain.js';
import { idbSet, resetSandboxMemoryStores } from '../src/services/idbStore.js';
import {
  KeeperChainSwitchError,
  switchPrivyWalletToChain,
  viemChainToTarget,
  type Eip1193Provider,
  type Eip1193RequestArgs,
} from '../src/services/keeperAccount.js';
import { syncZeroGMirrorForRelic } from '../src/services/sealingService.js';
import {
  DEFAULT_ZEROG_PRECHECK_TIMEOUT_MS,
  DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS,
  InsufficientZeroGBalanceError,
  VerifiedZeroGBlob,
  VerifiedZeroGMerkleProof,
  ZEROG_CHUNK_SIZE,
  ZEROG_EMPTY_CHUNK_HASH,
  ZEROG_SEGMENT_SIZE,
  ZEROG_SUBMITTED_ROOTS_STORAGE_KEY,
  ZeroGDuplicateTxBlockedError,
  ZeroGMirrorError,
  ZeroGStorageAdapter,
  ZeroGUploadCancelledError,
  computeZeroGPaddedChunks,
  computeZeroGSubmissionRoot,
  createZeroGFeeCappedProvider,
  formatZeroGProgressMessage,
  hardenZeroGSdkUploader,
  parseZeroGFileInfo,
  selectZeroGShardCover,
  type ZeroGSdkUploaderLike,
  isLocalSandboxZeroGMirrorUri,
  isRealZeroGMirrorUri,
  readSubmittedZeroGRoot,
  recordSubmittedZeroGRoot,
  type ZeroGSdkDeps,
} from '../src/services/storage0g.js';
import type { ArweaveStorageAdapter } from '../src/services/storageArweave.js';

const KEEPER_ADDR = '0x12123406582b09f364BF7fDb6FF83839bb661c0B' as const;
const SAMPLE_ROOT_HASH = `0x${'ab'.repeat(32)}` as const;
const SAMPLE_ZEROG_TX_HASH = `0x${'cd'.repeat(32)}` as const;
const SAMPLE_BASE_TX_HASH = `0x${'ef'.repeat(32)}` as const;

function makeRlc1Bytes(seed = 0x42): Uint8Array {
  return new Uint8Array([0x52, 0x4c, 0x43, 0x31, 0x01, seed, 0x02, 0x03, 0x04]);
}

function makeMockSigner(chainIdHex = '0x40da'): KeeperSigner {
  return {
    account: KEEPER_ADDR,
    provider: {
      request: vi.fn(async (args: Eip1193RequestArgs) => {
        if (args.method === 'eth_chainId') {
          return chainIdHex;
        }
        return SAMPLE_BASE_TX_HASH;
      }),
    },
  };
}

function makeMockChain(setMirrorUriSpy?: ReturnType<typeof vi.fn>): RelicRegistryAdapter {
  let record: RelicRecord = {
    relicId: 1,
    keeper: KEEPER_ADDR,
    coGuardian: ZERO_ADDRESS,
    primaryUri: 'ar://abcDEF1234567890_-abcDEF1234567890_-abcDEF1',
    mirrorUri: '',
    contentHash: `0x${'0'.repeat(64)}`,
    edition: 1,
    status: RELIC_STATUS_ACTIVE,
    createdAt: 1700000000,
    updatedAt: 1700000000,
  };

  return {
    isSandbox: false,
    networkLabel: 'Base Sepolia',
    registryAddress: DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS,
    async getKeeperAddress() {
      return KEEPER_ADDR;
    },
    async getMintFee() {
      return 0n;
    },
    async getRelic() {
      return record;
    },
    async getRelics(ids) {
      return ids.map((id) => (id === record.relicId ? record : null));
    },
    async getKeeperRelics() {
      return [1];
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
    async createRelic() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async publishEdition() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async setMirrorUri(relicId, newMirrorUri, signer) {
      setMirrorUriSpy?.(relicId, newMirrorUri, signer);
      record = {
        ...record,
        mirrorUri: newMirrorUri,
        updatedAt: record.updatedAt + 10,
      };
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async sealRelic() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async revokeRelic() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async setCoGuardian() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async renounceCoGuardian() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async offerKeepership() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async cancelKeepershipOffer() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async acceptKeepership() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
    async initiateInheritance(relicId) {
      return {
        claim: {
          relicId,
          claimant: KEEPER_ADDR,
          initiatedAt: 1700000000,
          unlockAt: 1700000000 + 2_592_000,
          active: true,
        },
        txHash: SAMPLE_BASE_TX_HASH,
      };
    },
    async cancelInheritance(relicId) {
      return {
        claim: {
          relicId,
          claimant: ZERO_ADDRESS,
          initiatedAt: 0,
          unlockAt: 0,
          active: false,
        },
        txHash: SAMPLE_BASE_TX_HASH,
      };
    },
    async finalizeInheritance() {
      return { record, txHash: SAMPLE_BASE_TX_HASH };
    },
  };
}

describe('Step 4C-3b detached 0G Storage backup mirror', () => {
  beforeEach(() => {
    resetSandboxMemoryStores();
  });

  it('resolves 0G config for galileo, mainnet, custom overrides, and defaults to sandbox in test mode', () => {
    const testDefault = resolveNetworkConfig({
      MODE: 'test',
      VITE_0G_MODE: 'galileo',
    });
    expect(testDefault.zeroGMode).toBe('sandbox');

    const galileo = resolveNetworkConfig({
      MODE: 'production',
      VITE_0G_MODE: 'galileo',
    });
    expect(galileo.zeroGMode).toBe('galileo');
    expect(galileo.zeroGChainId).toBe(ZEROG_GALILEO_CHAIN_ID);
    expect(galileo.zeroGRpcUrl).toBe(ZEROG_GALILEO_RPC_URL);
    expect(galileo.zeroGIndexerUrl).toBe(ZEROG_GALILEO_INDEXER_URL);
    expect(galileo.zeroGExplorerUrl).toBe(ZEROG_GALILEO_EXPLORER_URL);
    expect(DEFAULT_ZEROG_GALILEO_MAX_PRIORITY_FEE_GWEI).toBe(105);
    expect(galileo.zeroGMaxPriorityFeeGwei).toBe(105);
    expect(getActiveZeroGChain(galileo)).toBe(zeroGGalileoChain);
    expect(buildZeroGExplorerTxUrl(SAMPLE_ZEROG_TX_HASH, galileo.zeroGExplorerUrl)).toBe(
      `${ZEROG_GALILEO_EXPLORER_URL}/tx/${SAMPLE_ZEROG_TX_HASH}`,
    );

    const galileoCustomCap = resolveNetworkConfig({
      MODE: 'production',
      VITE_0G_MODE: 'galileo',
      VITE_0G_MAX_PRIORITY_FEE_GWEI: '5',
    });
    expect(galileoCustomCap.zeroGMaxPriorityFeeGwei).toBe(5);

    const galileoUncapped = resolveNetworkConfig({
      MODE: 'production',
      VITE_0G_MODE: 'galileo',
      VITE_0G_MAX_PRIORITY_FEE_GWEI: '0',
    });
    expect(galileoUncapped.zeroGMaxPriorityFeeGwei).toBeNull();

    const mainnet = resolveNetworkConfig({
      MODE: 'production',
      VITE_0G_MODE: 'mainnet',
    });
    expect(mainnet.zeroGMode).toBe('mainnet');
    expect(mainnet.zeroGChainId).toBe(ZEROG_MAINNET_CHAIN_ID);
    expect(mainnet.zeroGRpcUrl).toBe(ZEROG_MAINNET_RPC_URL);
    expect(mainnet.zeroGIndexerUrl).toBe(ZEROG_MAINNET_INDEXER_URL);
    expect(mainnet.zeroGExplorerUrl).toBe(ZEROG_MAINNET_EXPLORER_URL);
    expect(mainnet.zeroGMaxPriorityFeeGwei).toBeNull();
    expect(getActiveZeroGChain(mainnet)).toBe(zeroGMainnetChain);
  });

  it('switches Privy wallet to 0G Galileo with Rabby unrecognized-chain addChain fallback', async () => {
    const providerCalls: Eip1193RequestArgs[] = [];
    let added = false;
    let currentChainHex = '0x14a34';

    const provider: Eip1193Provider = {
      async request(args) {
        providerCalls.push(args);
        if (args.method === 'eth_chainId') {
          return currentChainHex;
        }
        if (args.method === 'wallet_addEthereumChain') {
          added = true;
        }
        return null;
      },
    };

    const switchChain = vi.fn(async (targetId: number | `0x${string}`) => {
      if (!added) {
        throw new Error(`Unrecognized chain ID "0x${Number(targetId).toString(16)}"`);
      }
      currentChainHex = `0x${Number(targetId).toString(16)}`;
    });

    const verifiedProvider = await switchPrivyWalletToChain(
      {
        switchChain,
        getEthereumProvider: async () => provider,
      },
      viemChainToTarget(zeroGGalileoChain),
    );

    expect(verifiedProvider).toBe(provider);
    expect(switchChain).toHaveBeenCalledTimes(2);
    expect(switchChain).toHaveBeenNthCalledWith(1, ZEROG_GALILEO_CHAIN_ID);
    expect(switchChain).toHaveBeenNthCalledWith(2, ZEROG_GALILEO_CHAIN_ID);
    const addCall = providerCalls.find((c) => c.method === 'wallet_addEthereumChain');
    expect(addCall).toBeDefined();
    const addedParams = (addCall?.params as Array<{ chainId: string }>)[0];
    expect(addedParams?.chainId).toBe('0x40da');
  });

  it('does not trust cached wallet.chainId, falls through to direct wallet_switchEthereumChain, polls, and fails cleanly when stuck', async () => {
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      // Case A: cached wallet.chainId claims 16602 while provider reports 84532 until direct switch + poll.
      let ethChainIdPolls = 0;
      let directSwitchCalled = false;
      const postProviderCalls: Eip1193RequestArgs[] = [];

      const postProvider: Eip1193Provider = {
        async request(args) {
          postProviderCalls.push(args);
          if (args.method === 'wallet_switchEthereumChain') {
            directSwitchCalled = true;
            return null;
          }
          if (args.method === 'eth_chainId') {
            if (!directSwitchCalled) {
              return '0x14a34'; // 84532 Base Sepolia
            }
            ethChainIdPolls += 1;
            return ethChainIdPolls >= 2 ? '0x40da' : '0x14a34';
          }
          return null;
        },
      };

      const switchChain = vi.fn(async () => {
        // Simulates Privy embedded wallet setState resolving in ~1ms without updating provider.
      });

      const returned = await switchPrivyWalletToChain(
        {
          chainId: 'eip155:16602',
          walletClientType: 'privy',
          switchChain,
          getEthereumProvider: async () => postProvider,
        },
        viemChainToTarget(zeroGGalileoChain),
        { pollIntervalMs: 5, pollTimeoutMs: 500 },
      );

      expect(switchChain).toHaveBeenCalledTimes(1);
      expect(switchChain).toHaveBeenCalledWith(ZEROG_GALILEO_CHAIN_ID);
      expect(postProviderCalls).toContainEqual({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: '0x40da' }],
      });
      expect(ethChainIdPolls).toBeGreaterThanOrEqual(2);
      expect(returned).toBe(postProvider);

      // Case B: provider remains stuck at 84532 after direct switch -> throws KeeperChainSwitchError.
      const stuckProvider: Eip1193Provider = {
        async request(args) {
          if (args.method === 'eth_chainId') {
            return '0x14a34';
          }
          return null;
        },
      };

      let stuckErr: unknown;
      try {
        await switchPrivyWalletToChain(
          {
            chainId: 'eip155:16602',
            walletClientType: 'privy',
            switchChain: async () => {},
            getEthereumProvider: async () => stuckProvider,
          },
          viemChainToTarget(zeroGGalileoChain),
          { pollIntervalMs: 5, pollTimeoutMs: 25 },
        );
      } catch (err) {
        stuckErr = err;
      }

      expect(stuckErr).toBeInstanceOf(KeeperChainSwitchError);
      expect((stuckErr as KeeperChainSwitchError).expectedChainId).toBe(ZEROG_GALILEO_CHAIN_ID);
      expect((stuckErr as KeeperChainSwitchError).actualChainId).toBe(84532);
      expect((stuckErr as KeeperChainSwitchError).technicalDetail).toContain('16602');
      expect((stuckErr as KeeperChainSwitchError).technicalDetail).toContain('84532');
    } finally {
      consoleInfoSpy.mockRestore();
    }
  });

  it('fetches 0g://0x... via indexer HTTP endpoint, rejects non-RLC1 errors, and keeps 0g://local-* reads', async () => {
    const payload = makeRlc1Bytes(0x77);
    const fetchedUrls: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('?root=')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(toArrayBuffer(payload), { status: 200 });
    });

    const adapter = new ZeroGStorageAdapter({
      zeroGMode: 'galileo',
      fetchFn: mockFetch,
    });

    const fetched = await adapter.fetchEncryptedRelic(`0g://${SAMPLE_ROOT_HASH}`);
    expect(fetched).toEqual(payload);
    expect(fetchedUrls).toEqual([
      `${ZEROG_GALILEO_INDEXER_URL}/file?root=${encodeURIComponent(SAMPLE_ROOT_HASH)}`,
      `${ZEROG_GALILEO_INDEXER_URL}/file/${encodeURIComponent(SAMPLE_ROOT_HASH)}`,
    ]);

    // Reject HTML/JSON responses missing RLC1 header
    const badAdapter = new ZeroGStorageAdapter({
      zeroGMode: 'galileo',
      fetchFn: vi.fn(async () => new Response('{"error":"missing"}', { status: 200 })),
    });
    await expect(badAdapter.fetchEncryptedRelic(`0g://${SAMPLE_ROOT_HASH}`)).rejects.toThrow(
      /RLC1/i,
    );

    // Backwards compatibility for local sandbox IndexedDB reads
    const localUri = '0g://local-0123456789abcdef';
    await idbSet('zerog_blobs', localUri, payload);
    const localFetched = await badAdapter.fetchEncryptedRelic(localUri);
    expect(localFetched).toEqual(payload);
  });

  it('uploads via lazy ZeroGSdkDeps with explicit network/submitter, pre-flight balance check, and preserved technicalDetail', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const signer = makeMockSigner();
      const nonZeroBalanceFetch: typeof fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      );
      const zeroBalanceFetch: typeof fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      );

      let capturedNetwork: { chainId: number; name: string } | undefined;
      const uploadSpy = vi.fn(
        async (
          _file: unknown,
          _rpc: string,
          _ethSigner: unknown,
          _opts?: { submitter?: string },
        ) =>
          [
            { txHash: SAMPLE_ZEROG_TX_HASH, rootHash: SAMPLE_ROOT_HASH, txSeq: 42 },
            null,
          ] as const,
      );

      const mockDeps: ZeroGSdkDeps = {
        Blob: class MockBlob {
          async merkleTree() {
            return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
              { rootHash(): string | null },
              Error | null,
            ];
          }
        },
        Indexer: class MockIndexer {
          async upload(
            file: unknown,
            rpc: string,
            ethSigner: unknown,
            uploadOpts?: { submitter?: string },
          ) {
            return uploadSpy(file, rpc, ethSigner, uploadOpts) as unknown as [
              { txHash: string; rootHash: string; txSeq: number },
              Error | null,
            ];
          }
        },
        BrowserProvider: class MockBrowserProvider {
          constructor(_provider: unknown, network?: { chainId: number; name: string }) {
            capturedNetwork = network;
          }
          async getSigner(addr?: string) {
            return { address: addr };
          }
        },
      };

      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        fetchFn: nonZeroBalanceFetch,
        loadZeroGDeps: async () => mockDeps,
      });

      const result = await adapter.uploadEncryptedRelic(makeRlc1Bytes(0x33), { signer });
      expect(result.uri).toBe(`0g://${SAMPLE_ROOT_HASH}`);
      expect(result.rootHash).toBe(SAMPLE_ROOT_HASH);
      expect(result.txHash).toBe(SAMPLE_ZEROG_TX_HASH);
      expect(capturedNetwork).toEqual({
        chainId: ZEROG_GALILEO_CHAIN_ID,
        name: '0G Galileo Testnet',
      });
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      expect(uploadSpy.mock.calls[0]?.[3]).toMatchObject({
        submitter: KEEPER_ADDR,
        onProgress: expect.any(Function),
      });

      // 1. Pre-flight eth_getBalance === 0x0 immediately throws InsufficientZeroGBalanceError
      //    and skips Indexer.upload completely.
      uploadSpy.mockClear();
      const zeroBalAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        fetchFn: zeroBalanceFetch,
        loadZeroGDeps: async () => mockDeps,
      });
      let zeroErr: unknown;
      try {
        await zeroBalAdapter.uploadEncryptedRelic(makeRlc1Bytes(0x33), { signer });
      } catch (err) {
        zeroErr = err;
      }
      expect(zeroErr).toBeInstanceOf(InsufficientZeroGBalanceError);
      expect((zeroErr as InsufficientZeroGBalanceError).faucetUrl).toBe(ZEROG_GALILEO_FAUCET_URL);
      expect((zeroErr as InsufficientZeroGBalanceError).technicalDetail).toContain('0x0');
      expect((zeroErr as Error).message.toLowerCase()).not.toMatch(
        /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/,
      );
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalled();

      // 2. Ethers v6 INSUFFICIENT_FUNDS maps cleanly with technicalDetail preserved.
      const lowBalanceAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        fetchFn: nonZeroBalanceFetch,
        loadZeroGDeps: async () => ({
          ...mockDeps,
          Indexer: class FailingIndexer {
            async upload() {
              const ethersErr = Object.assign(new Error('insufficient funds for gas'), {
                code: 'INSUFFICIENT_FUNDS',
                shortMessage: 'insufficient funds for intrinsic transaction cost',
              });
              return [{ txHash: '', rootHash: '', txSeq: 0 }, ethersErr] as [
                { txHash: string; rootHash: string; txSeq: number },
                Error | null,
              ];
            }
          },
        }),
      });

      let caught: unknown;
      try {
        await lowBalanceAdapter.uploadEncryptedRelic(makeRlc1Bytes(0x33), { signer });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InsufficientZeroGBalanceError);
      expect((caught as InsufficientZeroGBalanceError).technicalDetail).toContain(
        'INSUFFICIENT_FUNDS',
      );

      // 3. Cryptic CALL_EXCEPTION keeps calm message and preserves raw detail.
      const callExAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        fetchFn: nonZeroBalanceFetch,
        loadZeroGDeps: async () => ({
          ...mockDeps,
          Indexer: class CallExceptionIndexer {
            async upload() {
              const callErr = Object.assign(new Error('CALL_EXCEPTION: execution reverted'), {
                code: 'CALL_EXCEPTION',
                reason: 'missing revert data',
              });
              return [{ txHash: '', rootHash: '', txSeq: 0 }, callErr] as [
                { txHash: string; rootHash: string; txSeq: number },
                Error | null,
              ];
            }
          },
        }),
      });

      let callCaught: unknown;
      try {
        await callExAdapter.uploadEncryptedRelic(makeRlc1Bytes(0x33), { signer });
      } catch (err) {
        callCaught = err;
      }
      expect(callCaught).toBeInstanceOf(ZeroGMirrorError);
      expect((callCaught as Error).message.toLowerCase()).not.toMatch(
        /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase|call_exception)\b/,
      );
      expect((callCaught as ZeroGMirrorError).technicalDetail).toContain('CALL_EXCEPTION');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('fails fast with technicalDetail if signer provider still reports Base Sepolia (84532) before BrowserProvider', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const wrongChainSigner = makeMockSigner('0x14a34'); // 84532
      const browserProviderCtorSpy = vi.fn();
      const uploadSpy = vi.fn();

      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        fetchFn: vi.fn(
          async () =>
            new Response(
              JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        ),
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class MockIndexer {
            async upload() {
              uploadSpy();
              return [
                { txHash: SAMPLE_ZEROG_TX_HASH, rootHash: SAMPLE_ROOT_HASH, txSeq: 1 },
                null,
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class MockBrowserProvider {
            constructor() {
              browserProviderCtorSpy();
            }
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      let caught: unknown;
      try {
        await adapter.uploadEncryptedRelic(makeRlc1Bytes(0x44), {
          signer: wrongChainSigner,
          walletHint: 'privy',
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ZeroGMirrorError);
      expect((caught as Error).message).toContain('Could not switch your account to 0G Galileo');
      expect((caught as Error).message.toLowerCase()).not.toMatch(
        /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/,
      );
      expect((caught as ZeroGMirrorError).technicalDetail).toContain('"expected":16602');
      expect((caught as ZeroGMirrorError).technicalDetail).toContain('"actual":84532');
      expect((caught as ZeroGMirrorError).technicalDetail).toContain('"walletHint":"privy"');
      expect(browserProviderCtorSpy).not.toHaveBeenCalled();
      expect(uploadSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('orchestrates detached syncZeroGMirrorForRelic with SHA-256 gate, ordered chain switches, and safe error rollback', async () => {
    const validBytes = makeRlc1Bytes(0x55);
    const validHash = await sha256Bytes32(validBytes);
    const signer = makeMockSigner();
    const verifiedZeroGProvider: Eip1193Provider = {
      request: vi.fn(async (args: Eip1193RequestArgs) =>
        args.method === 'eth_chainId' ? '0x40da' : SAMPLE_ZEROG_TX_HASH,
      ),
    };
    const verifiedBaseProvider: Eip1193Provider = {
      request: vi.fn(async (args: Eip1193RequestArgs) =>
        args.method === 'eth_chainId' ? '0x14a34' : SAMPLE_BASE_TX_HASH,
      ),
    };
    let capturedBrowserProviderArg: unknown;

    const order: string[] = [];
    const switchToZeroG = vi.fn(async () => {
      order.push('switch-0g');
      return verifiedZeroGProvider;
    });
    const switchToBase = vi.fn(async () => {
      order.push('switch-base');
      return verifiedBaseProvider;
    });
    const setMirrorUriSpy = vi.fn(
      (_relicId: number, _newMirrorUri: string, _signer?: KeeperSigner) => {
        order.push('set-mirror-uri');
      },
    );

    const arweaveAdapter: ArweaveStorageAdapter = {
      isSandbox: false,
      async uploadEncryptedRelic() {
        throw new Error('unused');
      },
      async fetchEncryptedRelic() {
        order.push('fetch-arweave');
        return validBytes;
      },
    };

    const nonZeroBalanceFetch: typeof fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const mockZeroG = new ZeroGStorageAdapter({
      zeroGMode: 'galileo',
      fetchFn: nonZeroBalanceFetch,
      loadZeroGDeps: async () => ({
        Blob: class MockBlob {
          async merkleTree() {
            return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
              { rootHash(): string | null },
              Error | null,
            ];
          }
        },
        Indexer: class MockIndexer {
          async upload() {
            order.push('upload-0g');
            return [
              { txHash: SAMPLE_ZEROG_TX_HASH, rootHash: SAMPLE_ROOT_HASH, txSeq: 7 },
              null,
            ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
          }
        },
        BrowserProvider: class MockBrowserProvider {
          constructor(provider: unknown) {
            capturedBrowserProviderArg = provider;
          }
          async getSigner(addr?: string) {
            return { address: addr };
          }
        },
      }),
    });

    const chain = makeMockChain(setMirrorUriSpy);

    // 1. Refuses to switch chains or upload if Arweave bytes do not match expectedContentHash
    const wrongBytes = makeRlc1Bytes(0x99);
    await expect(
      syncZeroGMirrorForRelic({
        relicId: 1,
        encryptedBytes: wrongBytes,
        primaryUri: 'ar://primary',
        expectedContentHash: validHash,
        switchToZeroG,
        switchToBase,
        getSigner: async () => signer,
        adapters: { arweave: arweaveAdapter, zerog: mockZeroG, chain },
      }),
    ).rejects.toBeInstanceOf(ContentHashMismatchError);
    expect(switchToZeroG).not.toHaveBeenCalled();
    expect(setMirrorUriSpy).not.toHaveBeenCalled();

    // 2. Full ordered detached mirror sync
    const synced = await syncZeroGMirrorForRelic({
      relicId: 1,
      primaryUri: 'ar://primary',
      expectedContentHash: validHash,
      switchToZeroG,
      switchToBase,
      getSigner: async () => signer,
      adapters: { arweave: arweaveAdapter, zerog: mockZeroG, chain },
    });

    expect(order).toEqual([
      'fetch-arweave',
      'switch-0g',
      'upload-0g',
      'switch-base',
      'set-mirror-uri',
    ]);
    // BrowserProvider receives a scoped wrapper delegating directly to verifiedZeroGProvider.
    expect(capturedBrowserProviderArg).toBeDefined();
    await (capturedBrowserProviderArg as Eip1193Provider).request({ method: 'eth_chainId' });
    expect(verifiedZeroGProvider.request).toHaveBeenCalledWith({ method: 'eth_chainId' });
    expect(setMirrorUriSpy.mock.calls[0]?.[2]).toMatchObject({
      account: KEEPER_ADDR,
      provider: verifiedBaseProvider,
    });
    expect(synced.mirrorUri).toBe(`0g://${SAMPLE_ROOT_HASH}`);
    expect(synced.zeroGTxHash).toBe(SAMPLE_ZEROG_TX_HASH);
    expect(synced.registryTxHash).toBe(SAMPLE_BASE_TX_HASH);
    expect(synced.record.mirrorUri).toBe(`0g://${SAMPLE_ROOT_HASH}`);

    // 3. Insufficient 0G balance triggers best-effort switch back to Base and NEVER calls setMirrorUri
    setMirrorUriSpy.mockClear();
    switchToBase.mockClear();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const emptyZeroG = new ZeroGStorageAdapter({
      zeroGMode: 'galileo',
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
      loadZeroGDeps: async () => ({
        Blob: class MockBlob {
          async merkleTree() {
            return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
              { rootHash(): string | null },
              Error | null,
            ];
          }
        },
        Indexer: class EmptyIndexer {
          async upload() {
            return [
              { txHash: '', rootHash: '', txSeq: 0 },
              new Error('insufficient funds'),
            ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
          }
        },
        BrowserProvider: class MockBrowserProvider {
          async getSigner(addr?: string) {
            return { address: addr };
          }
        },
      }),
    });

    await expect(
      syncZeroGMirrorForRelic({
        relicId: 1,
        encryptedBytes: validBytes,
        primaryUri: 'ar://primary',
        expectedContentHash: validHash,
        switchToZeroG,
        switchToBase,
        getSigner: async () => signer,
        adapters: { arweave: arweaveAdapter, zerog: emptyZeroG, chain },
      }),
    ).rejects.toBeInstanceOf(InsufficientZeroGBalanceError);
    consoleErrorSpy.mockRestore();
    expect(switchToBase).toHaveBeenCalledTimes(1);
    expect(setMirrorUriSpy).not.toHaveBeenCalled();
  });

  it('validates real 0g://0x<64-hex> URIs, rejects 0g://local-..., and fails cleanly on step timeouts', async () => {
    expect(isRealZeroGMirrorUri(`0g://${SAMPLE_ROOT_HASH}`)).toBe(true);
    expect(isRealZeroGMirrorUri('0g://local-0123456789abcdef')).toBe(false);
    expect(isRealZeroGMirrorUri('')).toBe(false);
    expect(isRealZeroGMirrorUri('0g://0x1234')).toBe(false);
    expect(isRealZeroGMirrorUri('ar://abcDEF1234567890')).toBe(false);

    expect(isLocalSandboxZeroGMirrorUri('0g://local-0123456789abcdef')).toBe(true);
    expect(isLocalSandboxZeroGMirrorUri(`0g://${SAMPLE_ROOT_HASH}`)).toBe(false);
    expect(isLocalSandboxZeroGMirrorUri('')).toBe(false);

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const validBytes = makeRlc1Bytes(0x66);
      const validHash = await sha256Bytes32(validBytes);
      const signer = makeMockSigner();
      const arweaveAdapter: ArweaveStorageAdapter = {
        isSandbox: false,
        async uploadEncryptedRelic() {
          throw new Error('unused');
        },
        async fetchEncryptedRelic() {
          return validBytes;
        },
      };
      const chain = makeMockChain();

      // 1. Timeout during switchToZeroG
      const stallingSwitch = () => new Promise<void>(() => {});
      let switchErr: unknown;
      try {
        await syncZeroGMirrorForRelic({
          relicId: 1,
          encryptedBytes: validBytes,
          primaryUri: 'ar://primary',
          expectedContentHash: validHash,
          switchToZeroG: stallingSwitch,
          switchToBase: async () => {},
          getSigner: async () => signer,
          adapters: { arweave: arweaveAdapter, zerog: new ZeroGStorageAdapter({ zeroGMode: 'galileo' }), chain },
          timeouts: { networkStepMs: 25, uploadMs: 50 },
        });
      } catch (err) {
        switchErr = err;
      }
      expect(switchErr).toBeInstanceOf(ZeroGMirrorError);
      expect((switchErr as ZeroGMirrorError).technicalDetail).toContain('3. switch to 0G Galileo');
      expect((switchErr as ZeroGMirrorError).technicalDetail).toContain('timed out');
      expect((switchErr as Error).message.toLowerCase()).not.toMatch(
        /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/,
      );

      // 2. Timeout during stalling indexer.upload preserves last SDK status in technicalDetail
      const nonZeroBalanceFetch: typeof fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      );
      const stallingAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        uploadTimeoutMs: 30,
        fetchFn: nonZeroBalanceFetch,
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class StallingIndexer {
            async upload(
              _file: unknown,
              _rpc: string,
              _signer: unknown,
              uploadOpts?: { submitter?: string; onProgress?: (message: string) => void },
            ) {
              uploadOpts?.onProgress?.('Waiting for storage node to sync (height=123)...');
              return new Promise<[{ txHash: string; rootHash: string; txSeq: number }, Error | null]>(
                () => {},
              );
            }
          },
          BrowserProvider: class MockBrowserProvider {
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      let uploadTimeoutErr: unknown;
      try {
        await stallingAdapter.uploadEncryptedRelic(validBytes, { signer });
      } catch (err) {
        uploadTimeoutErr = err;
      }
      expect(uploadTimeoutErr).toBeInstanceOf(ZeroGMirrorError);
      expect((uploadTimeoutErr as ZeroGMirrorError).technicalDetail).toContain('6. indexer.upload');
      expect((uploadTimeoutErr as ZeroGMirrorError).technicalDetail).toContain(
        'Waiting for 0G storage node to catch up (block 123)...',
      );
    } finally {
      consoleErrorSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  });

  it('caps inflated 2000 gwei Galileo priority fee via computeCappedZeroGFees and scoped EIP-1193 proxy', async () => {
    // 1. Pure fee cap calculation
    expect(
      computeCappedZeroGFees({
        baseFeeWei: 7n,
        rpcPriorityFeeWei: 2_000_000_000_000n,
        capPriorityFeeGwei: 3,
      }),
    ).toEqual({
      maxPriorityFeePerGas: 3_000_000_000n,
      maxFeePerGas: 3_000_000_014n,
      wasCapped: true,
    });

    expect(
      computeCappedZeroGFees({
        baseFeeWei: 100n,
        rpcPriorityFeeWei: 1_000_000_000n,
        capPriorityFeeGwei: 3,
      }),
    ).toEqual({
      maxPriorityFeePerGas: 1_000_000_000n,
      maxFeePerGas: 1_000_000_200n,
      wasCapped: false,
    });

    expect(
      computeCappedZeroGFees({
        baseFeeWei: 7n,
        rpcPriorityFeeWei: 2_000_000_000_000n,
        capPriorityFeeGwei: null,
      }),
    ).toEqual({
      maxPriorityFeePerGas: 2_000_000_000_000n,
      maxFeePerGas: 2_000_000_000_014n,
      wasCapped: false,
    });

    expect(
      computeCappedZeroGFees({
        baseFeeWei: 0n,
        rpcPriorityFeeWei: 5_000_000_000n,
        capPriorityFeeGwei: 0.2,
      }),
    ).toEqual({
      maxPriorityFeePerGas: 200_000_000n,
      maxFeePerGas: 1_000_000_000n,
      wasCapped: true,
    });

    // 2. Scoped EIP-1193 proxy intercepts oracle RPCs and clamps eth_sendTransaction without mutating inputs/base provider
    const forwardedCalls: Eip1193RequestArgs[] = [];
    const baseProvider: Eip1193Provider = {
      async request(args) {
        forwardedCalls.push(args);
        if (args.method === 'eth_maxPriorityFeePerGas') {
          return '0x1d1a94a2000'; // 2000 gwei
        }
        return SAMPLE_ZEROG_TX_HASH;
      },
    };

    const capped = computeCappedZeroGFees({
      baseFeeWei: 7n,
      rpcPriorityFeeWei: 2_000_000_000_000n,
      capPriorityFeeGwei: 3,
    });
    const proxy = createZeroGFeeCappedProvider(baseProvider, capped);

    expect(await proxy.request({ method: 'eth_maxPriorityFeePerGas' })).toBe('0xb2d05e00'); // 3 gwei
    expect(await proxy.request({ method: 'eth_gasPrice' })).toBe('0xb2d05e0e'); // 3_000_000_014 wei
    expect(forwardedCalls).toHaveLength(0);

    // Inflated legacy + EIP-1559 tx is sanitized & clamped without mutating original object
    const originalTx = {
      from: KEEPER_ADDR,
      to: KEEPER_ADDR,
      type: '0x0',
      gasPrice: '0x1d1a94a2008',
      maxPriorityFeePerGas: '0x1d1a94a2000',
      maxFeePerGas: '0x1d1a94a2008',
    };
    await proxy.request({ method: 'eth_sendTransaction', params: [originalTx] });
    expect(originalTx.gasPrice).toBe('0x1d1a94a2008'); // caller object untouched
    const forwardedTx = (forwardedCalls[0]?.params as Array<Record<string, unknown>>)[0];
    expect(forwardedTx?.gasPrice).toBeUndefined();
    expect(forwardedTx?.type).toBeUndefined();
    expect(forwardedTx?.maxPriorityFeePerGas).toBe('0xb2d05e00');
    expect(forwardedTx?.maxFeePerGas).toBe('0xb2d05e0e');

    // Missing fee fields receive capped EIP-1559 fees
    await proxy.request({
      method: 'eth_sendTransaction',
      params: [{ from: KEEPER_ADDR, to: KEEPER_ADDR, value: '0x0' }],
    });
    const missingFeeTx = (forwardedCalls[1]?.params as Array<Record<string, unknown>>)[0];
    expect(missingFeeTx?.maxPriorityFeePerGas).toBe('0xb2d05e00');
    expect(missingFeeTx?.maxFeePerGas).toBe('0xb2d05e0e');

    // Underlying provider remains untouched outside the proxy
    expect(await baseProvider.request({ method: 'eth_maxPriorityFeePerGas' })).toBe(
      '0x1d1a94a2000',
    );

    // 3. End-to-end ZeroGStorageAdapter wraps provider passed into BrowserProvider when oracle spikes
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rpcFetch: typeof fetch = vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
        if (body.method === 'eth_getBalance') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x16345785d8a0000' }), // 0.1 0G
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (body.method === 'eth_getBlockByNumber') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { baseFeePerGas: '0x7' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (body.method === 'eth_maxPriorityFeePerGas') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1d1a94a2000' }), // 2000 gwei
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      let capturedProvider: Eip1193Provider | undefined;
      const underlyingCalls: Eip1193RequestArgs[] = [];
      const signer: KeeperSigner = {
        account: KEEPER_ADDR,
        provider: {
          async request(args) {
            underlyingCalls.push(args);
            if (args.method === 'eth_chainId') return '0x40da';
            return SAMPLE_ZEROG_TX_HASH;
          },
        },
      };

      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        maxPriorityFeeGwei: 3,
        fetchFn: rpcFetch,
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class MockIndexer {
            async upload() {
              expect(capturedProvider).toBeDefined();
              expect(capturedProvider).not.toBe(signer.provider);
              expect(
                await capturedProvider!.request({ method: 'eth_maxPriorityFeePerGas' }),
              ).toBe('0xb2d05e00');
              await capturedProvider!.request({
                method: 'eth_sendTransaction',
                params: [{ from: KEEPER_ADDR, gasPrice: '0x1d1a94a2008' }],
              });
              return [
                { txHash: SAMPLE_ZEROG_TX_HASH, rootHash: SAMPLE_ROOT_HASH, txSeq: 9 },
                null,
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class MockBrowserProvider {
            constructor(provider: unknown) {
              capturedProvider = provider as Eip1193Provider;
            }
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      const uploaded = await adapter.uploadEncryptedRelic(makeRlc1Bytes(0x77), { signer });
      expect(uploaded.uri).toBe(`0g://${SAMPLE_ROOT_HASH}`);
      const sentCall = underlyingCalls.find((c) => c.method === 'eth_sendTransaction');
      expect((sentCall?.params as Array<Record<string, unknown>>)[0]).toMatchObject({
        from: KEEPER_ADDR,
        maxPriorityFeePerGas: '0xb2d05e00',
        maxFeePerGas: '0xb2d05e0e',
      });
      expect(
        ((sentCall?.params as Array<Record<string, unknown>>)[0] ?? {}).gasPrice,
      ).toBeUndefined();

      // 4. Underpriced RPC error preserves exact floor message in technicalDetail
      const underpricedAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        maxPriorityFeeGwei: 3,
        fetchFn: rpcFetch,
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class UnderpricedIndexer {
            async upload() {
              return [
                { txHash: '', rootHash: '', txSeq: 0 },
                new Error('transaction underpriced: gas price below minimum 5000000000'),
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class MockBrowserProvider {
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      let underpricedErr: unknown;
      try {
        await underpricedAdapter.uploadEncryptedRelic(makeRlc1Bytes(0x78), { signer });
      } catch (err) {
        underpricedErr = err;
      }
      expect(underpricedErr).toBeInstanceOf(ZeroGMirrorError);
      expect((underpricedErr as ZeroGMirrorError).technicalDetail).toContain(
        'gas price below minimum 5000000000',
      );
      expect((underpricedErr as Error).message.toLowerCase()).not.toMatch(
        /\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/,
      );
    } finally {
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('short-circuits already-synced 0G archives and resumes submitted rootHashes with skipTx: true and finalityRequired: false', async () => {
    expect(DEFAULT_ZEROG_UPLOAD_TIMEOUT_MS).toBe(360_000);
    expect(
      formatZeroGProgressMessage(
        'Waiting for storage node to sync (height=73251717)...',
        73252000,
      ),
    ).toBe('Waiting for 0G storage node to catch up (block 73251717 of ~73252000)...');

    const map = new Map<string, string>();
    const memStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    };

    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const payload = makeRlc1Bytes(0x88);

      // (a) Already downloadable on indexer -> skips indexer.upload, BrowserProvider, and wallet calls.
      const providerSpy = vi.fn(async () => '0x40da');
      const uploadSpy = vi.fn();
      const browserProviderSpy = vi.fn();

      const alreadySyncedAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        storage: memStorage,
        fetchFn: vi.fn(async (input) => {
          const url = String(input);
          if (url.includes(`/file?root=${encodeURIComponent(SAMPLE_ROOT_HASH)}`)) {
            return new Response(toArrayBuffer(payload), { status: 200 });
          }
          return new Response('Not Found', { status: 404 });
        }),
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class UnusedIndexer {
            async upload() {
              uploadSpy();
              return [
                { txHash: '', rootHash: SAMPLE_ROOT_HASH, txSeq: 1 },
                null,
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class UnusedBrowserProvider {
            constructor() {
              browserProviderSpy();
            }
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      const already = await alreadySyncedAdapter.uploadEncryptedRelic(payload, {
        signer: { account: KEEPER_ADDR, provider: { request: providerSpy } },
      });
      expect(already).toEqual({
        uri: `0g://${SAMPLE_ROOT_HASH}`,
        rootHash: SAMPLE_ROOT_HASH,
        alreadySynced: true,
      });
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(browserProviderSpy).not.toHaveBeenCalled();
      expect(providerSpy).not.toHaveBeenCalled();

      // (b) Previously submitted rootHash in sessionStorage -> passes skipTx: true & finalityRequired: false,
      //     emits 'resuming-0g', and blocks duplicate eth_sendTransaction.
      recordSubmittedZeroGRoot(
        ZEROG_GALILEO_CHAIN_ID,
        SAMPLE_ROOT_HASH,
        {
          submittedAt: Date.now(),
          txHash: SAMPLE_ZEROG_TX_HASH,
          submitter: KEEPER_ADDR,
        },
        memStorage,
      );
      expect(map.has(ZEROG_SUBMITTED_ROOTS_STORAGE_KEY)).toBe(true);

      let capturedUploadOpts:
        | { submitter?: string; skipTx?: boolean; finalityRequired?: boolean }
        | undefined;
      let duplicateTxRejected = false;
      const stages: string[] = [];
      const walletSendSpy = vi.fn(async () => SAMPLE_ZEROG_TX_HASH);

      const resumeAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        storage: memStorage,
        resumePollIntervalMs: 5,
        fetchFn: vi.fn(async (input, init) => {
          const url = String(input);
          if (url.includes('/file?root=')) {
            return new Response('Not Found', { status: 404 });
          }
          const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
          if (body.method === 'eth_getTransactionReceipt') {
            return new Response(
              JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: '0x1' } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (body.method === 'eth_blockNumber') {
            return new Response(
              JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x45dba80' }), // 73251456
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
        loadZeroGDeps: async () => {
          let wrappedProvider: Eip1193Provider | undefined;
          return {
            Blob: class MockBlob {
              async merkleTree() {
                return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                  { rootHash(): string | null },
                  Error | null,
                ];
              }
            },
            Indexer: class ResumingIndexer {
              async upload(
                _file: unknown,
                _rpc: string,
                _signer: unknown,
                uploadOpts?: {
                  submitter?: string;
                  skipTx?: boolean;
                  finalityRequired?: boolean;
                  onProgress?: (message: string) => void;
                },
              ) {
                capturedUploadOpts = uploadOpts;
                uploadOpts?.onProgress?.('Waiting for storage node to sync (height=73251400)...');
                try {
                  await wrappedProvider?.request({
                    method: 'eth_sendTransaction',
                    params: [{ from: KEEPER_ADDR }],
                  });
                } catch (dupErr) {
                  duplicateTxRejected = dupErr instanceof ZeroGDuplicateTxBlockedError;
                }
                return [
                  { txHash: '', rootHash: SAMPLE_ROOT_HASH, txSeq: 5 },
                  null,
                ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
              }
            },
            BrowserProvider: class MockBrowserProvider {
              constructor(provider: unknown) {
                wrappedProvider = provider as Eip1193Provider;
              }
              async getSigner(addr?: string) {
                return { address: addr };
              }
            },
          };
        },
      });

      const resumed = await resumeAdapter.uploadEncryptedRelic(payload, {
        signer: {
          account: KEEPER_ADDR,
          provider: {
            async request(args) {
              if (args.method === 'eth_chainId') return '0x40da';
              if (args.method === 'eth_sendTransaction') return walletSendSpy();
              return null;
            },
          },
        },
        onProgress: (stage) => stages.push(stage),
      });

      expect(capturedUploadOpts).toMatchObject({
        submitter: KEEPER_ADDR,
        skipTx: true,
        finalityRequired: false,
      });
      expect(stages).toContain('resuming-0g');
      expect(duplicateTxRejected).toBe(true);
      expect(walletSendSpy).not.toHaveBeenCalled();
      expect(resumed).toEqual({
        uri: `0g://${SAMPLE_ROOT_HASH}`,
        rootHash: SAMPLE_ROOT_HASH,
        txHash: SAMPLE_ZEROG_TX_HASH,
      });

      // (c) Stale missing-log-entry error clears qm_0g_submitted_roots so user can retry cleanly.
      const staleAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        storage: memStorage,
        fetchFn: vi.fn(async (input) => {
          if (String(input).includes('/file?root=')) {
            return new Response('Not Found', { status: 404 });
          }
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }),
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class MissingLogIndexer {
            async upload() {
              return [
                { txHash: '', rootHash: '', txSeq: 0 },
                new Error('Failed to get log entry'),
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class MockBrowserProvider {
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      await expect(
        staleAdapter.uploadEncryptedRelic(payload, {
          signer: makeMockSigner('0x40da'),
        }),
      ).rejects.toBeInstanceOf(ZeroGMirrorError);
      expect(
        readSubmittedZeroGRoot(ZEROG_GALILEO_CHAIN_ID, SAMPLE_ROOT_HASH, Date.now(), memStorage),
      ).toBeNull();
    } finally {
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('0G SDK waitForLogEntry sharded-node stall on Galileo (root cause + fix)', () => {
  const GALILEO_ROOT = '0x279aaaf2ce02b10cbe585f6a07ceb4ed1a3e63ae50ddae2bd38ef774b73afa8b';
  const FLOW_ADDRESS = '0x22e03a6a89b950f1c82ec5e74f8eca321a105296';
  const NODE_A = 'http://34.19.125.196:5678'; // shard 0/2 — already returns FileInfo
  const NODE_B = 'http://34.169.28.106:5678'; // shard 1/2 — lagging, returns null
  const NODE_C = 'http://34.102.76.235:5678'; // shard 1/2 — healthy replica of shard 1
  const TRUSTED = [
    { url: NODE_A, config: { shardId: 0, numShard: 2 }, latency: 0, since: 0 },
    { url: NODE_B, config: { shardId: 1, numShard: 2 }, latency: 0, since: 0 },
    { url: NODE_C, config: { shardId: 1, numShard: 2 }, latency: 25, since: 0 },
  ];
  const LAGGING_HEIGHT = 73258408;

  interface FakeNode {
    url: string;
    getFileInfo: ReturnType<typeof vi.fn>;
    getFileInfoByTxSeq: ReturnType<typeof vi.fn>;
    getStatus: ReturnType<typeof vi.fn>;
    getShardConfig: ReturnType<typeof vi.fn>;
    uploadSegmentsByTxSeq: ReturnType<typeof vi.fn>;
  }

  function galileoFileInfo(root: string, size: number, seq = 165117) {
    return {
      tx: {
        streamIds: [],
        data: [],
        dataMerkleRoot: root,
        merkleNodes: [],
        startEntryIndex: 2029789184,
        size,
        seq,
      },
      finalized: false,
      isCached: false,
      uploadedSegNum: 0,
      pruned: false,
    };
  }

  function makeGalileoCluster(fileSize: number, synced: Record<string, boolean>) {
    const uploads: Array<{ url: string; txSeq: number; indexes: number[] }> = [];
    const nodes = new Map<string, FakeNode>();
    const rpc = async (url: string, method: string, params: readonly unknown[]): Promise<unknown> => {
      const trusted = TRUSTED.find((n) => n.url === url);
      if (trusted === undefined) return undefined;
      const hasEntry = synced[url] === true;
      switch (method) {
        case 'zgs_getFileInfo':
          return hasEntry ? galileoFileInfo(String(params[0]), fileSize) : null;
        case 'zgs_getFileInfoByTxSeq':
          return hasEntry ? galileoFileInfo(GALILEO_ROOT, fileSize, Number(params[0])) : null;
        case 'zgs_getStatus':
          return {
            connectedPeers: 2,
            logSyncHeight: LAGGING_HEIGHT,
            nextTxSeq: 165121,
            networkIdentity: { chainId: 16602, flowAddress: FLOW_ADDRESS },
          };
        case 'zgs_getShardConfig':
          return trusted.config;
        default:
          return undefined;
      }
    };
    for (const { url } of TRUSTED) {
      nodes.set(url, {
        url,
        getFileInfo: vi.fn(async (root: string, needAvailable: boolean) =>
          rpc(url, 'zgs_getFileInfo', [root, needAvailable]),
        ),
        getFileInfoByTxSeq: vi.fn(async (txSeq: number) => rpc(url, 'zgs_getFileInfoByTxSeq', [txSeq])),
        getStatus: vi.fn(async () => rpc(url, 'zgs_getStatus', [])),
        getShardConfig: vi.fn(async () => rpc(url, 'zgs_getShardConfig', [])),
        uploadSegmentsByTxSeq: vi.fn(async (segs: Array<{ index: number }>, txSeq: number) => {
          uploads.push({ url, txSeq, indexes: segs.map((s) => s.index) });
          return null;
        }),
      });
    }
    const node = (url: string): FakeNode => {
      const found = nodes.get(url);
      if (found === undefined) throw new Error(`unknown node ${url}`);
      return found;
    };
    return { rpc, node, uploads };
  }

  it('reproduces the SDK infinite loop when one pinned shard node returns null, and the hardened waiter confirms via a healthy shard cover', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      // SDK `selectNodes(trusted, 1, 'min')` on Galileo pins BOTH the first shard-0 AND the
      // first shard-1 node — i.e. the lagging NODE_B, never the healthy NODE_C replica.
      const [pinned, ok] = sdkSelectNodes(TRUSTED, 1, 'min');
      expect(ok).toBe(true);
      expect(pinned.map((n) => n.url)).toEqual([NODE_A, NODE_B]);

      const cluster = makeGalileoCluster(588607, { [NODE_A]: true, [NODE_B]: false, [NODE_C]: true });
      const uploader = new SdkUploader(
        [cluster.node(NODE_A), cluster.node(NODE_B)] as unknown as SdkStorageNode[],
        ZEROG_GALILEO_RPC_URL,
        {} as never,
      );

      // (1) Unpatched SDK `waitForLogEntry(root, false, 0, false)` never resolves: NODE_A
      //     already has FileInfo, but the loop restarts on NODE_B's `null` every second.
      vi.useFakeTimers();
      const sdkProgress: string[] = [];
      let settled = false;
      try {
        void uploader
          .waitForLogEntry(GALILEO_ROOT, false, 0, false, (m) => sdkProgress.push(m))
          .then(() => {
            settled = true;
          });
        await vi.advanceTimersByTimeAsync(10_000);
      } finally {
        vi.useRealTimers();
      }
      expect(settled).toBe(false);
      expect(cluster.node(NODE_A).getFileInfo).toHaveBeenCalledTimes(10);
      expect(cluster.node(NODE_A).getFileInfo).toHaveBeenCalledWith(GALILEO_ROOT, true);
      expect(cluster.node(NODE_B).getFileInfo).toHaveBeenCalledTimes(10);
      expect(cluster.node(NODE_B).getFileInfoByTxSeq).not.toHaveBeenCalled();
      expect(cluster.node(NODE_C).getFileInfo).not.toHaveBeenCalled();
      expect(sdkProgress).toHaveLength(10);
      expect(new Set(sdkProgress)).toEqual(
        new Set([`Waiting for storage node to sync (height=${LAGGING_HEIGHT})...`]),
      );

      // (2) Hardened instance: confirms as soon as a complete shard cover (A + C) has the
      //     entry and re-points `uploader.nodes` away from the lagging NODE_B.
      hardenZeroGSdkUploader(uploader as unknown as ZeroGSdkUploaderLike, {
        rpc: cluster.rpc,
        loadTrustedNodes: async () => TRUSTED,
        createStorageNode: (url) => cluster.node(url),
        deadlineMs: Date.now() + 5_000,
        pollIntervalMs: 5,
      });
      const info = (await uploader.waitForLogEntry(GALILEO_ROOT, false, 0, false)) as {
        tx: { seq: number; size: number };
      } | null;
      expect(info?.tx.seq).toBe(165117);
      expect(info?.tx.size).toBe(588607);
      expect(uploader.nodes.map((n) => n.url)).toEqual([NODE_A, NODE_C]);

      // (3) Bounded: if no shard cover ever confirms, it fails with a typed error (no hang).
      const emptyCluster = makeGalileoCluster(588607, {});
      const stalled = new SdkUploader(
        [emptyCluster.node(NODE_A), emptyCluster.node(NODE_B)] as unknown as SdkStorageNode[],
        ZEROG_GALILEO_RPC_URL,
        {} as never,
      );
      hardenZeroGSdkUploader(stalled as unknown as ZeroGSdkUploaderLike, {
        rpc: emptyCluster.rpc,
        loadTrustedNodes: async () => TRUSTED,
        deadlineMs: Date.now() + 40,
        pollIntervalMs: 10,
      });
      const stalledErr = await stalled
        .waitForLogEntry(GALILEO_ROOT, false, 0, false)
        .catch((e: unknown) => e);
      expect(stalledErr).toBeInstanceOf(ZeroGMirrorError);
      expect((stalledErr as ZeroGMirrorError).technicalDetail).toMatch(
        /deadline reached for root=0x279a.*34\.169\.28\.106:5678\[1\/2\]=null/,
      );

      // Pure helpers: case-insensitive root match, pruned rejection, shard cover selection.
      expect(parseZeroGFileInfo(galileoFileInfo(GALILEO_ROOT, 1), GALILEO_ROOT.toUpperCase().replace('0X', '0x'))?.tx.seq).toBe(165117);
      expect(parseZeroGFileInfo({ ...galileoFileInfo(GALILEO_ROOT, 1), pruned: true }, GALILEO_ROOT)).toBeNull();
      expect(parseZeroGFileInfo(galileoFileInfo(SAMPLE_ROOT_HASH, 1), GALILEO_ROOT)).toBeNull();
      expect(parseZeroGFileInfo(null, GALILEO_ROOT)).toBeNull();
      expect(selectZeroGShardCover([TRUSTED[0]!, TRUSTED[2]!])?.map((n) => n.url)).toEqual([NODE_A, NODE_C]);
      expect(selectZeroGShardCover([TRUSTED[1]!, TRUSTED[2]!])).toBeNull();
    } finally {
      consoleLogSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  });

  it('fresh session: on-chain zgs_getFileInfo pre-check skips the duplicate Flow tx and the real SDK uploads segments only to healthy shard nodes', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 2 segments (256 KiB each) so both shards receive work.
      const payload = new Uint8Array(300_000);
      payload.set([0x52, 0x4c, 0x43, 0x31]);
      for (let i = 4; i < payload.length; i += 1) payload[i] = (i * 31) % 251;

      const cluster = makeGalileoCluster(payload.byteLength, {
        [NODE_A]: true,
        [NODE_B]: false,
        [NODE_C]: true,
      });

      // Fresh browser session: nothing in sessionStorage.
      const map = new Map<string, string>();
      const memStorage: Pick<Storage, 'getItem' | 'setItem'> = {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => {
          map.set(k, v);
        },
      };

      const json = (result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const rpcMethods: string[] = [];
      const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/file?root=')) {
          return new Response('Not Found', { status: 404 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: unknown[];
        };
        const method = body.method ?? '';
        rpcMethods.push(`${url} ${method}`);
        if (url === ZEROG_GALILEO_INDEXER_URL && method === 'indexer_getShardedNodes') {
          return json({ trusted: TRUSTED, discovered: null });
        }
        if (TRUSTED.some((n) => n.url === url)) {
          return json(await cluster.rpc(url, method, body.params ?? []));
        }
        if (method === 'eth_blockNumber') return json('0x45dd4cf');
        return json(null);
      }) as unknown as typeof fetch;

      let capturedUploadOpts: { skipTx?: boolean; finalityRequired?: boolean } | undefined;
      class GalileoSdkIndexer extends SdkIndexer {
        // Mirror the SDK's own 'min' pick on Galileo (A + lagging B) without real HTTP clients.
        override async selectNodes(): Promise<[SdkStorageNode[], Error | null]> {
          return [[cluster.node(NODE_A), cluster.node(NODE_B)] as unknown as SdkStorageNode[], null];
        }
        override async upload(...args: Parameters<SdkIndexer['upload']>) {
          capturedUploadOpts = args[3];
          return super.upload(...args);
        }
      }

      const walletSendSpy = vi.fn(async () => SAMPLE_ZEROG_TX_HASH);
      let wrappedProvider: Eip1193Provider | undefined;
      const stages: string[] = [];

      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        storage: memStorage,
        logEntryPollIntervalMs: 5,
        fetchFn,
        loadZeroGDeps: async () => ({
          Blob: SdkBlob as unknown as ZeroGSdkDeps['Blob'],
          Indexer: GalileoSdkIndexer as unknown as ZeroGSdkDeps['Indexer'],
          StorageNode: function FakeStorageNode(url: string) {
            return cluster.node(url);
          } as unknown as NonNullable<ZeroGSdkDeps['StorageNode']>,
          BrowserProvider: class MockBrowserProvider {
            constructor(provider: unknown) {
              wrappedProvider = provider as Eip1193Provider;
            }
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      const result = await adapter.uploadEncryptedRelic(payload, {
        signer: {
          account: KEEPER_ADDR,
          provider: {
            async request(args) {
              if (args.method === 'eth_chainId') return '0x40da';
              if (args.method === 'eth_sendTransaction') return walletSendSpy();
              return null;
            },
          },
        },
        onProgress: (stage) => stages.push(stage),
      });

      // Real SDK merkle root of the payload, resolved without a new Flow payment.
      expect(result.uri).toMatch(/^0g:\/\/0x[0-9a-f]{64}$/);
      expect(result.txHash).toBeUndefined();
      expect(capturedUploadOpts).toMatchObject({ skipTx: true, finalityRequired: false });
      expect(stages).toContain('resuming-0g');

      // No duplicate payment: no wallet send, no balance pre-flight, duplicate sends blocked.
      expect(walletSendSpy).not.toHaveBeenCalled();
      expect(rpcMethods.some((m) => m.endsWith('eth_getBalance'))).toBe(false);
      await expect(
        wrappedProvider?.request({ method: 'eth_sendTransaction', params: [{ from: KEEPER_ADDR }] }),
      ).rejects.toBeInstanceOf(ZeroGDuplicateTxBlockedError);
      expect(walletSendSpy).not.toHaveBeenCalled();

      // On-chain pre-check probed every trusted node with zgs_getFileInfo(root, true).
      for (const { url } of TRUSTED) {
        expect(rpcMethods).toContain(`${url} zgs_getFileInfo`);
      }

      // Segments go to the healthy shard cover (A: seg 0, C: seg 1) under the existing txSeq,
      // never to the lagging NODE_B that the SDK originally pinned.
      expect(cluster.uploads).toEqual(
        expect.arrayContaining([
          { url: NODE_A, txSeq: 165117, indexes: [0] },
          { url: NODE_C, txSeq: 165117, indexes: [1] },
        ]),
      );
      expect(cluster.uploads).toHaveLength(2);
      expect(cluster.node(NODE_B).uploadSegmentsByTxSeq).not.toHaveBeenCalled();
    } finally {
      consoleLogSpy.mockRestore();
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('588,607-byte non-power-of-2 archive (2,300 chunks): computes exact Flow Submission dataMerkleRoot and valid storage-node segment proofs even when browser SDK Blob is corrupted', async () => {
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // 1. Exact live Galileo Flow tx 0x1c39afbd... merkleNodes digest proof:
      const liveN0 = '0x1f04e11e90a56510dea62ca025bcaf2bde80d3f2d9e70f9168ce5db593949973';
      const liveN1 = '0xa08ae2ceffa3e16baaa8a97b4665450db2043c1996f10116dc3f0074b45c419b';
      const expectedGalileoRoot =
        '0x279aaaf2ce02b10cbe585f6a07ceb4ed1a3e63ae50ddae2bd38ef774b73afa8b';
      const corruptedVitePrebundleRoot =
        '0xcb842a81fb60d02de3a0421135775614559913d85d34fd22d67ccda9842c3c6f';

      expect(ethersKeccak256(ethersConcat([liveN0, liveN1]))).toBe(expectedGalileoRoot);
      expect(
        computeZeroGSubmissionRoot([
          { root: liveN0, height: 11 },
          { root: liveN1, height: 8 },
        ]),
      ).toBe(expectedGalileoRoot);

      // 2. Build a synthetic 588,607-byte RLC1 archive (2,300 chunks = 2,048 + 252, non-power-of-2,
      //    flow-padded to 2,304 = 2,048 + 256 chunks across 3 segments).
      const payload = new Uint8Array(588_607);
      payload.set([0x52, 0x4c, 0x43, 0x31]);
      for (let i = 4; i < payload.byteLength; i += 1) {
        payload[i] = (i * 17 + 3) & 0xff;
      }

      const verifiedBlob = new VerifiedZeroGBlob(payload);
      expect(verifiedBlob.size()).toBe(588_607);
      expect(verifiedBlob.numChunks()).toBe(2_300);
      expect(computeZeroGPaddedChunks(2_300)).toEqual([2_304, 4_096]);
      expect(verifiedBlob.numSegments()).toBe(3);
      expect(verifiedBlob.numSegmentsPadded()).toBe(3);

      const [verifiedTree, treeErr] = await verifiedBlob.merkleTree();
      expect(treeErr).toBeNull();
      const [verifiedSub, subErr] = await verifiedBlob.createSubmission('0x', KEEPER_ADDR);
      expect(subErr).toBeNull();
      expect(verifiedSub?.data.nodes.map((n) => n.height)).toEqual([11, 8]);

      const subN0 = verifiedSub!.data.nodes[0]!.root;
      const subN1 = verifiedSub!.data.nodes[1]!.root;
      const expectedOnChainRoot = ethersKeccak256(ethersConcat([subN0, subN1]));
      expect(verifiedTree!.rootHash()).toBe(expectedOnChainRoot);
      expect(computeZeroGSubmissionRoot(verifiedSub!.data.nodes)).toBe(expectedOnChainRoot);

      // Cross-check against uncorrupted Node ESM SdkBlob (`lib.esm`): bit-for-bit identical.
      const nodeSdkBlob = new SdkBlob(new File([toArrayBuffer(payload)], 'monument.relic.enc'));
      const [nodeSdkTree] = await nodeSdkBlob.merkleTree();
      expect(verifiedTree!.rootHash()).toBe(nodeSdkTree!.rootHash());

      // 3. Simulate the corrupted `.vite/deps/@0gfoundation_0g-storage-ts-sdk_browser.js` Blob
      //    whose broken `js-sha3` (`s[3] <= 1`) returned `0xcb842a81...`, and verify
      //    `ZeroGStorageAdapter` upgrades it to `VerifiedZeroGBlob` everywhere (pre-check,
      //    findAlreadySyncedMirror, sessionStorage, waitForLogEntry, segment proofs, and URI).
      class CorruptedBrowserSdkBlob extends SdkBlob {
        override async merkleTree() {
          return [
            {
              rootHash: () => corruptedVitePrebundleRoot,
              proofAt: () => ({ lemma: [corruptedVitePrebundleRoot], path: [] }),
            } as never,
            null,
          ] as Awaited<ReturnType<SdkBlob['merkleTree']>>;
        }
      }

      const uploadedSegments: Array<{
        url: string;
        txSeq: number;
        seg: {
          root: string;
          data: string;
          index: number;
          proof: { lemma: string[]; path: boolean[] };
          fileSize: number;
        };
      }> = [];
      const probedRoots: string[] = [];

      const makeNode = (url: string, shardId: number): FakeNode => ({
        url,
        getFileInfo: vi.fn(async (root: string) => {
          probedRoots.push(root);
          return root.toLowerCase() === expectedOnChainRoot.toLowerCase()
            ? galileoFileInfo(expectedOnChainRoot, payload.byteLength, 165120)
            : null;
        }),
        getFileInfoByTxSeq: vi.fn(async (seq: number) =>
          galileoFileInfo(expectedOnChainRoot, payload.byteLength, seq),
        ),
        getStatus: vi.fn(async () => ({
          connectedPeers: 2,
          logSyncHeight: LAGGING_HEIGHT,
          nextTxSeq: 165121,
          networkIdentity: { chainId: 16602, flowAddress: FLOW_ADDRESS },
        })),
        getShardConfig: vi.fn(async () => ({ shardId, numShard: 2 })),
        uploadSegmentsByTxSeq: vi.fn(async (segs: Array<unknown>, txSeq: number) => {
          for (const seg of segs as Array<(typeof uploadedSegments)[number]['seg']>) {
            uploadedSegments.push({ url, txSeq, seg });
          }
          return 0;
        }),
      });

      const node0 = makeNode(NODE_A, 0);
      const node1 = makeNode(NODE_C, 1);
      const twoNodeTrusted = [
        { url: NODE_A, config: { shardId: 0, numShard: 2 } },
        { url: NODE_C, config: { shardId: 1, numShard: 2 } },
      ];

      class RealUploadIndexer extends SdkIndexer {
        override async selectNodes(): Promise<[SdkStorageNode[], Error | null]> {
          return [[node0, node1] as unknown as SdkStorageNode[], null];
        }
      }

      const json = (result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/file?root=')) {
          probedRoots.push(decodeURIComponent(url.split('?root=')[1] ?? ''));
          return new Response('Not Found', { status: 404 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          method?: string;
          params?: unknown[];
        };
        if (url === ZEROG_GALILEO_INDEXER_URL && body.method === 'indexer_getShardedNodes') {
          return json({ trusted: twoNodeTrusted, discovered: null });
        }
        if ((url === NODE_A || url === NODE_C) && body.method === 'zgs_getFileInfo') {
          const queriedRoot = String(body.params?.[0] ?? '');
          probedRoots.push(queriedRoot);
          return json(
            queriedRoot.toLowerCase() === expectedOnChainRoot.toLowerCase()
              ? galileoFileInfo(expectedOnChainRoot, payload.byteLength, 165120)
              : null,
          );
        }
        if (body.method === 'eth_blockNumber') return json('0x45dd4cf');
        return json(null);
      }) as unknown as typeof fetch;

      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        logEntryPollIntervalMs: 5,
        fetchFn,
        loadZeroGDeps: async () => ({
          Blob: CorruptedBrowserSdkBlob as unknown as ZeroGSdkDeps['Blob'],
          Indexer: RealUploadIndexer as unknown as ZeroGSdkDeps['Indexer'],
          StorageNode: function FakeStorageNode(url: string) {
            return url === NODE_A ? node0 : node1;
          } as unknown as NonNullable<ZeroGSdkDeps['StorageNode']>,
          BrowserProvider: class MockBrowserProvider {
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      expect(await adapter.findAlreadySyncedMirror(payload)).toBeNull();
      const uploaded = await adapter.uploadEncryptedRelic(payload, {
        signer: makeMockSigner('0x40da'),
      });

      expect(uploaded.rootHash).toBe(expectedOnChainRoot);
      expect(uploaded.uri).toBe(`0g://${expectedOnChainRoot}`);
      expect(probedRoots.length).toBeGreaterThan(0);
      expect(new Set(probedRoots)).toEqual(new Set([expectedOnChainRoot]));
      expect(probedRoots).not.toContain(corruptedVitePrebundleRoot);

      // 4. Verify all 3 uploaded segments (0, 1, 2) using the exact `0g-storage-node` Rust
      //    `SegmentWithProof::validate_proof` rules against `expectedOnChainRoot`:
      expect(uploadedSegments.map((u) => u.seg.index).sort()).toEqual([0, 1, 2]);
      const [paddedChunks] = computeZeroGPaddedChunks(2_300);
      for (const { txSeq, seg } of uploadedSegments) {
        expect(txSeq).toBe(165120);
        expect(seg.root).toBe(expectedOnChainRoot);
        expect(seg.fileSize).toBe(588_607);

        const rawSegBytes = decodeBase64(seg.data);
        const expectedRawLen =
          seg.index < 2 ? ZEROG_SEGMENT_SIZE : (2_300 - 2_048) * ZEROG_CHUNK_SIZE; // 64,512 bytes
        expect(rawSegBytes.byteLength).toBe(expectedRawLen);

        // Flow rear-padding on the last segment adds (2304 - 2300) = 4 EMPTY_CHUNK_HASH leaves.
        const expectedFlowChunks =
          seg.index < 2 ? 1_024 : paddedChunks - seg.index * 1_024; // 256 chunks
        const extendEmptyChunks = expectedFlowChunks - rawSegBytes.byteLength / ZEROG_CHUNK_SIZE;
        expect(extendEmptyChunks).toBe(seg.index === 2 ? 4 : 0);

        // Recompute segment root strictly with `ethers.keccak256` + `ZEROG_EMPTY_CHUNK_HASH`:
        const chunkHashes: string[] = [];
        for (let off = 0; off < rawSegBytes.byteLength; off += ZEROG_CHUNK_SIZE) {
          chunkHashes.push(ethersKeccak256(rawSegBytes.subarray(off, off + ZEROG_CHUNK_SIZE)));
        }
        for (let e = 0; e < extendEmptyChunks; e += 1) {
          chunkHashes.push(ZEROG_EMPTY_CHUNK_HASH);
        }
        let level = chunkHashes;
        while (level.length > 1) {
          const next: string[] = [];
          for (let i = 0; i < level.length; i += 2) {
            if (i === level.length - 1) {
              next.push(level[i]!);
            } else {
              next.push(ethersKeccak256(ethersConcat([level[i]!, level[i + 1]!])));
            }
          }
          level = next;
        }
        const rustNodeSegRoot = level[0]!;

        const proofValidator = new VerifiedZeroGMerkleProof(seg.proof.lemma, seg.proof.path);
        expect(proofValidator.validateHash(expectedOnChainRoot, rustNodeSegRoot, seg.index, 3)).toBeNull();
      }
    } finally {
      consoleLogSpy.mockRestore();
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('cuts off stalled pre-check nodes at 8s with AbortController, preserves a fresh uploadTimeoutMs budget, and blocks background eth_sendTransaction after timeout', async () => {
    expect(DEFAULT_ZEROG_PRECHECK_TIMEOUT_MS).toBe(8_000);

    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // (1) Stalled pre-check node is aborted at 8,000 ms via AbortController and does NOT
      //     consume any of `indexer.upload`'s fresh 60,000 ms timeout budget.
      vi.useFakeTimers();
      try {
        const payload = makeRlc1Bytes(0x91);
        let stalledNodeSignal: AbortSignal | undefined;
        let uploadStartedAtMs = 0;

        const json = (result: unknown) =>
          new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });

        const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/file?root=')) {
            return new Response('Not Found', { status: 404 });
          }
          const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
          if (url === ZEROG_GALILEO_INDEXER_URL && body.method === 'indexer_getShardedNodes') {
            return json({ trusted: TRUSTED, discovered: null });
          }
          if (url === NODE_B) {
            // Stalled storage node: hangs forever unless aborted via AbortController.
            stalledNodeSignal = init?.signal ?? undefined;
            return new Promise<Response>(() => {});
          }
          if (url === NODE_A || url === NODE_C) {
            return json(galileoFileInfo(SAMPLE_ROOT_HASH, payload.byteLength, 165120));
          }
          if (body.method === 'eth_blockNumber') return json('0x45dd4cf');
          return json(null);
        }) as unknown as typeof fetch;

        const budgetAdapter = new ZeroGStorageAdapter({
          zeroGMode: 'galileo',
          precheckTimeoutMs: 8_000,
          uploadTimeoutMs: 60_000,
          fetchFn,
          loadZeroGDeps: async () => ({
            Blob: class MockBlob {
              async merkleTree() {
                return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                  { rootHash(): string | null },
                  Error | null,
                ];
              }
            },
            Indexer: class SlowButWithinFreshBudgetIndexer {
              async upload() {
                uploadStartedAtMs = Date.now();
                // Takes 55s — succeeds ONLY if `6. indexer.upload` got its own fresh 60s budget
                // (would time out at 52s if the 8s stalled pre-check had been subtracted!).
                await new Promise<void>((resolve) => setTimeout(resolve, 55_000));
                return [
                  { txHash: '', rootHash: SAMPLE_ROOT_HASH, txSeq: 165120 },
                  null,
                ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
              }
            },
            BrowserProvider: class MockBrowserProvider {
              async getSigner(addr?: string) {
                return { address: addr };
              }
            },
          }),
        });

        const startMs = Date.now();
        const uploadPromise = budgetAdapter.uploadEncryptedRelic(payload, {
          signer: makeMockSigner('0x40da'),
        });

        // Advance 8,000 ms: the stalled pre-check node is cut off and aborted!
        await vi.advanceTimersByTimeAsync(8_000);
        expect(stalledNodeSignal).toBeDefined();
        expect(stalledNodeSignal?.aborted).toBe(true);
        expect(uploadStartedAtMs - startMs).toBe(8_000);

        // Advance 55,000 ms (total 63,000 ms > 60,000 ms!): upload still succeeds because
        // `6. indexer.upload` received a fresh 60,000 ms budget after pre-checks completed.
        await vi.advanceTimersByTimeAsync(55_000);
        const res = await uploadPromise;
        expect(res).toEqual({
          uri: `0g://${SAMPLE_ROOT_HASH}`,
          rootHash: SAMPLE_ROOT_HASH,
        });
      } finally {
        vi.useRealTimers();
      }

      // (2) When `6. indexer.upload` times out (or is aborted), orphaned background promises
      //     stop polling `waitForLogEntry` immediately and can NEVER call `eth_sendTransaction`.
      const walletSendSpy = vi.fn(async () => SAMPLE_ZEROG_TX_HASH);
      let leakedScopedProvider: Eip1193Provider | undefined;
      let backgroundSendErr: unknown;
      let backgroundWaitErr: unknown;
      let releaseOrphanedSdkStep: (() => void) | undefined;

      const leakTestAdapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        precheckTimeoutMs: 20,
        uploadTimeoutMs: 35,
        logEntryPollIntervalMs: 5_000,
        fetchFn: vi.fn(async (input) => {
          if (String(input).includes('/file?root=')) {
            return new Response('Not Found', { status: 404 });
          }
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
        loadZeroGDeps: async () => ({
          Blob: class MockBlob {
            async merkleTree() {
              return [{ rootHash: () => SAMPLE_ROOT_HASH }, null] as [
                { rootHash(): string | null },
                Error | null,
              ];
            }
          },
          Indexer: class OrphanedBackgroundIndexer {
            newUploaderFromIndexerNodes = async () => {
              const fakeUploader: ZeroGSdkUploaderLike = {
                nodes: [{ url: NODE_A }],
                async waitForLogEntry() {
                  return null;
                },
              };
              return [fakeUploader, null] as [ZeroGSdkUploaderLike | null, Error | null];
            };

            async upload() {
              const [uploader] = await this.newUploaderFromIndexerNodes();
              // Start an in-flight hardened `waitForLogEntry` that would otherwise sleep 5s:
              const waitPromise = uploader!
                .waitForLogEntry(SAMPLE_ROOT_HASH, false, 0, false)
                .catch((e: unknown) => {
                  backgroundWaitErr = e;
                });

              // Simulate an orphaned SDK task waking up AFTER timeout + chain switch back to Base:
              await new Promise<void>((resolve) => {
                releaseOrphanedSdkStep = resolve;
              });
              await waitPromise;
              try {
                await leakedScopedProvider?.request({
                  method: 'eth_sendTransaction',
                  params: [{ from: KEEPER_ADDR, to: FLOW_ADDRESS, value: '0x1' }],
                });
              } catch (err) {
                backgroundSendErr = err;
              }
              return [
                { txHash: SAMPLE_ZEROG_TX_HASH, rootHash: SAMPLE_ROOT_HASH, txSeq: 1 },
                null,
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class CapturingBrowserProvider {
            constructor(provider: unknown) {
              leakedScopedProvider = provider as Eip1193Provider;
            }
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      const timeoutErr = await leakTestAdapter
        .uploadEncryptedRelic(makeRlc1Bytes(0x92), {
          signer: {
            account: KEEPER_ADDR,
            provider: {
              async request(args) {
                if (args.method === 'eth_chainId') return '0x40da';
                if (args.method === 'eth_sendTransaction') return walletSendSpy();
                return null;
              },
            },
          },
        })
        .catch((e: unknown) => e);

      expect(timeoutErr).toBeInstanceOf(ZeroGMirrorError);
      expect((timeoutErr as ZeroGMirrorError).technicalDetail).toContain('6. indexer.upload');

      // Now let the orphaned background `Indexer.upload` resume after Privy switched back to Base:
      releaseOrphanedSdkStep?.();
      await new Promise<void>((resolve) => setTimeout(resolve, 15));

      expect(backgroundWaitErr).toBeInstanceOf(ZeroGUploadCancelledError);
      expect(backgroundSendErr).toBeInstanceOf(ZeroGUploadCancelledError);
      expect(walletSendSpy).not.toHaveBeenCalled();
    } finally {
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('VerifiedZeroGBlob.createSubmission matches Node SDK MemData byte-for-byte across all archive sizes (including Archive #001 = 684,531 B)', async () => {
    // Sizes cover < 256 B, sub-segment multi-node splits, exact 256 KB, 256 KB + 1,
    // 588,607 B, Archive #001 (684,531 B -> [2048, 512, 256]), and multi-MB archives.
    const sizes = [
      1,
      17,
      255,
      256,
      513,
      1024,
      50 * 1024,
      120 * 1024,
      180 * 1024,
      256 * 1024,
      256 * 1024 + 1,
      588_607,
      684_531,
      700 * 1024,
      1_258_291,
      1_400_000,
      2_726_298,
    ];

    const makeSyntheticBytes = (len: number): Uint8Array => {
      const out = new Uint8Array(len);
      if (len >= 4) {
        out[0] = 0x52;
        out[1] = 0x4c;
        out[2] = 0x43;
        out[3] = 0x31;
      }
      let state = (len * 2654435761) >>> 0;
      for (let i = Math.min(4, len); i < len; i += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        out[i] = (state >>> 24) & 0xff;
      }
      return out;
    };

    for (const byteLength of sizes) {
      const payload = makeSyntheticBytes(byteLength);
      const verifiedBlob = new VerifiedZeroGBlob(payload);
      const refMemData = new SdkMemData(payload);

      const [tree, treeErr] = await verifiedBlob.merkleTree();
      expect(treeErr, `treeErr for size=${byteLength}`).toBeNull();
      expect(tree, `tree for size=${byteLength}`).not.toBeNull();

      const [submission, subErr] = await verifiedBlob.createSubmission('0x', KEEPER_ADDR);
      expect(subErr, `subErr for size=${byteLength}`).toBeNull();
      expect(submission, `submission for size=${byteLength}`).not.toBeNull();
      expect(verifiedBlob.lastCreateSubmissionError).toBeNull();

      const [refTree, refTreeErr] = await refMemData.merkleTree();
      expect(refTreeErr).toBeNull();
      const [refSubmission, refSubErr] = await refMemData.createSubmission('0x', KEEPER_ADDR);
      expect(refSubErr).toBeNull();

      const rootHash = tree!.rootHash()!;
      const refRootHash = refTree!.rootHash()!;
      expect(rootHash.toLowerCase(), `rootHash mismatch for size=${byteLength}`).toBe(
        refRootHash.toLowerCase(),
      );
      expect(
        computeZeroGSubmissionRoot(submission!.data.nodes).toLowerCase(),
        `submission root fold mismatch for size=${byteLength}`,
      ).toBe(rootHash.toLowerCase());

      expect(submission!.data.length).toBe(byteLength);
      expect(submission!.data.tags).toBe('0x');
      expect(submission!.submitter).toBe(KEEPER_ADDR);
      expect(
        submission!.data.nodes.map((n) => ({ height: n.height, root: n.root.toLowerCase() })),
        `submission nodes mismatch for size=${byteLength}`,
      ).toEqual(
        refSubmission!.data.nodes.map((n) => ({
          height: Number(n.height),
          root: String(n.root).toLowerCase(),
        })),
      );

      // Every segment proof must match the reference SDK proof and validate against the root.
      expect(tree!.leaves.length).toBe(refTree!.leaves.length);
      for (let segIdx = 0; segIdx < tree!.leaves.length; segIdx += 1) {
        const proof = tree!.proofAt(segIdx);
        const refProof = refTree!.proofAt(segIdx);
        expect(proof.path, `proof.path mismatch size=${byteLength} seg=${segIdx}`).toEqual(
          refProof.path,
        );
        expect(
          proof.lemma.map((h) => h.toLowerCase()),
          `proof.lemma mismatch size=${byteLength} seg=${segIdx}`,
        ).toEqual(refProof.lemma.map((h) => h.toLowerCase()));
        expect(
          proof.validateHash(rootHash, tree!.leaves[segIdx]!.hash, segIdx, tree!.leaves.length),
          `proof.validateHash failed size=${byteLength} seg=${segIdx}`,
        ).toBeNull();
      }
    }
  });

  it('preserves inner createSubmission failure reason in technicalDetail when SDK Uploader returns opaque Failed to create submission', async () => {
    const consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const payload = makeRlc1Bytes(0x77);
      const adapter = new ZeroGStorageAdapter({
        zeroGMode: 'galileo',
        precheckTimeoutMs: 50,
        uploadTimeoutMs: 5_000,
        fetchFn: vi.fn(async (input) => {
          if (String(input).includes('/file?root=')) {
            return new Response('Not Found', { status: 404 });
          }
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xde0b6b3a7640000' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
        loadZeroGDeps: async () => ({
          Blob: VerifiedZeroGBlob as unknown as ZeroGSdkDeps['Blob'],
          Indexer: class OpaqueSubmissionErrorIndexer {
            async upload(file: unknown) {
              // Force an inner createSubmission error on the VerifiedZeroGBlob instance, then
              // return the exact opaque Error('Failed to create submission') that SDK Uploader emits.
              const verified = file as unknown as VerifiedZeroGBlob;
              const origRead = verified.readFromFile.bind(verified);
              verified.readFromFile = async () => {
                throw new Error('simulated inner chunk read failure at offset 524288');
              };
              const [, innerErr] = await verified.createSubmission('0x', KEEPER_ADDR);
              verified.readFromFile = origRead;
              expect(innerErr).not.toBeNull();
              return [
                { txHash: '', rootHash: '', txSeq: 0 },
                new Error('Failed to create submission'),
              ] as [{ txHash: string; rootHash: string; txSeq: number }, Error | null];
            }
          },
          BrowserProvider: class MockBrowserProvider {
            async getSigner(addr?: string) {
              return { address: addr };
            }
          },
        }),
      });

      const caught = await adapter
        .uploadEncryptedRelic(payload, { signer: makeMockSigner('0x40da') })
        .catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(ZeroGMirrorError);
      expect((caught as ZeroGMirrorError).technicalDetail).toContain('Failed to create submission');
      expect((caught as ZeroGMirrorError).technicalDetail).toContain(
        'simulated inner chunk read failure at offset 524288',
      );
      expect(consoleErrorSpy).toHaveBeenCalled();
    } finally {
      consoleInfoSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
