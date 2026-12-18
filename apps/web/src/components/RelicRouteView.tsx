import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Base58Error,
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  normalizeRecoveryKeyInput,
  openRelic,
  sha256Bytes32,
  toArrayBuffer,
  type RelicManifest,
} from '@quiet-monument/crypto-core';
import type { OwnershipDeedMetadata } from '../data/exampleRelic.js';
import { AppLink, useLocationHash } from '../router.js';
import { downloadBytes } from '../services/download.js';
import { extractFamilyPassKey } from '../services/fragmentKey.js';
import { resolveAndOpenRelicById } from '../services/sealingService.js';
import { MonumentView } from './MonumentView.js';
import { SunlitCanvas } from './SunlitCanvas.js';

export interface RelicRouteViewProps {
  relicId: string;
}

interface UnlockedState {
  manifest: RelicManifest;
  mediaUrls: Record<string, string>;
  deed: OwnershipDeedMetadata;
  objectUrls: string[];
  encryptedBytes: Uint8Array;
}

function buildMediaBlobUrls(
  manifest: RelicManifest,
  media: Record<string, Uint8Array>,
): { mediaUrls: Record<string, string>; objectUrls: string[] } {
  const mediaUrls: Record<string, string> = Object.create(null) as Record<string, string>;
  const objectUrls: string[] = [];

  const registerBlobUrl = (path: string | null | undefined, mime: string) => {
    if (typeof path !== 'string' || mediaUrls[path] !== undefined) {
      return;
    }
    const bytes = media[path];
    if (bytes === undefined) {
      return;
    }
    const blobUrl = URL.createObjectURL(new Blob([toArrayBuffer(bytes)], { type: mime }));
    mediaUrls[path] = blobUrl;
    objectUrls.push(blobUrl);
  };

  registerBlobUrl(manifest.core.portrait.original_path, manifest.core.portrait.mime);
  registerBlobUrl(manifest.core.portrait.restored_path, manifest.core.portrait.mime);

  if (manifest.core.voice !== undefined) {
    registerBlobUrl(manifest.core.voice.original_path, manifest.core.voice.mime);
    registerBlobUrl(manifest.core.voice.cleaned_path, manifest.core.voice.mime);
  }

  if (manifest.photos !== undefined) {
    for (const photo of manifest.photos) {
      registerBlobUrl(photo.original_path, photo.mime);
      registerBlobUrl(photo.restored_path, photo.mime);
    }
  }

  return { mediaUrls, objectUrls };
}

function formatUnlockError(err: unknown): string {
  if (err instanceof Base58Error) {
    return 'The Family Pass key is not formatted correctly. Please check all characters from your invitation link.';
  }
  if (err instanceof ContentHashMismatchError) {
    return 'Archive integrity verification failed against the Ownership Deed checksum.';
  }
  if (err instanceof ContainerFormatError) {
    return 'This file does not appear to be a valid Quiet Monument archive.';
  }
  if (err instanceof DecryptionError) {
    return 'Unable to open this monument. The Family Pass key may not match this archive.';
  }
  if (err instanceof Error && err.message.length > 0) {
    return err.message;
  }
  return 'Could not open this archive. Please verify the file and Family Pass key.';
}

/**
 * Guest route for `/r/:relicId#k=<BASE58_DEK>`.
 * 1. Parses `#k=` strictly from `window.location.hash` (never `?k=`).
 * 2. Resolves `relicId` via `chain.getRelic` -> `storageArweave` (or `storage0g` fallback)
 *    -> `openRelic` and renders directly inside `MonumentView`.
 * 3. Falls back cleanly to a local `.relic.enc` dropzone if the relic is unavailable or `#k=` is absent.
 */
export function RelicRouteView({ relicId }: RelicRouteViewProps) {
  const hash = useLocationHash();
  const fragmentKey = extractFamilyPassKey({ hash });

  const [dekInput, setDekInput] = useState<string>(() => fragmentKey ?? '');
  const [selectedFile, setSelectedFile] = useState<{ name: string; bytes: Uint8Array } | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoResolving, setAutoResolving] = useState<boolean>(() => fragmentKey !== null);
  const [isOpening, setIsOpening] = useState(false);
  const [unlocked, setUnlocked] = useState<UnlockedState | null>(null);

  useEffect(() => {
    if (fragmentKey !== null) {
      setDekInput(fragmentKey);
    }
  }, [fragmentKey]);

  useEffect(() => {
    return () => {
      if (unlocked !== null) {
        for (const url of unlocked.objectUrls) {
          URL.revokeObjectURL(url);
        }
      }
    };
  }, [unlocked]);

  // Automatic registry + storage resolution when #k= is present
  useEffect(() => {
    if (fragmentKey === null) {
      setAutoResolving(false);
      return;
    }

    let cancelled = false;
    setAutoResolving(true);
    setErrorMessage(null);

    (async () => {
      try {
        const opened = await resolveAndOpenRelicById({
          relicId,
          dekBase58: fragmentKey,
        });
        if (cancelled) return;
        const { mediaUrls, objectUrls } = buildMediaBlobUrls(opened.manifest, opened.media);
        if (cancelled) {
          for (const url of objectUrls) URL.revokeObjectURL(url);
          return;
        }
        setUnlocked({
          manifest: opened.manifest,
          mediaUrls,
          objectUrls,
          deed: opened.deed,
          encryptedBytes: opened.encrypted,
        });
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(formatUnlockError(err));
        }
      } finally {
        if (!cancelled) {
          setAutoResolving(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [relicId, fragmentKey]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) {
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      setSelectedFile({ name: file.name, bytes: new Uint8Array(buf) });
      setErrorMessage(null);
    } catch {
      setErrorMessage('Could not read the selected archive file.');
    }
  };

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault();
    if (isOpening) {
      return;
    }
    const normalizedKey = normalizeRecoveryKeyInput(dekInput);
    if (normalizedKey.length === 0) {
      setErrorMessage('Please enter the Family Pass key from your invitation link.');
      return;
    }

    setIsOpening(true);
    setErrorMessage(null);

    try {
      if (selectedFile !== null) {
        const { manifest, media } = await openRelic(selectedFile.bytes, normalizedKey);
        const contentHash = await sha256Bytes32(selectedFile.bytes);
        const { mediaUrls, objectUrls } = buildMediaBlobUrls(manifest, media);
        const paddedArchiveNo = /^\d+$/.test(relicId) ? relicId.padStart(3, '0') : relicId;

        setUnlocked({
          manifest,
          mediaUrls,
          objectUrls,
          encryptedBytes: selectedFile.bytes,
          deed: {
            archiveNumber: paddedArchiveNo,
            keeperDisplay: 'Family Keeper',
            statusLabel: 'Private Family Pass',
            dualArchivingLabel: 'Local Archive Verified',
            primaryUri: 'Local .relic.enc archive',
            mirrorUri: '',
            contentHash,
            registryRelicId: relicId,
            networkLabel: 'Offline Local File',
          },
        });
      } else {
        const opened = await resolveAndOpenRelicById({
          relicId,
          dekBase58: normalizedKey,
        });
        const { mediaUrls, objectUrls } = buildMediaBlobUrls(opened.manifest, opened.media);
        setUnlocked({
          manifest: opened.manifest,
          mediaUrls,
          objectUrls,
          deed: opened.deed,
          encryptedBytes: opened.encrypted,
        });
      }
    } catch (err) {
      setErrorMessage(formatUnlockError(err));
    } finally {
      setIsOpening(false);
    }
  };

  if (unlocked !== null) {
    const paddedArchiveId = /^\d+$/.test(relicId) ? relicId.padStart(3, '0') : relicId;
    return (
      <MonumentView
        manifest={unlocked.manifest}
        mediaUrls={unlocked.mediaUrls}
        deed={unlocked.deed}
        relicId={relicId}
        onDownloadEncryptedArchive={() =>
          downloadBytes(
            unlocked.encryptedBytes,
            `monument-${paddedArchiveId}.relic.enc`,
            'application/octet-stream',
          )
        }
      />
    );
  }

  return (
    <SunlitCanvas className="px-gutter-lg sm:px-gutter-2xl py-gutter-lg">
      <header className="relative z-10 w-full max-w-[820px] mx-auto flex items-center justify-between border-b border-light-outline pb-gutter-md">
        <AppLink
          to="/"
          className="font-display wordmark-serif text-light-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          Quiet Monument
        </AppLink>
        <AppLink
          to="/example"
          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          View Example Monument
        </AppLink>
      </header>

      <main className="relative z-10 w-full max-w-[640px] mx-auto my-auto py-gutter-xl">
        <div className="bg-archival-sheet border border-archival-rule passport-card-shadow rounded-sm p-gutter-lg sm:p-gutter-xl">
          <p className="font-label text-label-sm uppercase text-amber-text mb-gutter-sm">
            FAMILY PASS · ARCHIVE NO. {relicId}
          </p>
          <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-md">
            {autoResolving ? 'Opening Private Monument...' : 'Open This Private Monument'}
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant text-pretty mb-gutter-lg">
            {autoResolving
              ? 'Verifying archive integrity and decrypting locally in your browser.'
              : 'Enter the Family Pass key from your invitation link or select a saved .relic.enc archive file to open it directly in your browser.'}
          </p>

          {fragmentKey !== null ? (
            <div className="mb-gutter-lg px-gutter-md py-gutter-sm bg-cotton border border-sage/50 rounded-sm font-label text-label-sm text-light-on-surface">
              Family Pass key detected securely from the URL fragment (#k=...).
            </div>
          ) : (
            <div className="mb-gutter-lg px-gutter-md py-gutter-sm bg-cotton border border-archival-rule rounded-sm font-body text-[14px] text-light-on-surface-variant">
              No key found in the URL fragment. Keys are read only after{' '}
              <code className="font-label">#k=</code> and never from query links.
            </div>
          )}

          {errorMessage !== null && (
            <div
              role="alert"
              className="mb-gutter-lg px-gutter-md py-gutter-sm bg-[#FBF5EC] border border-amber-stroke rounded-sm font-body text-[14px] text-[#6B3B12]"
            >
              {errorMessage}
            </div>
          )}

          {!autoResolving && (
            <form onSubmit={(e) => void handleUnlock(e)} className="flex flex-col gap-gutter-lg">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                  Local Archive File (.relic.enc, optional if stored on shelf)
                </span>
                <input
                  type="file"
                  accept=".enc,.relic.enc,application/octet-stream"
                  onChange={(e) => void handleFileChange(e)}
                  className="block w-full bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface file:mr-4 file:border-0 file:bg-cotton-inset file:px-3 file:py-1.5 file:rounded-full file:font-label file:text-label-sm file:text-light-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                />
                {selectedFile !== null && (
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Selected: {selectedFile.name} ({selectedFile.bytes.byteLength} bytes)
                  </span>
                )}
              </label>

              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                  Family Pass Key
                </span>
                <input
                  type="text"
                  value={dekInput}
                  onChange={(e) => setDekInput(e.target.value)}
                  placeholder="Paste Base58 Family Pass key"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface focus:outline-none focus:ring-2 focus:ring-sage"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-gutter-md pt-gutter-xs">
                <button
                  type="submit"
                  disabled={isOpening}
                  className="inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 disabled:opacity-55 rounded-full px-gutter-lg py-gutter-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
                >
                  <span className="font-label text-label-lg">
                    {isOpening ? 'Opening Monument...' : 'Open Monument'}
                  </span>
                </button>

                <AppLink
                  to="/"
                  className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors"
                >
                  Return to Cover
                </AppLink>
              </div>
            </form>
          )}
        </div>
      </main>

      <div className="h-1" aria-hidden="true" />
    </SunlitCanvas>
  );
}
