import { packDraftArchive, unpackDraftArchive, type RelicManifestDraftInput } from './archive.js';
import { DEK_BYTE_LENGTH, decodeDek, encodeBase58, generateDek } from './base58.js';
import { decryptContainer, encryptContainer } from './cipher.js';
import { Base58Error } from './errors.js';
import type { RelicManifest } from './schema.js';

export * from './errors.js';
export * from './schema.js';
export * from './base58.js';
export * from './cipher.js';
export * from './archive.js';

/**
 * Packs a lossless relic archive and encrypts it into a `.relic.enc` container.
 */
export async function sealRelic(input: {
  manifest: RelicManifestDraftInput;
  media: Record<string, Uint8Array>;
  dek?: Uint8Array | string;
}): Promise<{
  encrypted: Uint8Array;
  contentHash: `0x${string}`;
  dekBase58: string;
  manifest: RelicManifest;
}> {
  let dekRaw: Uint8Array;
  let dekBase58: string;

  if (input.dek === undefined) {
    const generated = generateDek();
    dekRaw = generated.raw;
    dekBase58 = generated.base58;
  } else if (typeof input.dek === 'string') {
    dekRaw = decodeDek(input.dek);
    dekBase58 = input.dek;
  } else if (input.dek instanceof Uint8Array) {
    if (input.dek.byteLength !== DEK_BYTE_LENGTH) {
      throw new Base58Error(
        'INVALID_DEK_ERROR',
        `DEK must be exactly ${DEK_BYTE_LENGTH} bytes (got ${input.dek.byteLength}).`,
      );
    }
    dekRaw = input.dek;
    dekBase58 = encodeBase58(input.dek);
  } else {
    throw new Base58Error('INVALID_DEK_ERROR', 'DEK must be a Base58 string or 32-byte Uint8Array.');
  }

  const { zipBytes, manifest } = await packDraftArchive({
    manifest: input.manifest,
    media: input.media,
  });

  const { encrypted, contentHash } = await encryptContainer(zipBytes, dekRaw);
  return {
    encrypted,
    contentHash,
    dekBase58,
    manifest,
  };
}

/**
 * Decrypts a `.relic.enc` container using a Base58 DEK, optionally checks `expectedContentHash`,
 * unpacks the inner archive, and verifies every media file's SHA-256 checksum.
 */
export async function openRelic(
  encrypted: Uint8Array,
  dekBase58: string,
  expectedContentHash?: `0x${string}`,
): Promise<{ manifest: RelicManifest; media: Record<string, Uint8Array> }> {
  const dek = decodeDek(dekBase58);
  const zipBytes = await decryptContainer(encrypted, dek, expectedContentHash);
  return unpackDraftArchive(zipBytes);
}
