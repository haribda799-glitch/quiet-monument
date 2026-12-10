import { unzipSync, zipSync, type Zippable } from 'fflate';
import { sha256Hex } from './cipher.js';
import { ArchiveError, ManifestValidationError, UnsafePathError } from './errors.js';
import {
  MANIFEST_SCHEMA_VERSION,
  validateManifest,
  validateMediaPath,
  type MediaRef,
  type RelicCore,
  type RelicExtensionsV2,
  type RelicLink,
  type RelicManifest,
  type RelicMeta,
  type RelicPhoto,
  type RelicStory,
  type VoiceRef,
} from './schema.js';

export type DraftMediaRefInput = Omit<MediaRef, 'sha256'> & { sha256?: string };
export type DraftVoiceRefInput = Omit<VoiceRef, 'sha256'> & { sha256?: string };
export type DraftPhotoInput = Omit<RelicPhoto, 'sha256'> & { sha256?: string };

export interface DraftRelicCoreInput extends Omit<RelicCore, 'portrait' | 'voice'> {
  portrait: DraftMediaRefInput;
  voice?: DraftVoiceRefInput;
}

export interface RelicManifestDraftInput {
  schema_version?: typeof MANIFEST_SCHEMA_VERSION;
  relic_meta: RelicMeta;
  core: DraftRelicCoreInput;
  stories?: RelicStory[];
  photos?: DraftPhotoInput[];
  links?: RelicLink[];
  extensions_v2?: RelicExtensionsV2;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_REGEX = /^[a-zA-Z]:/;
const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

function tightCopy(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function getOwnedMediaBytes(
  media: Record<string, Uint8Array>,
  path: string,
  fieldName: string,
): Uint8Array {
  if (!Object.prototype.hasOwnProperty.call(media, path)) {
    throw new ArchiveError(
      'MEDIA_MISSING_ERROR',
      `Missing media bytes for ${fieldName} ("${path}").`,
    );
  }
  const bytes = media[path];
  if (!(bytes instanceof Uint8Array)) {
    throw new ArchiveError(
      'MEDIA_MISSING_ERROR',
      `Media entry for ${fieldName} ("${path}") must be a Uint8Array.`,
    );
  }
  return bytes;
}

async function resolveAndVerifyChecksum(
  bytes: Uint8Array,
  declaredSha256: string | undefined,
  path: string,
  fieldName: string,
): Promise<string> {
  const actual = await sha256Hex(bytes);
  if (declaredSha256 !== undefined && declaredSha256 !== '') {
    if (!SHA256_HEX_REGEX.test(declaredSha256)) {
      throw new ManifestValidationError(
        `${fieldName}.sha256 must be a valid 64-character hexadecimal SHA-256 digest.`,
      );
    }
    if (declaredSha256.toLowerCase() !== actual) {
      throw new ArchiveError(
        'MEDIA_CHECKSUM_MISMATCH',
        `SHA-256 mismatch for "${path}" (${fieldName}): expected ${declaredSha256.toLowerCase()}, got ${actual}.`,
      );
    }
  }
  return actual;
}

function assertSafeZipEntryPath(entryName: string): 'manifest' | 'directory' | 'media' {
  if (entryName.length === 0) {
    throw new UnsafePathError('Archive contains an empty entry path.');
  }
  if (CONTROL_CHAR_REGEX.test(entryName)) {
    throw new UnsafePathError(`Archive entry "${entryName}" contains control characters.`);
  }
  if (entryName.startsWith('/')) {
    throw new UnsafePathError(`Archive entry "${entryName}" must not be an absolute path.`);
  }
  if (WINDOWS_DRIVE_REGEX.test(entryName)) {
    throw new UnsafePathError(`Archive entry "${entryName}" must not contain a drive prefix.`);
  }
  if (entryName.includes('\\')) {
    throw new UnsafePathError(`Archive entry "${entryName}" must not contain backslashes.`);
  }
  if (entryName.includes('..')) {
    throw new UnsafePathError(`Archive entry "${entryName}" contains path traversal ("..").`);
  }

  if (entryName === 'manifest.json') {
    return 'manifest';
  }

  // Allow harmless empty directory entries strictly under media/
  if (entryName === 'media/' || (entryName.startsWith('media/') && entryName.endsWith('/'))) {
    const trimmed = entryName.slice(0, -1);
    const segments = trimmed.split('/');
    for (const segment of segments) {
      if (segment === '' || segment === '.' || segment === '..') {
        throw new UnsafePathError(`Archive directory entry "${entryName}" has an invalid segment.`);
      }
    }
    return 'directory';
  }

  validateMediaPath(entryName, `archive entry "${entryName}"`);
  return 'media';
}

function assertRecordInput(value: unknown, label: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ManifestValidationError(`${label} must be an object.`);
  }
}

/**
 * Packs `manifest.json` and unmodified `media/*` binaries into a lossless `.relic-draft.zip` (`level: 0` STORE).
 * Computes/verifies SHA-256 checksums for all media files referenced in the manifest.
 */
export async function packDraftArchive(input: {
  manifest: RelicManifestDraftInput;
  media: Record<string, Uint8Array>;
}): Promise<{ zipBytes: Uint8Array; manifest: RelicManifest }> {
  assertRecordInput(input, 'packDraftArchive input');
  assertRecordInput(input.manifest, 'manifest');
  assertRecordInput(input.media, 'media');

  const validatedMediaMap: Record<string, Uint8Array> = Object.create(null) as Record<
    string,
    Uint8Array
  >;
  for (const key of Object.keys(input.media)) {
    const safePath = validateMediaPath(key, `media key "${key}"`);
    const bytes = getOwnedMediaBytes(input.media, key, `media["${key}"]`);
    validatedMediaMap[safePath] = tightCopy(bytes);
  }

  const draftManifest = input.manifest;
  assertRecordInput(draftManifest.core, 'manifest.core');
  assertRecordInput(draftManifest.core.portrait, 'manifest.core.portrait');

  const portraitPath = validateMediaPath(
    draftManifest.core.portrait.original_path,
    'core.portrait.original_path',
  );
  const portraitBytes = getOwnedMediaBytes(
    validatedMediaMap,
    portraitPath,
    'core.portrait.original_path',
  );
  const portraitSha256 = await resolveAndVerifyChecksum(
    portraitBytes,
    draftManifest.core.portrait.sha256,
    portraitPath,
    'core.portrait',
  );
  if (typeof draftManifest.core.portrait.restored_path === 'string') {
    const restoredPath = validateMediaPath(
      draftManifest.core.portrait.restored_path,
      'core.portrait.restored_path',
    );
    getOwnedMediaBytes(validatedMediaMap, restoredPath, 'core.portrait.restored_path');
  }

  let resolvedVoice: VoiceRef | undefined;
  if (draftManifest.core.voice !== undefined) {
    assertRecordInput(draftManifest.core.voice, 'manifest.core.voice');
    const voicePath = validateMediaPath(
      draftManifest.core.voice.original_path,
      'core.voice.original_path',
    );
    const voiceBytes = getOwnedMediaBytes(
      validatedMediaMap,
      voicePath,
      'core.voice.original_path',
    );
    const voiceSha256 = await resolveAndVerifyChecksum(
      voiceBytes,
      draftManifest.core.voice.sha256,
      voicePath,
      'core.voice',
    );
    if (typeof draftManifest.core.voice.cleaned_path === 'string') {
      const cleanedPath = validateMediaPath(
        draftManifest.core.voice.cleaned_path,
        'core.voice.cleaned_path',
      );
      getOwnedMediaBytes(validatedMediaMap, cleanedPath, 'core.voice.cleaned_path');
    }
    resolvedVoice = {
      ...draftManifest.core.voice,
      original_path: voicePath,
      sha256: voiceSha256,
    };
  }

  let resolvedPhotos: RelicPhoto[] | undefined;
  if (draftManifest.photos !== undefined) {
    if (!Array.isArray(draftManifest.photos)) {
      throw new ManifestValidationError('photos must be an array.');
    }
    resolvedPhotos = [];
    for (let i = 0; i < draftManifest.photos.length; i += 1) {
      const photo = draftManifest.photos[i];
      assertRecordInput(photo, `photos[${i}]`);
      if (photo === undefined) {
        continue;
      }
      const photoPath = validateMediaPath(photo.original_path, `photos[${i}].original_path`);
      const photoBytes = getOwnedMediaBytes(
        validatedMediaMap,
        photoPath,
        `photos[${i}].original_path`,
      );
      const photoSha256 = await resolveAndVerifyChecksum(
        photoBytes,
        photo.sha256,
        photoPath,
        `photos[${i}]`,
      );
      if (typeof photo.restored_path === 'string') {
        const restoredPath = validateMediaPath(photo.restored_path, `photos[${i}].restored_path`);
        getOwnedMediaBytes(validatedMediaMap, restoredPath, `photos[${i}].restored_path`);
      }
      resolvedPhotos.push({
        ...photo,
        original_path: photoPath,
        sha256: photoSha256,
      });
    }
  }

  const candidateManifest: Record<string, unknown> = {
    schema_version: draftManifest.schema_version ?? MANIFEST_SCHEMA_VERSION,
    relic_meta: draftManifest.relic_meta,
    core: {
      ...draftManifest.core,
      portrait: {
        ...draftManifest.core.portrait,
        original_path: portraitPath,
        sha256: portraitSha256,
      },
    },
    extensions_v2: draftManifest.extensions_v2 ?? {
      inner_circle: [],
      time_capsules: [],
    },
  };

  if (resolvedVoice !== undefined) {
    (candidateManifest['core'] as Record<string, unknown>)['voice'] = resolvedVoice;
  }
  if (draftManifest.stories !== undefined) {
    candidateManifest['stories'] = draftManifest.stories;
  }
  if (resolvedPhotos !== undefined) {
    candidateManifest['photos'] = resolvedPhotos;
  }
  if (draftManifest.links !== undefined) {
    candidateManifest['links'] = draftManifest.links;
  }

  const manifest = validateManifest(candidateManifest);

  const zipEntries: Zippable = {
    'manifest.json': [textEncoder.encode(JSON.stringify(manifest, null, 2)), { level: 0 }],
  };

  for (const mediaPath of Object.keys(validatedMediaMap).sort()) {
    const mediaBytes = validatedMediaMap[mediaPath];
    if (mediaBytes !== undefined) {
      // Law of Untouched Originals: level 0 STORE prevents lossy/modified re-compression.
      zipEntries[mediaPath] = [mediaBytes, { level: 0 }];
    }
  }

  const zipBytes = zipSync(zipEntries, { level: 0 });
  return { zipBytes, manifest };
}

/**
 * Safely unpacks a `.relic-draft.zip` or decrypted `.relic.enc` inner archive,
 * rejects path traversal, validates `manifest.json`, and verifies every media file's SHA-256.
 */
export async function unpackDraftArchive(
  zipBytes: Uint8Array,
): Promise<{ manifest: RelicManifest; media: Record<string, Uint8Array> }> {
  if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength === 0) {
    throw new ArchiveError('ARCHIVE_FORMAT_ERROR', 'Archive bytes must be a non-empty Uint8Array.');
  }

  let extracted: Record<string, Uint8Array>;
  try {
    extracted = unzipSync(zipBytes);
  } catch (err) {
    throw new ArchiveError('ARCHIVE_FORMAT_ERROR', 'Failed to parse ZIP archive.', { cause: err });
  }

  let manifestBytes: Uint8Array | null = null;
  const media: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;

  for (const entryName of Object.keys(extracted)) {
    const kind = assertSafeZipEntryPath(entryName);
    const bytes = extracted[entryName];
    if (!(bytes instanceof Uint8Array)) {
      throw new ArchiveError('ARCHIVE_FORMAT_ERROR', `Invalid data for archive entry "${entryName}".`);
    }

    if (kind === 'directory') {
      if (bytes.byteLength !== 0) {
        throw new ArchiveError(
          'ARCHIVE_FORMAT_ERROR',
          `Directory entry "${entryName}" unexpectedly contains data.`,
        );
      }
      continue;
    }

    if (kind === 'manifest') {
      manifestBytes = bytes;
      continue;
    }

    media[entryName] = tightCopy(bytes);
  }

  if (manifestBytes === null) {
    throw new ArchiveError('ARCHIVE_FORMAT_ERROR', 'Archive is missing required "manifest.json".');
  }

  let parsedJson: unknown;
  try {
    const jsonText = textDecoder.decode(manifestBytes);
    parsedJson = JSON.parse(jsonText) as unknown;
  } catch (err) {
    throw new ManifestValidationError('manifest.json is not valid UTF-8 JSON.', { cause: err });
  }

  const manifest = validateManifest(parsedJson);

  // Verify portrait original and optional restored copy
  const portraitBytes = getOwnedMediaBytes(
    media,
    manifest.core.portrait.original_path,
    'core.portrait.original_path',
  );
  await resolveAndVerifyChecksum(
    portraitBytes,
    manifest.core.portrait.sha256,
    manifest.core.portrait.original_path,
    'core.portrait',
  );
  if (typeof manifest.core.portrait.restored_path === 'string') {
    getOwnedMediaBytes(
      media,
      manifest.core.portrait.restored_path,
      'core.portrait.restored_path',
    );
  }

  // Verify optional voice original and optional cleaned copy
  if (manifest.core.voice !== undefined) {
    const voiceBytes = getOwnedMediaBytes(
      media,
      manifest.core.voice.original_path,
      'core.voice.original_path',
    );
    await resolveAndVerifyChecksum(
      voiceBytes,
      manifest.core.voice.sha256,
      manifest.core.voice.original_path,
      'core.voice',
    );
    if (typeof manifest.core.voice.cleaned_path === 'string') {
      getOwnedMediaBytes(
        media,
        manifest.core.voice.cleaned_path,
        'core.voice.cleaned_path',
      );
    }
  }

  // Verify optional photos and optional restored copies
  if (manifest.photos !== undefined) {
    for (let i = 0; i < manifest.photos.length; i += 1) {
      const photo = manifest.photos[i];
      if (photo === undefined) {
        continue;
      }
      const photoBytes = getOwnedMediaBytes(
        media,
        photo.original_path,
        `photos[${i}].original_path`,
      );
      await resolveAndVerifyChecksum(
        photoBytes,
        photo.sha256,
        photo.original_path,
        `photos[${i}]`,
      );
      if (typeof photo.restored_path === 'string') {
        getOwnedMediaBytes(media, photo.restored_path, `photos[${i}].restored_path`);
      }
    }
  }

  return { manifest, media };
}
