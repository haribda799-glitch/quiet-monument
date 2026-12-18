import {
  ArchiveError,
  Base58Error,
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  ManifestValidationError,
  RelicCryptoError,
  UnsafePathError,
  UnsupportedCipherSuiteError,
  normalizeRecoveryKeyInput,
  openRelic,
  packDraftArchive,
  parseDekFromFragment,
  toArrayBuffer,
  type RelicManifest,
} from '@quiet-monument/crypto-core';

export type DecoderUserErrorCode =
  | 'MISSING_FILE'
  | 'MISSING_NETWORK_SOURCE'
  | 'INVALID_NETWORK_SOURCE'
  | 'MISSING_KEY'
  | 'INVALID_CHECKSUM_FORMAT'
  | 'NETWORK_FETCH_FAILED'
  | 'SESSION_LOCKED';

export class DecoderUserError extends Error {
  readonly code: DecoderUserErrorCode;

  constructor(code: DecoderUserErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DecoderUserError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface UnlockedObjectUrls {
  portraitUrl: string;
  voiceUrl: string | null;
  photoUrls: Record<string, string>;
}

export interface UnlockedRelicSession {
  manifest: RelicManifest;
  media: Record<string, Uint8Array>;
  objectUrls: UnlockedObjectUrls;
}

export interface LocationRecoveryHints {
  dekBase58: string | null;
  networkSource: string | null;
  expectedChecksum: string | null;
}

export interface RecoveryControllerDependencies {
  fetchFn?: typeof globalThis.fetch;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

const ARWEAVE_TX_REGEX = /^[A-Za-z0-9_-]{32,64}$/;
const SHA256_64_REGEX = /^[0-9a-fA-F]{64}$/;
const SHA256_0X_REGEX = /^0x[0-9a-fA-F]{64}$/;

/**
 * Resolves an Arweave TX ID, `ar://` URI, or direct HTTPS gateway URL into a fetchable HTTPS URL.
 */
export function resolveNetworkEndpoint(rawSource: string): string {
  const trimmed = rawSource.trim();
  if (trimmed.length === 0) {
    throw new DecoderUserError(
      'MISSING_NETWORK_SOURCE',
      'Please enter an Arweave transaction ID or an HTTPS gateway URL.',
    );
  }

  if (trimmed.startsWith('ar://')) {
    const txId = trimmed.slice('ar://'.length).replace(/^\/+/, '');
    if (!ARWEAVE_TX_REGEX.test(txId)) {
      throw new DecoderUserError(
        'INVALID_NETWORK_SOURCE',
        'The ar:// address does not contain a valid Arweave transaction ID.',
      );
    }
    return `https://arweave.net/${txId}`;
  }

  if (!trimmed.includes(':') && !trimmed.includes('/') && ARWEAVE_TX_REGEX.test(trimmed)) {
    return `https://arweave.net/${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new DecoderUserError(
      'INVALID_NETWORK_SOURCE',
      'Please enter a valid Arweave transaction ID or a full https:// gateway URL.',
      { cause: err },
    );
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.length === 0) {
    throw new DecoderUserError(
      'INVALID_NETWORK_SOURCE',
      'Only secure https:// gateway URLs, ar:// links, or Arweave transaction IDs are supported.',
    );
  }

  return parsed.toString();
}

/**
 * Normalizes an optional 64-char hex or `0x`-prefixed SHA-256 verification checksum.
 */
export function normalizeExpectedChecksum(rawChecksum?: string): `0x${string}` | undefined {
  if (rawChecksum === undefined) {
    return undefined;
  }
  const trimmed = rawChecksum.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (SHA256_0X_REGEX.test(trimmed)) {
    return `0x${trimmed.slice(2).toLowerCase()}`;
  }
  if (SHA256_64_REGEX.test(trimmed)) {
    return `0x${trimmed.toLowerCase()}`;
  }
  throw new DecoderUserError(
    'INVALID_CHECKSUM_FORMAT',
    'Verification checksum must be a 64-character SHA-256 hexadecimal value (with or without 0x).',
  );
}

/**
 * Inspects URL fragment for `#k=<DEK>` (never reading query params for keys) and optional non-secret source hints.
 */
export function inspectLocationForRecovery(locationLike: {
  hash: string;
  search?: string;
}): LocationRecoveryHints {
  const dekBase58 = parseDekFromFragment(locationLike.hash);
  let networkSource: string | null = null;
  let expectedChecksum: string | null = null;

  if (typeof locationLike.search === 'string' && locationLike.search.length > 0) {
    const params = new URLSearchParams(
      locationLike.search.startsWith('?') ? locationLike.search.slice(1) : locationLike.search,
    );
    const srcCandidate = params.get('src') ?? params.get('tx') ?? params.get('url');
    if (srcCandidate !== null && srcCandidate.trim().length > 0) {
      networkSource = srcCandidate.trim();
    }
    const checksumCandidate = params.get('checksum') ?? params.get('sha256');
    if (checksumCandidate !== null && checksumCandidate.trim().length > 0) {
      expectedChecksum = checksumCandidate.trim();
    }
  }

  return { dekBase58, networkSource, expectedChecksum };
}

/**
 * Maps technical cryptography, container, and network errors into calm English messages without crypto jargon.
 */
export function formatRecoveryError(error: unknown): string {
  if (error instanceof DecoderUserError) {
    return error.message;
  }
  if (error instanceof Base58Error) {
    return 'The Recovery Key is not formatted correctly. Please check all characters from your Family Pass or printed passport.';
  }
  if (error instanceof ContentHashMismatchError) {
    return 'Integrity verification failed: the file verification checksum does not match the expected value from your Family Relic Passport.';
  }
  if (error instanceof ContainerFormatError) {
    return 'This file does not appear to be a valid Quiet Monument archive (missing RLC1 container header).';
  }
  if (error instanceof UnsupportedCipherSuiteError) {
    return 'This archive uses an unrecognized encryption suite and cannot be opened by this decoder.';
  }
  if (error instanceof DecryptionError) {
    return 'Unable to unlock this archive. The Recovery Key may be incorrect, or the encrypted file may be damaged.';
  }
  if (error instanceof ArchiveError) {
    if (error.code === 'MEDIA_CHECKSUM_MISMATCH') {
      return 'Integrity check failed inside the archive: a stored photograph or recording was altered or corrupted.';
    }
    if (error.code === 'MEDIA_MISSING_ERROR') {
      return 'The archive is incomplete: one of the referenced photographs or recordings is missing.';
    }
    return 'The inner archive could not be read cleanly.';
  }
  if (error instanceof UnsafePathError) {
    return 'The archive contains an unsafe file path and was rejected for your protection.';
  }
  if (error instanceof ManifestValidationError) {
    return `The archive manifest could not be validated: ${error.message}`;
  }
  if (error instanceof RelicCryptoError) {
    return error.message;
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return 'An unexpected error occurred while unlocking this archive.';
}

function selectPreferredMediaPath(
  media: Record<string, Uint8Array>,
  primaryPath: string,
  alternatePath?: string | null,
): string {
  if (
    typeof alternatePath === 'string' &&
    Object.prototype.hasOwnProperty.call(media, alternatePath)
  ) {
    return alternatePath;
  }
  return primaryPath;
}

export function formatEditionBadge(edition: number): string {
  return `EDITION NO. ${String(edition).padStart(3, '0')}`;
}

export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Stateful recovery controller that unlocks `.relic.enc` containers, manages Blob URLs,
 * exports lossless unencrypted `.zip` backups, and scrubs decrypted memory on lock.
 */
export class RecoveryController {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private readonly trackedUrls: string[] = [];
  private session: UnlockedRelicSession | null = null;

  constructor(deps: RecoveryControllerDependencies = {}) {
    this.fetchFn = deps.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.createObjectUrl = deps.createObjectUrl ?? ((blob) => URL.createObjectURL(blob));
    this.revokeObjectUrl = deps.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));
  }

  getSession(): UnlockedRelicSession | null {
    return this.session;
  }

  private createTrackedUrl(bytes: Uint8Array, mime: string): string {
    const blob = new Blob([toArrayBuffer(bytes)], { type: mime });
    const url = this.createObjectUrl(blob);
    this.trackedUrls.push(url);
    return url;
  }

  async unlockFromBytes(input: {
    encryptedBytes: Uint8Array;
    dekBase58: string;
    expectedChecksum?: string;
  }): Promise<UnlockedRelicSession> {
    if (!(input.encryptedBytes instanceof Uint8Array) || input.encryptedBytes.byteLength === 0) {
      throw new DecoderUserError(
        'MISSING_FILE',
        'Please select a .relic.enc archive file before unlocking.',
      );
    }

    const normalizedKey = normalizeRecoveryKeyInput(input.dekBase58);
    if (normalizedKey.length === 0) {
      throw new DecoderUserError(
        'MISSING_KEY',
        'Please enter the Base58 Recovery Key to unlock this monument.',
      );
    }

    const normalizedChecksum = normalizeExpectedChecksum(input.expectedChecksum);

    this.lockAndClearMemory();

    const { manifest, media } = await openRelic(
      input.encryptedBytes,
      normalizedKey,
      normalizedChecksum,
    );

    try {
      const portraitPath = selectPreferredMediaPath(
        media,
        manifest.core.portrait.original_path,
        manifest.core.portrait.restored_path,
      );
      const portraitBytes = media[portraitPath];
      if (portraitBytes === undefined) {
        throw new ArchiveError(
          'MEDIA_MISSING_ERROR',
          `Portrait file "${portraitPath}" is missing from the archive.`,
        );
      }
      const portraitUrl = this.createTrackedUrl(portraitBytes, manifest.core.portrait.mime);

      let voiceUrl: string | null = null;
      if (manifest.core.voice !== undefined) {
        const voicePath = selectPreferredMediaPath(
          media,
          manifest.core.voice.original_path,
          manifest.core.voice.cleaned_path,
        );
        const voiceBytes = media[voicePath];
        if (voiceBytes === undefined) {
          throw new ArchiveError(
            'MEDIA_MISSING_ERROR',
            `Voice recording "${voicePath}" is missing from the archive.`,
          );
        }
        voiceUrl = this.createTrackedUrl(voiceBytes, manifest.core.voice.mime);
      }

      const photoUrls: Record<string, string> = Object.create(null) as Record<string, string>;
      if (manifest.photos !== undefined) {
        for (const photo of manifest.photos) {
          const photoPath = selectPreferredMediaPath(
            media,
            photo.original_path,
            photo.restored_path,
          );
          const photoBytes = media[photoPath];
          if (photoBytes === undefined) {
            throw new ArchiveError(
              'MEDIA_MISSING_ERROR',
              `Photo "${photoPath}" is missing from the archive.`,
            );
          }
          photoUrls[photo.id] = this.createTrackedUrl(photoBytes, photo.mime);
        }
      }

      const session: UnlockedRelicSession = {
        manifest,
        media,
        objectUrls: {
          portraitUrl,
          voiceUrl,
          photoUrls,
        },
      };
      this.session = session;
      return session;
    } catch (err) {
      this.lockAndClearMemory();
      throw err;
    }
  }

  async unlockFromNetwork(input: {
    source: string;
    dekBase58: string;
    expectedChecksum?: string;
  }): Promise<UnlockedRelicSession> {
    const endpoint = resolveNetworkEndpoint(input.source);

    let response: Response;
    try {
      response = await this.fetchFn(endpoint, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (err) {
      throw new DecoderUserError(
        'NETWORK_FETCH_FAILED',
        'Could not reach the Permanent Network gateway. Check your internet connection or use a local .relic.enc file.',
        { cause: err },
      );
    }

    if (!response.ok) {
      throw new DecoderUserError(
        'NETWORK_FETCH_FAILED',
        `Permanent Network gateway returned status ${response.status}. Verify the transaction ID or try downloading the file manually.`,
      );
    }

    const buffer = await response.arrayBuffer();
    const encryptedBytes = new Uint8Array(buffer);

    return this.unlockFromBytes({
      encryptedBytes,
      dekBase58: input.dekBase58,
      expectedChecksum: input.expectedChecksum,
    });
  }

  async exportUnencryptedZip(): Promise<{ zipBytes: Uint8Array; filename: string }> {
    if (this.session === null) {
      throw new DecoderUserError(
        'SESSION_LOCKED',
        'Unlock a relic archive before exporting its unencrypted files.',
      );
    }

    const { zipBytes } = await packDraftArchive({
      manifest: this.session.manifest,
      media: this.session.media,
    });

    const editionStr = String(this.session.manifest.relic_meta.edition).padStart(3, '0');
    return {
      zipBytes,
      filename: `quiet-monument-edition-${editionStr}.zip`,
    };
  }

  lockAndClearMemory(): void {
    while (this.trackedUrls.length > 0) {
      const url = this.trackedUrls.pop();
      if (url !== undefined) {
        try {
          this.revokeObjectUrl(url);
        } catch {
          // Ignore individual revocation failures during cleanup.
        }
      }
    }

    if (this.session !== null) {
      for (const key of Object.keys(this.session.media)) {
        const bytes = this.session.media[key];
        if (bytes instanceof Uint8Array) {
          bytes.fill(0);
        }
        delete this.session.media[key];
      }
      this.session = null;
    }
  }
}
