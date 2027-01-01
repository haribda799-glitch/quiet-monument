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
import {
  extractFamilyPassKey,
  extractRecoveryKeyInput,
  stripInvisibleKeyChars,
} from '../services/fragmentKey.js';
import { buildFamilyPassShareUrls } from '../services/shareFamilyPass.js';
import {
  resolveAndOpenRelicById,
  type SealingAdapters,
} from '../services/sealingService.js';
import { MonumentView } from './MonumentView.js';
import { RecoveryKeyQrScanner, ScanQrButton } from './RecoveryKeyQrScanner.js';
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
  /** Strictly in-memory Recovery Key for live network-resolved monuments (never persisted to storage). */
  liveShareDekBase58?: string;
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

export interface UnlockedRelicPayload {
  manifest: RelicManifest;
  media: Record<string, Uint8Array>;
  deed: OwnershipDeedMetadata;
  encryptedBytes: Uint8Array;
  liveShareDekBase58?: string;
}

/**
 * Unlocks a monument from user input: accepts a raw or grouped Recovery Key or full `#k=` URL.
 * When `selectedFile` is omitted, fetches and verifies directly from permanent storage.
 */
export async function unlockRelicFromInput(params: {
  relicId: string;
  keyInput: string;
  selectedFile?: { name: string; bytes: Uint8Array } | null;
  adapters?: SealingAdapters;
}): Promise<UnlockedRelicPayload> {
  const extracted = extractRecoveryKeyInput(params.keyInput);
  const normalizedKey = normalizeRecoveryKeyInput(extracted.key);
  if (normalizedKey.length === 0) {
    throw new Error('Please paste your Family Pass key or full Family Pass link.');
  }

  if (params.selectedFile !== undefined && params.selectedFile !== null) {
    const { manifest, media } = await openRelic(params.selectedFile.bytes, normalizedKey);
    const contentHash = await sha256Bytes32(params.selectedFile.bytes);
    const paddedArchiveNo = /^\d+$/.test(params.relicId)
      ? params.relicId.padStart(3, '0')
      : params.relicId;

    return {
      manifest,
      media,
      encryptedBytes: params.selectedFile.bytes,
      deed: {
        archiveNumber: paddedArchiveNo,
        keeperDisplay: 'Family Keeper',
        statusLabel: 'Private Family Pass',
        dualArchivingLabel: 'Local Archive Verified',
        primaryUri: 'Local .relic.enc archive',
        mirrorUri: '',
        contentHash,
        registryRelicId: params.relicId,
        networkLabel: 'Offline Local File',
      },
    };
  }

  const opened = await resolveAndOpenRelicById({
    relicId: params.relicId,
    dekBase58: normalizedKey,
    ...(params.adapters !== undefined ? { adapters: params.adapters } : {}),
  });

  return {
    manifest: opened.manifest,
    media: opened.media,
    deed: opened.deed,
    encryptedBytes: opened.encrypted,
    liveShareDekBase58: normalizedKey,
  };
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
  const [keyHint, setKeyHint] = useState<string | null>(null);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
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
          liveShareDekBase58: fragmentKey,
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

    setIsOpening(true);
    setErrorMessage(null);

    try {
      const payload = await unlockRelicFromInput({
        relicId,
        keyInput: dekInput,
        selectedFile,
      });
      const { mediaUrls, objectUrls } = buildMediaBlobUrls(payload.manifest, payload.media);
      setUnlocked({
        manifest: payload.manifest,
        mediaUrls,
        objectUrls,
        deed: payload.deed,
        encryptedBytes: payload.encryptedBytes,
        ...(payload.liveShareDekBase58 !== undefined
          ? { liveShareDekBase58: payload.liveShareDekBase58 }
          : {}),
      });
    } catch (err) {
      setErrorMessage(formatUnlockError(err));
    } finally {
      setIsOpening(false);
    }
  };

  if (unlocked !== null) {
    const paddedArchiveId = /^\d+$/.test(relicId) ? relicId.padStart(3, '0') : relicId;
    let liveFamilyPassUrl: string | undefined;
    if (unlocked.liveShareDekBase58 !== undefined) {
      try {
        liveFamilyPassUrl = buildFamilyPassShareUrls({
          relicId,
          dekBase58: unlocked.liveShareDekBase58,
        }).fullUrl;
      } catch {
        liveFamilyPassUrl = undefined;
      }
    }
    return (
      <MonumentView
        manifest={unlocked.manifest}
        mediaUrls={unlocked.mediaUrls}
        deed={unlocked.deed}
        relicId={relicId}
        {...(liveFamilyPassUrl !== undefined ? { familyPassUrl: liveFamilyPassUrl } : {})}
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

  const paddedArchiveId = /^\d+$/.test(relicId) ? relicId.padStart(3, '0') : relicId;

  return (
    <SunlitCanvas className="px-4 sm:px-gutter-2xl py-gutter-md sm:py-gutter-lg">
      <header className="relative z-10 w-full max-w-[820px] mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[#D9D0BE] pb-gutter-sm sm:pb-gutter-md">
        <AppLink
          to="/"
          className="font-display wordmark-serif text-[#1C1A17] hover:text-[#7A4E2D] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] rounded-sm py-1"
        >
          Quiet Monument
        </AppLink>
        <AppLink
          to="/example"
          className="inline-flex items-center min-h-[44px] font-body text-[14px] text-[#5A5247] hover:text-[#1C1A17] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] rounded-sm"
        >
          View Example Monument
        </AppLink>
      </header>

      <main className="relative z-10 w-full max-w-[580px] mx-auto my-auto py-gutter-lg sm:py-gutter-xl">
        <div className="bg-[#FBF9F4] border border-[#D9D0BE] passport-card-shadow rounded-[14px] p-5 sm:p-9 min-w-0">
          <p className="font-label text-[0.75rem] tracking-[0.1em] uppercase text-[#7A4E2D] mb-2 break-all">
            ARCHIVE NO. {paddedArchiveId}
          </p>
          <h1 className="font-display qm-heading-sub text-[#1C1A17] mb-2.5">
            {autoResolving ? 'Opening Private Monument...' : 'Enter your Family Pass key'}
          </h1>
          <p className="font-body text-[15px] leading-relaxed text-[#5A5247] text-pretty mb-6">
            {autoResolving
              ? 'Verifying archive integrity and decrypting locally in your browser.'
              : 'Paste the Recovery Key from your printed passport or the full Family Pass link. Your key stays strictly on this device.'}
          </p>

          {fragmentKey !== null && (
            <div className="mb-5 px-4 py-2.5 bg-[#F5F0E6] border border-[#D9D0BE] rounded-lg font-body text-[14px] text-[#4E5947]">
              Family Pass key detected from your link.
            </div>
          )}

          {errorMessage !== null && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg font-body text-[14px] text-[#8A2C17]"
            >
              {errorMessage}
            </div>
          )}

          {!autoResolving && (
            <form onSubmit={(e) => void handleUnlock(e)} className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="relic-family-pass-key"
                  className="font-body text-[14px] font-medium text-[#1C1A17]"
                >
                  Family Pass key
                </label>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    id="relic-family-pass-key"
                    type="text"
                    value={dekInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setErrorMessage(null);
                      const parsed = extractRecoveryKeyInput(raw);
                      if (parsed.extractedFromUrl) {
                        setDekInput(parsed.key);
                        setKeyHint('Key extracted from Family Pass link');
                      } else {
                        const cleaned = stripInvisibleKeyChars(raw);
                        setDekInput(cleaned);
                        if (cleaned.trim().length === 0) {
                          setKeyHint(null);
                        }
                      }
                    }}
                    onBlur={() => setDekInput((prev) => prev.trim())}
                    placeholder="Paste Recovery Key or full Family Pass link"
                    autoFocus={fragmentKey === null}
                    autoComplete="off"
                    spellCheck={false}
                    className="qm-input flex-1 min-w-0 font-label text-base sm:text-[14px] text-[#1C1A17]"
                  />
                  <ScanQrButton
                    onClick={() => setQrScannerOpen(true)}
                    disabled={isOpening}
                  />
                </div>
                {keyHint !== null && (
                  <span
                    role="status"
                    className="font-body text-[0.8125rem] text-[#4E5947]"
                  >
                    {keyHint}
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
                <button
                  type="submit"
                  disabled={isOpening}
                  className="qm-btn-primary w-full sm:w-auto rounded-full px-6 disabled:opacity-60 cursor-pointer disabled:cursor-wait"
                >
                  {isOpening ? 'Opening Monument...' : 'Open Monument'}
                </button>

                <AppLink
                  to="/"
                  className="inline-flex items-center justify-center sm:justify-start min-h-[44px] font-body text-[14px] text-[#5A5247] hover:text-[#1C1A17] transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
                >
                  Return to Cover
                </AppLink>
              </div>

              <details className="mt-2 pt-3 border-t border-[#D9D0BE] min-w-0">
                <summary className="cursor-pointer min-h-[44px] flex items-center font-body text-[14px] text-[#5A5247] hover:text-[#1C1A17] transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] rounded-sm">
                  Opening an offline .relic.enc file instead?
                </summary>
                <div className="mt-2 flex flex-col gap-2 min-w-0">
                  <p className="font-body text-[13px] text-[#5A5247] leading-relaxed">
                    Leave this empty to open the monument directly from permanent storage. Select a
                    saved <code className="font-label text-[12px]">.relic.enc</code> file only if
                    you want to open an offline backup copy from this device.
                  </p>
                  <label
                    htmlFor="relic-local-archive-file"
                    className="font-body text-[14px] font-medium text-[#1C1A17] mt-1"
                  >
                    Local archive file (.relic.enc)
                  </label>
                  <input
                    id="relic-local-archive-file"
                    type="file"
                    accept=".enc,.relic.enc,application/octet-stream"
                    onChange={(e) => void handleFileChange(e)}
                    className="block w-full min-w-0 max-w-full bg-[#F5F0E6] border border-[#8C8272] rounded-lg px-3 py-2.5 font-body text-base sm:text-[14px] text-[#1C1A17] file:mr-3 file:border-0 file:bg-[#EFEAE0] file:px-3 file:py-1.5 file:rounded-full file:font-body file:text-[13px] file:font-medium file:text-[#1C1A17] hover:border-[#5A5247] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
                  />
                  {selectedFile !== null && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 min-w-0">
                      <span className="font-body text-[13px] text-[#5A5247] break-all min-w-0">
                        Selected: {selectedFile.name} ({selectedFile.bytes.byteLength} bytes)
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedFile(null)}
                        className="inline-flex items-center min-h-[36px] font-body text-[13px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer shrink-0"
                      >
                        Clear file
                      </button>
                    </div>
                  )}
                </div>
              </details>
            </form>
          )}
        </div>
      </main>

      <div className="h-1" aria-hidden="true" />
      <RecoveryKeyQrScanner
        open={qrScannerOpen}
        onClose={() => setQrScannerOpen(false)}
        onDetected={(result) => {
          setErrorMessage(null);
          setDekInput(result.key);
          setKeyHint(
            result.extractedFromUrl
              ? 'Key extracted from Family Pass link'
              : 'Recovery Key scanned from QR code',
          );
        }}
      />
    </SunlitCanvas>
  );
}
