import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ArchiveError,
  Base58Error,
  CIPHER_SUITE_AES_256_GCM,
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  HEADER_LENGTH,
  InvalidUrlError,
  MAGIC_HEADER,
  ManifestValidationError,
  UnsafePathError,
  UnsupportedCipherSuiteError,
  buildFamilyPassUrl,
  decodeBase58,
  decodeDek,
  decryptContainer,
  encodeBase58,
  encryptContainer,
  generateDek,
  normalizeRecoveryKeyInput,
  openRelic,
  packDraftArchive,
  parseDekFromFragment,
  sealRelic,
  sha256Bytes32,
  sha256Hex,
  unpackDraftArchive,
  validateManifest,
  type RelicManifestDraftInput,
} from '../src/index.js';

function makeBinaryFixture(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = (seed + i * 31) & 0xff;
  }
  return bytes;
}

function indexOfSubarray(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.byteLength === 0) return 0;
  outer: for (let i = 0; i <= haystack.byteLength - needle.byteLength; i += 1) {
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
}

function buildCyrillicFixture() {
  const portraitBytes = makeBinaryFixture(256, 0x11);
  const portraitRestoredBytes = makeBinaryFixture(240, 0x22);
  const voiceBytes = makeBinaryFixture(192, 0x33);
  const voiceCleanedBytes = makeBinaryFixture(180, 0x44);
  const photo1Bytes = makeBinaryFixture(320, 0x55);

  const manifest: RelicManifestDraftInput = {
    relic_meta: {
      edition: 1,
      created_at_iso: '2026-12-10T11:00:00.000Z',
      language: 'ru',
    },
    core: {
      full_name: 'Иван Петрович Соколов',
      birth_date_display: '14 мая 1938',
      death_date_display: '3 ноября 2019',
      birth_mmdd: '05-14',
      death_mmdd: '11-03',
      note: 'Всегда любил утренний сад и тихий свет.',
      portrait: {
        original_path: 'media/portrait.jpg',
        restored_path: 'media/portrait_restored.jpg',
        mime: 'image/jpeg',
      },
      voice: {
        original_path: 'media/voice.webm',
        cleaned_path: 'media/voice_cleaned.webm',
        duration_sec: 34,
        transcript: 'Помните летний дом у реки и старую яблоню.',
        mime: 'audio/webm',
      },
    },
    stories: [
      {
        id: 'story-1',
        period_display: '1962–1975',
        title: 'Годы на маяке',
        text: 'Каждую весну мы встречали ледоход на пристани.',
      },
    ],
    photos: [
      {
        id: 'photo-1',
        date_display: 'Июль 1974',
        people: 'Иван Петрович и Мария Сергеевна',
        story: 'Семейный пикник в берёзовой роще.',
        original_path: 'media/photos/1974_birch_grove.png',
        mime: 'image/png',
      },
    ],
    links: [
      {
        id: 'link-1',
        label: 'Семейный фотоархив',
        url: 'https://archive.example.org/sokolov-family',
      },
    ],
    extensions_v2: {
      inner_circle: [],
      time_capsules: [],
    },
  };

  const media: Record<string, Uint8Array> = {
    'media/portrait.jpg': portraitBytes,
    'media/portrait_restored.jpg': portraitRestoredBytes,
    'media/voice.webm': voiceBytes,
    'media/voice_cleaned.webm': voiceCleanedBytes,
    'media/photos/1974_birch_grove.png': photo1Bytes,
  };

  return { manifest, media };
}

describe('@quiet-monument/crypto-core', () => {
  it('completes full sealRelic -> openRelic roundtrip with Cyrillic content and byte-for-byte media equality', async () => {
    const { manifest, media } = buildCyrillicFixture();

    const sealed = await sealRelic({ manifest, media });

    expect(sealed.manifest.schema_version).toBe('1.0');
    expect(sealed.manifest.core.full_name).toBe('Иван Петрович Соколов');
    expect(sealed.contentHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(decodeDek(sealed.dekBase58).byteLength).toBe(32);

    const opened = await openRelic(sealed.encrypted, sealed.dekBase58, sealed.contentHash);

    expect(opened.manifest).toEqual(sealed.manifest);
    expect(Object.keys(opened.media).sort()).toEqual(Object.keys(media).sort());

    for (const [path, originalBytes] of Object.entries(media)) {
      const unpackedBytes = opened.media[path];
      expect(unpackedBytes).toBeDefined();
      expect(unpackedBytes).toEqual(originalBytes);
    }
  });

  it('completes .relic-draft.zip pack -> unpack roundtrip without altering or compressing media bytes', async () => {
    const { manifest, media } = buildCyrillicFixture();

    const packed = await packDraftArchive({ manifest, media });
    expect(packed.manifest.schema_version).toBe('1.0');
    expect(packed.manifest.core.portrait.sha256).toBe(
      await sha256Hex(media['media/portrait.jpg']!),
    );

    // Law of Untouched Originals: raw media sequence appears verbatim inside STORE ZIP
    const portraitOffset = indexOfSubarray(packed.zipBytes, media['media/portrait.jpg']!);
    expect(portraitOffset).toBeGreaterThan(0);

    const unpacked = await unpackDraftArchive(packed.zipBytes);
    expect(unpacked.manifest).toEqual(packed.manifest);
    expect(unpacked.media['media/portrait.jpg']).toEqual(media['media/portrait.jpg']);
    expect(unpacked.media['media/voice.webm']).toEqual(media['media/voice.webm']);
    expect(unpacked.media['media/photos/1974_birch_grove.png']).toEqual(
      media['media/photos/1974_birch_grove.png'],
    );
  });

  it('produces valid RLC1 binary container headers, fresh IVs per encryption, and handles subarray offsets', async () => {
    const payload = makeBinaryFixture(128, 0x99);
    const { raw: dek } = generateDek();

    const first = await encryptContainer(payload, dek);
    const second = await encryptContainer(payload, dek);

    // Header layout: bytes 0..3 = "RLC1", byte 4 = 0x01, bytes 5..16 = 12-byte IV
    expect(new TextDecoder().decode(first.encrypted.subarray(0, 4))).toBe(MAGIC_HEADER);
    expect(first.encrypted[0]).toBe(0x52);
    expect(first.encrypted[1]).toBe(0x4c);
    expect(first.encrypted[2]).toBe(0x43);
    expect(first.encrypted[3]).toBe(0x31);
    expect(first.encrypted[4]).toBe(CIPHER_SUITE_AES_256_GCM);
    expect(first.encrypted.byteLength).toBe(HEADER_LENGTH + payload.byteLength + 16);

    // Fresh IV produces different ciphertext and contentHash
    const iv1 = first.encrypted.subarray(5, 17);
    const iv2 = second.encrypted.subarray(5, 17);
    expect(iv1).not.toEqual(iv2);
    expect(first.encrypted).not.toEqual(second.encrypted);
    expect(first.contentHash).not.toBe(second.contentHash);

    // Verify non-zero byteOffset views work identically across Web Crypto helpers
    const padded = new Uint8Array(first.encrypted.byteLength + 10);
    padded.fill(0xaa);
    padded.set(first.encrypted, 5);
    const view = padded.subarray(5, 5 + first.encrypted.byteLength);

    expect(await sha256Bytes32(view)).toBe(first.contentHash);
    const decrypted = await decryptContainer(view, dek, first.contentHash);
    expect(decrypted).toEqual(payload);
  });

  it('detects tampering via contentHash, AES-GCM auth tag, wrong DEK, invalid header, and unsupported cipher suite', async () => {
    const { manifest, media } = buildCyrillicFixture();
    const sealed = await sealRelic({ manifest, media });

    // Flip 1 bit in ciphertext
    const tampered = new Uint8Array(sealed.encrypted);
    const lastIdx = tampered.byteLength - 1;
    tampered[lastIdx] = (tampered[lastIdx] ?? 0) ^ 0x01;

    await expect(
      openRelic(tampered, sealed.dekBase58, sealed.contentHash),
    ).rejects.toBeInstanceOf(ContentHashMismatchError);

    await expect(openRelic(tampered, sealed.dekBase58)).rejects.toBeInstanceOf(DecryptionError);

    // Wrong DEK fails decryption
    const { base58: wrongDekBase58 } = generateDek();
    await expect(
      openRelic(sealed.encrypted, wrongDekBase58, sealed.contentHash),
    ).rejects.toBeInstanceOf(DecryptionError);

    // Invalid magic header
    const badMagic = new Uint8Array(sealed.encrypted);
    badMagic[0] = 0x58; // 'X'
    await expect(decryptContainer(badMagic, decodeDek(sealed.dekBase58))).rejects.toBeInstanceOf(
      ContainerFormatError,
    );

    // Unsupported cipher suite
    const badSuite = new Uint8Array(sealed.encrypted);
    badSuite[4] = 0x02;
    await expect(decryptContainer(badSuite, decodeDek(sealed.dekBase58))).rejects.toBeInstanceOf(
      UnsupportedCipherSuiteError,
    );

    // Truncated container
    const truncated = sealed.encrypted.subarray(0, 20);
    await expect(decryptContainer(truncated, decodeDek(sealed.dekBase58))).rejects.toBeInstanceOf(
      ContainerFormatError,
    );
  });

  it('rejects corrupted media checksum inside ZIP and path traversal ZIP entries', async () => {
    const { manifest, media } = buildCyrillicFixture();
    const packed = await packDraftArchive({ manifest, media });

    // Build a ZIP with a corrupted portrait byte while preserving old manifest sha256
    const corruptedPortrait = new Uint8Array(media['media/portrait.jpg']!);
    corruptedPortrait[0] = (corruptedPortrait[0] ?? 0) ^ 0xff;
    const corruptedZip = zipSync(
      {
        'manifest.json': [strToU8(JSON.stringify(packed.manifest)), { level: 0 }],
        'media/portrait.jpg': [corruptedPortrait, { level: 0 }],
        'media/portrait_restored.jpg': [media['media/portrait_restored.jpg']!, { level: 0 }],
        'media/voice.webm': [media['media/voice.webm']!, { level: 0 }],
        'media/voice_cleaned.webm': [media['media/voice_cleaned.webm']!, { level: 0 }],
        'media/photos/1974_birch_grove.png': [
          media['media/photos/1974_birch_grove.png']!,
          { level: 0 },
        ],
      },
      { level: 0 },
    );

    await expect(unpackDraftArchive(corruptedZip)).rejects.toMatchObject({
      name: 'ArchiveError',
      code: 'MEDIA_CHECKSUM_MISMATCH',
    });

    // Malicious ZIP entry with path traversal
    const evilZipTraversal = zipSync({
      'manifest.json': [strToU8(JSON.stringify(packed.manifest)), { level: 0 }],
      '../evil.txt': [strToU8('pwn'), { level: 0 }],
    });
    await expect(unpackDraftArchive(evilZipTraversal)).rejects.toBeInstanceOf(UnsafePathError);

    const evilZipBackslash = zipSync({
      'manifest.json': [strToU8(JSON.stringify(packed.manifest)), { level: 0 }],
      'media\\evil.txt': [strToU8('pwn'), { level: 0 }],
    });
    await expect(unpackDraftArchive(evilZipBackslash)).rejects.toBeInstanceOf(UnsafePathError);
  });

  it('validates manifest schema invariants: unsafe URLs, unsafe media paths, and MM-DD calendar boundaries', async () => {
    const { manifest, media } = buildCyrillicFixture();
    const packed = await packDraftArchive({ manifest, media });
    const baseManifest = packed.manifest;

    // Reject javascript: and data: URLs
    const jsLinkManifest = {
      ...baseManifest,
      links: [{ id: 'x', label: 'Bad', url: 'javascript:alert(1)' }],
    };
    expect(() => validateManifest(jsLinkManifest)).toThrow(ManifestValidationError);

    const dataLinkManifest = {
      ...baseManifest,
      links: [{ id: 'x', label: 'Bad', url: 'data:text/html,<h1>x</h1>' }],
    };
    expect(() => validateManifest(dataLinkManifest)).toThrow(ManifestValidationError);

    // Reject unsafe media path
    const badPathManifest = {
      ...baseManifest,
      core: {
        ...baseManifest.core,
        portrait: {
          ...baseManifest.core.portrait,
          original_path: 'media/../secret.jpg',
        },
      },
    };
    expect(() => validateManifest(badPathManifest)).toThrow(UnsafePathError);

    // Allow leap day 02-29, reject impossible dates like 02-30 or 13-01
    const leapManifest = {
      ...baseManifest,
      core: {
        ...baseManifest.core,
        birth_mmdd: '02-29',
      },
    };
    expect(validateManifest(leapManifest).core.birth_mmdd).toBe('02-29');

    const badDateManifest = {
      ...baseManifest,
      core: {
        ...baseManifest.core,
        birth_mmdd: '02-30',
      },
    };
    expect(() => validateManifest(badDateManifest)).toThrow(ManifestValidationError);

    // Reject invalid schema_version
    expect(() =>
      validateManifest({
        ...baseManifest,
        schema_version: '2.0',
      }),
    ).toThrow(ManifestValidationError);
  });

  it('handles Base58 leading 0x00 bytes, all-zero/all-0xff 32-byte keys, and rejects invalid Base58/lengths', () => {
    // Leading zeros + mixed bytes
    const leadingZeroKey = new Uint8Array(32);
    leadingZeroKey[0] = 0x00;
    leadingZeroKey[1] = 0x00;
    leadingZeroKey[2] = 0x00;
    leadingZeroKey[3] = 0x42;
    leadingZeroKey[31] = 0xfe;

    const leadingZeroEncoded = encodeBase58(leadingZeroKey);
    expect(leadingZeroEncoded.startsWith('111')).toBe(true);
    expect(decodeDek(leadingZeroEncoded)).toEqual(leadingZeroKey);

    // All-zero 32-byte key
    const allZeroKey = new Uint8Array(32);
    const allZeroEncoded = encodeBase58(allZeroKey);
    expect(allZeroEncoded).toBe('1'.repeat(32));
    expect(decodeDek(allZeroEncoded)).toEqual(allZeroKey);

    // All-0xff 32-byte key
    const allMaxKey = new Uint8Array(32).fill(0xff);
    const allMaxEncoded = encodeBase58(allMaxKey);
    expect(decodeDek(allMaxEncoded)).toEqual(allMaxKey);

    // Invalid Base58 characters ('0', 'O', 'I', 'l', whitespace)
    expect(() => decodeBase58('0OIl')).toThrow(Base58Error);
    expect(() => decodeBase58('abc def')).toThrow(Base58Error);

    // Wrong byte lengths (31 or 33 bytes) rejected by decodeDek
    const short31 = encodeBase58(new Uint8Array(31).fill(0xab));
    const long33 = encodeBase58(new Uint8Array(33).fill(0xab));
    expect(() => decodeDek(short31)).toThrow(Base58Error);
    expect(() => decodeDek(long33)).toThrow(Base58Error);
  });

  it('enforces Key-in-Fragment security in buildFamilyPassUrl and parseDekFromFragment', () => {
    const { base58 } = generateDek();

    const shareUrl = buildFamilyPassUrl('https://quietmonument.app/vault/?leaked=1#old', 42, base58);
    expect(shareUrl).toBe(`https://quietmonument.app/vault/r/42#k=${base58}`);

    const parsed = new URL(shareUrl);
    expect(parsed.search).toBe('');
    expect(parsed.pathname).toBe('/vault/r/42');
    expect(parsed.hash).toBe(`#k=${base58}`);

    // Valid hash fragment forms
    expect(parseDekFromFragment(`#k=${base58}`)).toBe(base58);
    expect(parseDekFromFragment(`#view=cover&k=${base58}&lang=en`)).toBe(base58);
    expect(parseDekFromFragment(shareUrl)).toBe(base58);

    // Query parameter ?k= MUST be rejected
    expect(parseDekFromFragment(`?k=${base58}`)).toBeNull();
    expect(parseDekFromFragment(`https://quietmonument.app/r/42?k=${base58}`)).toBeNull();
    expect(parseDekFromFragment(`https://quietmonument.app/r/42?k=${base58}#view=cover`)).toBeNull();
    expect(parseDekFromFragment(`k=${base58}`)).toBeNull();
    expect(parseDekFromFragment('#k=invalid0OIl')).toBeNull();

    // Non-http(s) baseUrl rejected
    expect(() => buildFamilyPassUrl('javascript:alert(1)', 1, base58)).toThrow(InvalidUrlError);
  });

  it('normalizes printed/PDF Recovery Keys and #k= URLs without weakening decodeDek', () => {
    // 1. Multi-line dot-separated PDF passport copy
    const pdfCopy = 'AevS . gEad . jHat . Rbzc . T4EJ . KqCg . jLJK .\nPL18 . GecB . i1Vf . c1uE';
    const normalizedPdfCopy = normalizeRecoveryKeyInput(pdfCopy);
    expect(normalizedPdfCopy).toBe('AevSgEadjHatRbzcT4EJKqCgjLJKPL18GecBi1Vfc1uE');
    expect(decodeDek(normalizedPdfCopy).byteLength).toBe(32);
    expect(() => decodeDek(pdfCopy)).toThrow(Base58Error);

    // 2. Middle-dot, bullet, hyphen, en/em-dash, and whitespace separators
    const { raw, base58 } = generateDek();
    const groups: string[] = [];
    for (let i = 0; i < base58.length; i += 4) {
      groups.push(base58.slice(i, i + 4));
    }
    const middleDotGrouped = `  ${groups.join(' · ')}  `;
    expect(normalizeRecoveryKeyInput(middleDotGrouped)).toBe(base58);
    expect(decodeDek(normalizeRecoveryKeyInput(middleDotGrouped))).toEqual(raw);

    const hyphenBulletGrouped = `${groups.slice(0, 4).join('-')}\n${groups.slice(4, 7).join(' • ')}\t${groups.slice(7).join(' – ')} — `;
    expect(normalizeRecoveryKeyInput(hyphenBulletGrouped)).toBe(base58);
    expect(decodeDek(normalizeRecoveryKeyInput(hyphenBulletGrouped))).toEqual(raw);

    // 3. Full Family Pass URL extraction (including surrounding whitespace and line-wrap)
    const fullUrl = `  https://example.org/r/1#k=${base58}  `;
    expect(normalizeRecoveryKeyInput(fullUrl)).toBe(base58);
    expect(decodeDek(normalizeRecoveryKeyInput(fullUrl))).toEqual(raw);

    const wrappedUrl = `https://example.org/r/1#k=${base58.slice(0, 12)}\n${base58.slice(12)}`;
    expect(normalizeRecoveryKeyInput(wrappedUrl)).toBe(base58);

    // Query parameter ?k= MUST NOT be extracted cleanly and MUST still fail decodeDek
    const queryUrl = `https://example.org/r/1?k=${base58}`;
    expect(() => decodeDek(normalizeRecoveryKeyInput(queryUrl))).toThrow(Base58Error);

    // 4. Invalid Base58 characters (0, O, I, l) are NOT stripped and still fail decodeDek
    const withInvalidChars = 'AevS . 0OIl . jHat';
    expect(normalizeRecoveryKeyInput(withInvalidChars)).toBe('AevS0OIljHat');
    expect(() => decodeDek(normalizeRecoveryKeyInput(withInvalidChars))).toThrow(Base58Error);

    // 5. Empty or separator-only strings normalize to ''
    expect(normalizeRecoveryKeyInput('')).toBe('');
    expect(normalizeRecoveryKeyInput('  · - \n • ')).toBe('');
  });
});
