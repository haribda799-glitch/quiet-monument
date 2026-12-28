import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  generateDek,
  sealRelic,
  unpackDraftArchive,
  type RelicManifestDraftInput,
} from '@quiet-monument/crypto-core';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ZEROG_MAINNET_INDEXER_URL,
  DEFAULT_ZEROG_TESTNET_INDEXER_URL,
  DecoderUserError,
  RecoveryController,
  formatRecoveryError,
  inspectLocationForRecovery,
  normalizeExpectedChecksum,
  resolveNetworkEndpoint,
  resolveNetworkEndpoints,
} from '../src/controller.js';

function makeBinaryFixture(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = (seed + i * 29) & 0xff;
  }
  return bytes;
}

function buildCyrillicFixture() {
  const portraitBytes = makeBinaryFixture(310, 0x17);
  const voiceBytes = makeBinaryFixture(210, 0x29);
  const photoBytes = makeBinaryFixture(420, 0x41);

  const manifest: RelicManifestDraftInput = {
    relic_meta: {
      edition: 7,
      created_at_iso: '2026-12-10T12:00:00.000Z',
      language: 'ru',
    },
    core: {
      full_name: 'Иван Петрович Соколов',
      birth_date_display: '14 мая 1938',
      death_date_display: '3 ноября 2019',
      note: 'Светлая память о тихом саде у реки.',
      portrait: {
        original_path: 'media/portrait.jpg',
        mime: 'image/jpeg',
      },
      voice: {
        original_path: 'media/voice.webm',
        duration_sec: 34,
        transcript: 'Помните старую яблоню и утренний свет.',
        mime: 'audio/webm',
      },
    },
    stories: [
      {
        id: 'chapter-1',
        period_display: '1962–1975',
        title: 'Весна на пристани',
        text: 'Каждый апрель мы выходили встречать первый пароход.',
      },
    ],
    photos: [
      {
        id: 'frame-1',
        date_display: 'Июль 1974',
        people: 'Иван Петрович и Мария Сергеевна',
        story: 'Летний полдень на даче.',
        original_path: 'media/photos/1974.png',
        mime: 'image/png',
      },
    ],
    links: [
      {
        id: 'ext-1',
        label: 'Семейный архив',
        url: 'https://archive.example.org/sokolov',
      },
    ],
    extensions_v2: {
      inner_circle: [],
      time_capsules: [],
    },
  };

  const media: Record<string, Uint8Array> = {
    'media/portrait.jpg': portraitBytes,
    'media/voice.webm': voiceBytes,
    'media/photos/1974.png': photoBytes,
  };

  return { manifest, media };
}

function createFakeUrlRegistry() {
  let counter = 0;
  const active = new Map<string, Blob>();
  const revoked: string[] = [];

  return {
    createObjectUrl: (blob: Blob): string => {
      counter += 1;
      const url = `blob:decoder-test/${counter}`;
      active.set(url, blob);
      return url;
    },
    revokeObjectUrl: (url: string): void => {
      active.delete(url);
      revoked.push(url);
    },
    active,
    revoked,
  };
}

describe('@quiet-monument/decoder', () => {
  it('unlocks a Cyrillic + media relic with and without expectedChecksum, exports lossless zip, and clears memory on lock', async () => {
    const { manifest, media } = buildCyrillicFixture();
    const sealed = await sealRelic({ manifest, media });

    const registry = createFakeUrlRegistry();
    const controller = new RecoveryController({
      createObjectUrl: registry.createObjectUrl,
      revokeObjectUrl: registry.revokeObjectUrl,
    });

    // 1. Unlock with 64-char hex checksum (without 0x prefix)
    const checksumNoPrefix = sealed.contentHash.slice(2);
    const sessionWithHash = await controller.unlockFromBytes({
      encryptedBytes: sealed.encrypted,
      dekBase58: sealed.dekBase58,
      expectedChecksum: checksumNoPrefix,
    });

    expect(sessionWithHash.manifest.core.full_name).toBe('Иван Петрович Соколов');
    expect(sessionWithHash.objectUrls.portraitUrl).toBe('blob:decoder-test/1');
    expect(sessionWithHash.objectUrls.voiceUrl).toBe('blob:decoder-test/2');
    expect(sessionWithHash.objectUrls.photoUrls['frame-1']).toBe('blob:decoder-test/3');
    expect(registry.active.size).toBe(3);

    // Export unencrypted .zip and verify byte-for-byte preservation
    const exported = await controller.exportUnencryptedZip();
    expect(exported.filename).toBe('quiet-monument-edition-007.zip');
    const unpackedExport = await unpackDraftArchive(exported.zipBytes);
    expect(unpackedExport.manifest).toEqual(sealed.manifest);
    expect(unpackedExport.media['media/portrait.jpg']).toEqual(media['media/portrait.jpg']);
    expect(unpackedExport.media['media/voice.webm']).toEqual(media['media/voice.webm']);
    expect(unpackedExport.media['media/photos/1974.png']).toEqual(media['media/photos/1974.png']);

    // Hold references to decrypted buffers before locking
    const unlockedPortraitRef = sessionWithHash.media['media/portrait.jpg']!;

    // 2. Unlock again without expectedChecksum (also verifies previous Blob URLs are revoked)
    const sessionNoHash = await controller.unlockFromBytes({
      encryptedBytes: sealed.encrypted,
      dekBase58: sealed.dekBase58,
    });
    expect(registry.revoked).toEqual([
      'blob:decoder-test/3',
      'blob:decoder-test/2',
      'blob:decoder-test/1',
    ]);
    // Previous session buffers were zero-filled on lock
    expect(unlockedPortraitRef.every((b) => b === 0)).toBe(true);
    expect(sessionNoHash.manifest.stories?.[0]?.title).toBe('Весна на пристани');

    // 3. Explicit Lock & Clear Memory
    controller.lockAndClearMemory();
    expect(controller.getSession()).toBeNull();
    expect(registry.active.size).toBe(0);
    await expect(controller.exportUnencryptedZip()).rejects.toBeInstanceOf(DecoderUserError);
  });

  it('resolves Arweave TX IDs, ar:// URIs, and HTTPS gateway URLs and recovers via fetch', async () => {
    const txId = 'abcDEF1234567890_xyz-ABC1234567890_xyz12345';
    expect(resolveNetworkEndpoint(txId)).toBe(`https://arweave.net/${txId}`);
    expect(resolveNetworkEndpoint(`ar://${txId}`)).toBe(`https://arweave.net/${txId}`);
    expect(resolveNetworkEndpoint('https://indexer.0g.example/files/relic.enc')).toBe(
      'https://indexer.0g.example/files/relic.enc',
    );

    expect(() => resolveNetworkEndpoint('http://insecure.example/relic.enc')).toThrow(
      DecoderUserError,
    );
    expect(() => resolveNetworkEndpoint('javascript:alert(1)')).toThrow(DecoderUserError);

    expect(normalizeExpectedChecksum(undefined)).toBeUndefined();
    expect(normalizeExpectedChecksum('  ')).toBeUndefined();
    expect(normalizeExpectedChecksum('A'.repeat(64))).toBe(`0x${'a'.repeat(64)}`);
    expect(() => normalizeExpectedChecksum('not-hex')).toThrow(DecoderUserError);

    const { manifest, media } = buildCyrillicFixture();
    const sealed = await sealRelic({ manifest, media });
    const fetchedUrls: string[] = [];

    const registry = createFakeUrlRegistry();
    const controller = new RecoveryController({
      createObjectUrl: registry.createObjectUrl,
      revokeObjectUrl: registry.revokeObjectUrl,
      fetchFn: async (input) => {
        fetchedUrls.push(String(input));
        const copy = new Uint8Array(sealed.encrypted.byteLength);
        copy.set(sealed.encrypted);
        return new Response(copy.buffer, { status: 200 });
      },
    });

    const session = await controller.unlockFromNetwork({
      source: txId,
      dekBase58: sealed.dekBase58,
      expectedChecksum: sealed.contentHash,
    });
    expect(fetchedUrls).toEqual([`https://arweave.net/${txId}`]);
    expect(session.manifest.core.full_name).toBe('Иван Петрович Соколов');
    controller.lockAndClearMemory();
  });

  it('resolves and decrypts 0g://0x... URIs via default indexer and customGatewayUrl while rejecting non-RLC1 bodies', async () => {
    const rootId = `0x${'ab'.repeat(32)}`;
    const zgUri = `0g://${rootId}`;

    expect(resolveNetworkEndpoints(zgUri)).toEqual([
      `${DEFAULT_ZEROG_TESTNET_INDEXER_URL}/file?root=${encodeURIComponent(rootId)}`,
      `${DEFAULT_ZEROG_MAINNET_INDEXER_URL}/file?root=${encodeURIComponent(rootId)}`,
    ]);
    expect(resolveNetworkEndpoint(zgUri, 'https://custom-0g.example.org/')).toBe(
      `https://custom-0g.example.org/file?root=${encodeURIComponent(rootId)}`,
    );
    expect(() => resolveNetworkEndpoint('0g://not-a-root')).toThrow(DecoderUserError);
    expect(() => resolveNetworkEndpoint(zgUri, 'http://insecure.example.org')).toThrow(
      DecoderUserError,
    );

    const { manifest, media } = buildCyrillicFixture();
    const sealed = await sealRelic({ manifest, media });
    const fetchedUrls: string[] = [];

    const registry = createFakeUrlRegistry();
    const controller = new RecoveryController({
      createObjectUrl: registry.createObjectUrl,
      revokeObjectUrl: registry.revokeObjectUrl,
      fetchFn: async (input) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url.startsWith(DEFAULT_ZEROG_TESTNET_INDEXER_URL)) {
          return new Response('<html>404 Not Found</html>', { status: 200 });
        }
        const copy = new Uint8Array(sealed.encrypted.byteLength);
        copy.set(sealed.encrypted);
        return new Response(copy.buffer, { status: 200 });
      },
    });

    const session = await controller.unlockFromNetwork({
      source: zgUri,
      dekBase58: sealed.dekBase58,
      expectedChecksum: sealed.contentHash,
    });
    expect(fetchedUrls).toEqual([
      `${DEFAULT_ZEROG_TESTNET_INDEXER_URL}/file?root=${encodeURIComponent(rootId)}`,
      `${DEFAULT_ZEROG_MAINNET_INDEXER_URL}/file?root=${encodeURIComponent(rootId)}`,
    ]);
    expect(session.manifest.core.full_name).toBe('Иван Петрович Соколов');
    controller.lockAndClearMemory();

    // Custom gateway returning HTML error rejects cleanly with ContainerFormatError
    const badGatewayController = new RecoveryController({
      createObjectUrl: registry.createObjectUrl,
      revokeObjectUrl: registry.revokeObjectUrl,
      fetchFn: async () => new Response('{"error":"not found"}', { status: 200 }),
    });
    await expect(
      badGatewayController.unlockFromNetwork({
        source: zgUri,
        dekBase58: sealed.dekBase58,
        customGatewayUrl: 'https://custom-0g.example.org',
      }),
    ).rejects.toBeInstanceOf(ContainerFormatError);
  });

  it('unlocks cleanly with a dot-and-newline formatted PDF key or a pasted Family Pass URL', async () => {
    const { manifest, media } = buildCyrillicFixture();
    const sealed = await sealRelic({ manifest, media });

    const groups: string[] = [];
    for (let i = 0; i < sealed.dekBase58.length; i += 4) {
      groups.push(sealed.dekBase58.slice(i, i + 4));
    }
    const splitAt = Math.min(7, Math.max(1, groups.length - 1));
    const pdfFormattedKey = `${groups.slice(0, splitAt).join(' . ')} .\n${groups.slice(splitAt).join(' . ')}`;

    const registry = createFakeUrlRegistry();
    const controller = new RecoveryController({
      createObjectUrl: registry.createObjectUrl,
      revokeObjectUrl: registry.revokeObjectUrl,
    });

    const sessionFromPdf = await controller.unlockFromBytes({
      encryptedBytes: sealed.encrypted,
      dekBase58: pdfFormattedKey,
      expectedChecksum: sealed.contentHash,
    });
    expect(sessionFromPdf.manifest.core.full_name).toBe('Иван Петрович Соколов');

    const sessionFromUrl = await controller.unlockFromBytes({
      encryptedBytes: sealed.encrypted,
      dekBase58: `  https://example.org/r/1#k=${sealed.dekBase58}  `,
    });
    expect(sessionFromUrl.manifest.core.full_name).toBe('Иван Петрович Соколов');

    controller.lockAndClearMemory();
  });

  it('reads DEK strictly from URL hash fragment (#k=...) and formats errors without crypto jargon', () => {
    const { base58 } = generateDek();

    const fromFragment = inspectLocationForRecovery({
      hash: `#k=${base58}`,
      search: '?src=ar://validTxId123456789012345678901234567890123',
    });
    expect(fromFragment.dekBase58).toBe(base58);
    expect(fromFragment.networkSource).toBe('ar://validTxId123456789012345678901234567890123');

    // Never accept DEK from ?k= query parameter
    const fromQueryOnly = inspectLocationForRecovery({
      hash: '',
      search: `?k=${base58}`,
    });
    expect(fromQueryOnly.dekBase58).toBeNull();

    const messages = [
      formatRecoveryError(new ContainerFormatError('bad header')),
      formatRecoveryError(new ContentHashMismatchError('mismatch')),
      formatRecoveryError(new DecryptionError('auth fail')),
    ];
    for (const msg of messages) {
      expect(msg.toLowerCase()).not.toMatch(/\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase)\b/);
    }
  });

  it('emits a single self-contained dist/decoder.html under 60 KB with zero external scripts or stylesheets', async () => {
    const testsDir = dirname(fileURLToPath(import.meta.url));
    const distDir = resolve(testsDir, '../dist');

    const distFiles = await readdir(distDir);
    expect(distFiles.sort()).toEqual(['decoder.html', 'index.html']);

    const decoderPath = resolve(distDir, 'decoder.html');
    const indexPath = resolve(distDir, 'index.html');
    const [decoderStats, decoderHtml, indexHtml] = await Promise.all([
      stat(decoderPath),
      readFile(decoderPath, 'utf8'),
      readFile(indexPath, 'utf8'),
    ]);

    expect(decoderHtml).toBe(indexHtml);
    expect(decoderStats.size).toBeGreaterThan(1024);
    expect(decoderStats.size).toBeLessThan(60 * 1024);

    // Must inline both CSS and JS and contain zero external asset tags
    expect(decoderHtml).toMatch(/<style\b[^>]*>/i);
    expect(decoderHtml).toContain('</style>');
    expect(decoderHtml).toContain('<script type="module"');
    expect(decoderHtml).not.toMatch(/<script[^>]+src=/i);
    expect(decoderHtml).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);
  });
});
