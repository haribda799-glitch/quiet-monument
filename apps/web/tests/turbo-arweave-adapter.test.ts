import { ContentHashMismatchError, sealRelic, toArrayBuffer } from '@quiet-monument/crypto-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS,
  DEFAULT_BASE_SEPOLIA_RPC_URL,
  DEFAULT_TURBO_TOKEN,
  TURBO_MAINNET_GATEWAY_URL,
  TURBO_MAINNET_PAYMENT_URL,
  TURBO_MAINNET_UPLOAD_URL,
  TURBO_SANDBOX_GATEWAY_URL,
  TURBO_SANDBOX_PAYMENT_URL,
  TURBO_SANDBOX_UPLOAD_URL,
  buildArweaveGatewayUrl,
  resolveNetworkConfig,
} from '../src/config/network.js';
import {
  RELIC_STATUS_ACTIVE,
  ZERO_ADDRESS,
  type KeeperSigner,
  type RelicRecord,
  type RelicRegistryAdapter,
} from '../src/services/chain.js';
import { createEmptyDraft, saveDraft, type KeeperDraft } from '../src/services/draftStore.js';
import { idbSet, resetSandboxMemoryStores } from '../src/services/idbStore.js';
import { resolveAndOpenRelicById, sealDraftToRegistry } from '../src/services/sealingService.js';
import type { ZeroGMirrorAdapter } from '../src/services/storage0g.js';
import {
  InsufficientStorageCreditsError,
  QUIET_MONUMENT_ANS104_TAGS,
  TurboArweaveStorageAdapter,
  createKeeperEthereumWalletAdapter,
  hasRlc1MagicHeader,
  type TurboSdkModuleLike,
} from '../src/services/storageArweave.js';

const KEEPER_ADDR = '0x12123406582b09f364BF7fDb6FF83839bb661c0B' as const;
const SAMPLE_TX_ID = 'abcDEF1234567890_-abcDEF1234567890_-abcDEF1';
const SAMPLE_TX_HASH = `0x${'c'.repeat(64)}` as const;

function makeMockSigner(): KeeperSigner {
  return {
    account: KEEPER_ADDR,
    provider: {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'personal_sign') {
          return `0x${'1'.repeat(130)}`;
        }
        if (method === 'eth_sendTransaction') {
          return SAMPLE_TX_HASH;
        }
        throw new Error(`Unexpected provider method: ${method}`);
      }),
    },
  };
}

async function buildSampleCyrillicDraft(): Promise<{
  draft: KeeperDraft;
  portraitBytes: Uint8Array;
}> {
  const portraitBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x10, 0x20, 0x30, 0x40]);
  const draft = await saveDraft({
    ...createEmptyDraft(),
    language: 'ru',
    fullName: 'Иван Петрович Соколов',
    birthDateDisplay: '14 мая 1941',
    deathDateDisplay: '3 ноября 2018',
    note: 'Хранил тишину и старые морские карты.',
    portrait: {
      filename: 'portrait.jpg',
      path: 'media/portrait.jpg',
      mime: 'image/jpeg',
      bytes: portraitBytes,
    },
  });
  return { draft, portraitBytes };
}

function makeRlc1Payload(extraByte = 0x01): Uint8Array {
  return new Uint8Array([0x52, 0x4c, 0x43, 0x31, 0x01, extraByte, 0x02, 0x03]);
}

function makeMockRegistry(): RelicRegistryAdapter {
  const store = new Map<number, RelicRecord>();
  let nextId = 1;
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
    async getRelic(relicId) {
      return store.get(relicId) ?? null;
    },
    async getRelics(ids) {
      return ids.map((id) => store.get(id) ?? null);
    },
    async getKeeperRelics() {
      return Array.from(store.keys()).sort((a, b) => a - b);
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
    async createRelic(params) {
      const relicId = nextId++;
      const now = Math.floor(Date.now() / 1000);
      const record: RelicRecord = {
        relicId,
        keeper: KEEPER_ADDR,
        coGuardian: params.coGuardian,
        primaryUri: params.primaryUri,
        mirrorUri: params.mirrorUri,
        contentHash: params.contentHash,
        edition: 1,
        status: RELIC_STATUS_ACTIVE,
        createdAt: now,
        updatedAt: now,
      };
      store.set(relicId, record);
      return { record, txHash: SAMPLE_TX_HASH };
    },
    async publishEdition(params) {
      const existing = store.get(params.relicId);
      if (existing === undefined) {
        throw new Error('Relic not found');
      }
      const updated: RelicRecord = {
        ...existing,
        primaryUri: params.newPrimaryUri,
        mirrorUri: params.newMirrorUri,
        contentHash: params.newContentHash,
        edition: existing.edition + 1,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      store.set(params.relicId, updated);
      return { record: updated, txHash: SAMPLE_TX_HASH };
    },
    async setMirrorUri(relicId, newMirrorUri) {
      const existing = store.get(relicId);
      if (existing === undefined) {
        throw new Error('Relic not found');
      }
      const updated: RelicRecord = {
        ...existing,
        mirrorUri: newMirrorUri,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      store.set(relicId, updated);
      return { record: updated, txHash: SAMPLE_TX_HASH };
    },
    async sealRelic(relicId) {
      const existing = store.get(relicId);
      if (existing === undefined) {
        throw new Error('Relic not found');
      }
      const updated: RelicRecord = {
        ...existing,
        status: 2,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      store.set(relicId, updated);
      return { record: updated, txHash: SAMPLE_TX_HASH };
    },
    async revokeRelic() {
      throw new Error('not implemented');
    },
    async setCoGuardian() {
      throw new Error('not implemented');
    },
    async renounceCoGuardian() {
      throw new Error('not implemented');
    },
    async offerKeepership() {
      throw new Error('not implemented');
    },
    async cancelKeepershipOffer() {
      throw new Error('not implemented');
    },
    async acceptKeepership() {
      throw new Error('not implemented');
    },
    async initiateInheritance() {
      throw new Error('not implemented');
    },
    async cancelInheritance() {
      throw new Error('not implemented');
    },
    async finalizeInheritance() {
      throw new Error('not implemented');
    },
  };
}

describe('Step 4C-3a Turbo Arweave adapter & decoupled 0G mirroring', () => {
  beforeEach(() => {
    resetSandboxMemoryStores();
  });

  it('resolves Arweave network config for sandbox, turbo-sandbox, and turbo-mainnet', () => {
    const testForcedSandbox = resolveNetworkConfig({
      MODE: 'test',
      VITE_ARWEAVE_MODE: 'turbo-mainnet',
      VITE_REGISTRY_MODE: 'base-sepolia',
      VITE_REGISTRY_ADDRESS: DEFAULT_BASE_SEPOLIA_REGISTRY_ADDRESS,
    });
    expect(testForcedSandbox.arweaveMode).toBe('sandbox');
    expect(testForcedSandbox.mode).toBe('sandbox');

    const unsetDefault = resolveNetworkConfig({
      MODE: 'production',
    });
    expect(unsetDefault.arweaveMode).toBe('sandbox');
    expect(unsetDefault.turboToken).toBe(DEFAULT_TURBO_TOKEN);

    const turboSandbox = resolveNetworkConfig({
      MODE: 'production',
      VITE_ARWEAVE_MODE: 'turbo-sandbox',
      VITE_TURBO_UPLOAD_URL: 'https://upload.services.ar-io.dev/',
    });
    expect(turboSandbox.arweaveMode).toBe('turbo-sandbox');
    expect(turboSandbox.turboUploadUrl).toBe(TURBO_SANDBOX_UPLOAD_URL);
    expect(turboSandbox.turboPaymentUrl).toBe(TURBO_SANDBOX_PAYMENT_URL);
    expect(turboSandbox.arweaveGatewayUrl).toBe(TURBO_SANDBOX_GATEWAY_URL);
    expect(turboSandbox.arweaveFallbackGateways).toEqual([TURBO_SANDBOX_GATEWAY_URL]);

    const turboMainnet = resolveNetworkConfig({
      MODE: 'production',
      VITE_ARWEAVE_MODE: 'turbo-mainnet',
    });
    expect(turboMainnet.arweaveMode).toBe('turbo-mainnet');
    expect(turboMainnet.turboUploadUrl).toBe(TURBO_MAINNET_UPLOAD_URL);
    expect(turboMainnet.turboPaymentUrl).toBe(TURBO_MAINNET_PAYMENT_URL);
    expect(turboMainnet.arweaveGatewayUrl).toBe(TURBO_MAINNET_GATEWAY_URL);
    expect(turboMainnet.arweaveFallbackGateways).toEqual([
      TURBO_MAINNET_GATEWAY_URL,
      TURBO_SANDBOX_GATEWAY_URL,
      'https://g8way.io',
    ]);

    expect(buildArweaveGatewayUrl(`ar://${SAMPLE_TX_ID}`, 'https://ar-io.dev/')).toBe(
      `https://ar-io.dev/${SAMPLE_TX_ID}`,
    );
    expect(buildArweaveGatewayUrl('ar://local-0123456789abcdef')).toBeNull();
  });

  it('fetches ar://<txId> via gateway, rejects non-RLC1 HTML pages, falls back across gateways, and preserves ar://local-* reads', async () => {
    const validBytes = makeRlc1Payload(0x7a);
    const fetchCalls: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.startsWith('https://arweave.net/')) {
        return new Response('<!DOCTYPE html><html><body>Pending</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response(toArrayBuffer(validBytes), { status: 200 });
    });

    const adapter = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-mainnet',
      fetchFn: mockFetch,
    });

    const fetched = await adapter.fetchEncryptedRelic(`ar://${SAMPLE_TX_ID}`);
    expect(hasRlc1MagicHeader(fetched)).toBe(true);
    expect(fetched).toEqual(validBytes);
    expect(fetchCalls).toEqual([
      `https://arweave.net/${SAMPLE_TX_ID}`,
      `https://ar-io.dev/${SAMPLE_TX_ID}`,
    ]);

    // When all gateways return HTML error pages, reject with clear non-RLC1 message
    const htmlOnlyAdapter = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      fetchFn: vi.fn(async () => new Response('<html>404 Not Found</html>', { status: 200 })),
    });
    await expect(htmlOnlyAdapter.fetchEncryptedRelic(`ar://${SAMPLE_TX_ID}`)).rejects.toThrow(
      /RLC1/i,
    );

    // Backwards compatibility for local sandbox pointers stored in IndexedDB
    const localUri = 'ar://local-0123456789abcdef';
    const localPayload = makeRlc1Payload(0x99);
    await idbSet('arweave_blobs', localUri, localPayload);
    const localResult = await htmlOnlyAdapter.fetchEncryptedRelic(localUri);
    expect(localResult).toEqual(localPayload);
  });

  it('wraps KeeperSigner via EIP-1193, passes zero-PII tags, tracks upload progress, and maps HTTP 402 cleanly', async () => {
    const signer = makeMockSigner();
    const walletAdapter = createKeeperEthereumWalletAdapter(signer);
    const ethSigner = walletAdapter.getSigner();

    const sig = await ethSigner.signMessage('hello');
    expect(sig.startsWith('0x')).toBe(true);
    const tx = await ethSigner.sendTransaction({
      to: '0x000000000000000000000000000000000000dEaD',
      value: 200_000_000_000_000n,
    });
    expect(tx.hash).toBe(SAMPLE_TX_HASH);

    const observedTags: Array<{ name: string; value: string }> = [];
    const progressValues: number[] = [];
    let authGatewayArg = '';
    const authenticatedSpy = vi.fn((config: { gatewayUrl: string }) => {
      authGatewayArg = config.gatewayUrl;
      return {
        async uploadFile(params: {
          dataItemOpts?: { tags?: Array<{ name: string; value: string }> };
          events?: {
            onUploadProgress?: (e: { processedBytes: number; totalBytes: number }) => void;
          };
        }) {
          observedTags.push(...(params.dataItemOpts?.tags ?? []));
          params.events?.onUploadProgress?.({ processedBytes: 50, totalBytes: 100 });
          params.events?.onUploadProgress?.({ processedBytes: 100, totalBytes: 100 });
          return {
            id: SAMPLE_TX_ID,
            owner: 'owner',
            winc: '0',
            dataCaches: [],
            fastFinalityIndexes: [],
            signature: 'sig',
            timestamp: Date.now(),
            version: '1.0.0',
          };
        },
        async topUpWithTokens() {
          return {
            id: SAMPLE_TX_HASH,
            quantity: '200000000000000',
            owner: KEEPER_ADDR,
            winc: '5000000',
            token: 'base-eth',
            status: 'pending' as const,
            target: KEEPER_ADDR,
          };
        },
      };
    });

    const mockSdk: TurboSdkModuleLike = {
      TurboFactory: {
        unauthenticated() {
          return {
            async getUploadCosts() {
              return [{ winc: '1000000', adjustments: [], fees: [] }];
            },
            async getBalance() {
              return {
                winc: '250000',
                controlledWinc: '250000',
                effectiveBalance: '250000',
                receivedApprovals: [],
                givenApprovals: [],
              };
            },
            async getFreeStatus() {
              return { bytesRemaining: 0 };
            },
            async getWincForToken() {
              return {
                winc: '5000000000000',
                fees: [],
                actualTokenAmount: '1000000000000000000',
                equivalentWincTokenAmount: '1000000000000000000',
              };
            },
          };
        },
        authenticated: authenticatedSpy,
      },
    };

    const adapter = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      baseRpcUrl: DEFAULT_BASE_SEPOLIA_RPC_URL,
      loadTurboSdk: async () => mockSdk,
    });

    const estimate = await adapter.estimateUploadRequirement(600_000, signer);
    expect(estimate.needsTopUp).toBe(true);
    expect(estimate.deficitWinc).toBe('750000');
    expect(estimate.estimatedEthWei).toBeDefined();
    expect(BigInt(estimate.estimatedEthWei!)).toBeGreaterThan(0n);

    const upload = await adapter.uploadEncryptedRelic(makeRlc1Payload(0x55), {
      signer,
      onProgress: (pct) => progressValues.push(pct),
    });
    expect(authGatewayArg).toBe(DEFAULT_BASE_SEPOLIA_RPC_URL);
    expect(upload.uri).toBe(`ar://${SAMPLE_TX_ID}`);
    expect(upload.gatewayUrl).toBe(`${TURBO_SANDBOX_GATEWAY_URL}/${SAMPLE_TX_ID}`);
    expect(observedTags).toEqual(QUIET_MONUMENT_ANS104_TAGS.map((t) => ({ ...t })));
    expect(progressValues).toEqual([50, 100, 100]);

    // HTTP 402 surfaces typed InsufficientStorageCreditsError
    const failingAdapter = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      loadTurboSdk: async () => ({
        TurboFactory: {
          unauthenticated: mockSdk.TurboFactory.unauthenticated,
          authenticated: () => ({
            async uploadFile() {
              const err = new Error('Request failed with status code 402');
              throw err;
            },
            async topUpWithTokens() {
              throw new Error('unused');
            },
          }),
        },
      }),
    });

    await expect(
      failingAdapter.uploadEncryptedRelic(makeRlc1Payload(0x11), { signer }),
    ).rejects.toBeInstanceOf(InsufficientStorageCreditsError);
  });

  it('seals in live Arweave mode with mirrorUri="" in a single transaction and never calls 0G', async () => {
    const { draft } = await buildSampleCyrillicDraft();
    const signer = makeMockSigner();
    const createRelicSpy = vi.fn();
    const mirrorSpy = vi.fn(async () => {
      throw new Error('0G outage — must never be called during live Arweave primary sealing');
    });

    const mockArweave: TurboArweaveStorageAdapter = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      loadTurboSdk: async () => ({
        TurboFactory: {
          unauthenticated() {
            throw new Error('unused');
          },
          authenticated() {
            return {
              async uploadFile(params) {
                params.events?.onUploadProgress?.({ processedBytes: 100, totalBytes: 100 });
                return {
                  id: SAMPLE_TX_ID,
                  owner: 'owner',
                  winc: '0',
                  dataCaches: [],
                  fastFinalityIndexes: [],
                  signature: 'sig',
                  timestamp: Date.now(),
                  version: '1.0.0',
                };
              },
              async topUpWithTokens() {
                throw new Error('unused');
              },
            };
          },
        },
      }),
    });

    const mockZeroG: ZeroGMirrorAdapter = {
      isSandbox: false,
      mirrorEncryptedRelic: mirrorSpy,
      async fetchEncryptedRelic() {
        throw new Error('unused');
      },
    };

    const baseChain = makeMockRegistry();
    const chain: RelicRegistryAdapter = {
      ...baseChain,
      async createRelic(params) {
        createRelicSpy(params);
        return baseChain.createRelic(params);
      },
    };

    const progressSteps: string[] = [];
    const uploadPcts: number[] = [];

    const sealed = await sealDraftToRegistry({
      draft,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
      signer,
      adapters: { arweave: mockArweave, zerog: mockZeroG, chain },
      onProgress: (step) => progressSteps.push(step),
      onUploadProgress: (pct) => uploadPcts.push(pct),
    });

    expect(sealed.primaryUri).toBe(`ar://${SAMPLE_TX_ID}`);
    expect(sealed.primaryGatewayUrl).toBe(`${TURBO_SANDBOX_GATEWAY_URL}/${SAMPLE_TX_ID}`);
    expect(sealed.mirrorUri).toBe('');
    expect(sealed.mirrorStatus).toBe('not-synced');
    expect(mirrorSpy).not.toHaveBeenCalled();
    expect(createRelicSpy).toHaveBeenCalledTimes(1);
    expect(createRelicSpy.mock.calls[0]?.[0]).toMatchObject({
      primaryUri: `ar://${SAMPLE_TX_ID}`,
      mirrorUri: '',
      coGuardian: ZERO_ADDRESS,
    });
    expect(progressSteps).toEqual(['encrypting', 'uploading', 'awaiting-signature']);
    expect(uploadPcts).toEqual([100, 100]);
  });

  it('falls back to 0G mirror on both Arweave 404 AND corrupted bytes failing contentHash', async () => {
    const { draft, portraitBytes } = await buildSampleCyrillicDraft();
    const sealed = await sealRelic({
      manifest: {
        relic_meta: {
          edition: 1,
          created_at_iso: new Date().toISOString(),
          language: draft.language,
        },
        core: {
          full_name: draft.fullName,
          birth_date_display: draft.birthDateDisplay,
          death_date_display: draft.deathDateDisplay,
          note: draft.note,
          portrait: {
            original_path: draft.portrait!.path,
            mime: draft.portrait!.mime,
            sha256: '',
          },
        },
        extensions_v2: {
          inner_circle: [],
          time_capsules: [],
        },
      },
      media: {
        [draft.portrait!.path]: portraitBytes,
      },
    });

    const chain = makeMockRegistry();
    const { record } = await chain.createRelic({
      primaryUri: `ar://${SAMPLE_TX_ID}`,
      mirrorUri: 'https://mirror.example.org/relic-1.enc',
      contentHash: sealed.contentHash,
      coGuardian: ZERO_ADDRESS,
    });

    const validZeroG: ZeroGMirrorAdapter = {
      isSandbox: false,
      async mirrorEncryptedRelic() {
        return { uri: record.mirrorUri, status: 'mirrored' };
      },
      async fetchEncryptedRelic() {
        return sealed.encrypted;
      },
    };

    // Case A: Arweave gateway returns HTTP 404
    const arweave404 = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      fetchFn: vi.fn(async () => new Response('Not Found', { status: 404 })),
    });

    const openedAfter404 = await resolveAndOpenRelicById({
      relicId: record.relicId,
      dekBase58: sealed.dekBase58,
      adapters: { arweave: arweave404, zerog: validZeroG, chain },
    });
    expect(openedAfter404.loadedFrom).toBe('mirror');
    expect(openedAfter404.sourceUsed).toBe('0g');
    expect(openedAfter404.deed.loadedFrom).toBe('mirror');
    expect(openedAfter404.manifest.core.full_name).toBe('Иван Петрович Соколов');
    expect(openedAfter404.media['media/portrait.jpg']).toEqual(portraitBytes);

    // Case B: Arweave gateway returns valid RLC1 header, but corrupted payload failing contentHash
    const corrupted = new Uint8Array(sealed.encrypted);
    corrupted[corrupted.byteLength - 1] = (corrupted[corrupted.byteLength - 1] ?? 0) ^ 0xff;
    const arweaveCorrupted = new TurboArweaveStorageAdapter({
      arweaveMode: 'turbo-sandbox',
      fetchFn: vi.fn(async () => new Response(toArrayBuffer(corrupted), { status: 200 })),
    });

    const openedAfterCorruption = await resolveAndOpenRelicById({
      relicId: record.relicId,
      dekBase58: sealed.dekBase58,
      adapters: { arweave: arweaveCorrupted, zerog: validZeroG, chain },
    });
    expect(openedAfterCorruption.loadedFrom).toBe('mirror');
    expect(openedAfterCorruption.sourceUsed).toBe('0g');
    expect(openedAfterCorruption.deed.loadedFrom).toBe('mirror');
    expect(openedAfterCorruption.manifest.core.full_name).toBe('Иван Петрович Соколов');

    // Case C: Corrupted primary with NO mirrorUri still fails loudly with ContentHashMismatchError
    const { record: noMirrorRecord } = await chain.createRelic({
      primaryUri: `ar://${SAMPLE_TX_ID}`,
      mirrorUri: '',
      contentHash: sealed.contentHash,
      coGuardian: ZERO_ADDRESS,
    });
    await expect(
      resolveAndOpenRelicById({
        relicId: noMirrorRecord.relicId,
        dekBase58: sealed.dekBase58,
        adapters: { arweave: arweaveCorrupted, zerog: validZeroG, chain },
      }),
    ).rejects.toBeInstanceOf(ContentHashMismatchError);
  });
});
