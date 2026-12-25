import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  toArrayBuffer,
  validateHttpUrl,
  validateMmDd,
  type RelicManifest,
} from '@quiet-monument/crypto-core';
import {
  buildAddressExplorerUrl,
  formatShortAddress,
  getActiveNetworkConfig,
} from '../config/network.js';
import { AppLink, navigateTo, useLocationSearch } from '../router.js';
import {
  formatRelicStatusLabel,
  getActiveRegistryAdapter,
  type RelicRecord,
} from '../services/chain.js';
import {
  formatKeeperProviderError,
  useKeeperSession,
} from '../services/keeperAccount.js';
import {
  createClientId,
  createEmptyDraft,
  deleteDraft,
  draftToArchiveInput,
  exportDraftZipBytes,
  getDraft,
  importDraftFromZipBytes,
  listDrafts,
  sanitizeMediaFilename,
  saveDraft,
  type DraftPhotoAsset,
  type KeeperDraft,
} from '../services/draftStore.js';
import { MonumentView } from './MonumentView.js';
import { SunlitCanvas } from './SunlitCanvas.js';

type EditorSection = 'cover' | 'stories' | 'photos' | 'links';

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function triggerFileDownload(bytes: Uint8Array, filename: string, mime: string): void {
  const blob = new Blob([toArrayBuffer(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function detectAudioDurationSec(bytes: Uint8Array, mime: string): Promise<number> {
  if (typeof document === 'undefined') {
    return 0;
  }
  const url = URL.createObjectURL(new Blob([toArrayBuffer(bytes)], { type: mime || 'audio/mpeg' }));
  try {
    return await new Promise<number>((resolve) => {
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const timer = setTimeout(() => resolve(0), 2500);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        const dur = Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0;
        resolve(dur);
      };
      audio.onerror = () => {
        clearTimeout(timer);
        resolve(0);
      };
      audio.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function KeeperWorkspace() {
  const search = useLocationSearch();
  const requestedDraftId = useMemo(() => {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return params.get('draft');
  }, [search]);

  const registry = useMemo(() => getActiveRegistryAdapter(), []);
  const networkConfig = useMemo(() => getActiveNetworkConfig(), []);
  const session = useKeeperSession();

  const [shelf, setShelf] = useState<KeeperDraft[]>([]);
  const [activeDraft, setActiveDraft] = useState<KeeperDraft | null>(null);
  const [isSwitchingChain, setIsSwitchingChain] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [onChainRelics, setOnChainRelics] = useState<RelicRecord[]>([]);
  const [selectedRemoteRelic, setSelectedRemoteRelic] = useState<RelicRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<EditorSection>('cover');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [portraitDragOver, setPortraitDragOver] = useState(false);
  const [voiceDragOver, setVoiceDragOver] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const portraitInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const photoAddInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load Family Shelf on mount or when ?draft=<id> changes
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const existing = await listDrafts();
      if (cancelled) return;

      if (existing.length === 0) {
        const fresh = await saveDraft(createEmptyDraft());
        if (cancelled) return;
        setShelf([fresh]);
        setActiveDraft(fresh);
        setLoading(false);
        return;
      }

      setShelf(existing);
      if (requestedDraftId !== null) {
        const match = existing.find((d) => d.id === requestedDraftId) ?? (await getDraft(requestedDraftId));
        if (!cancelled && match !== null) {
          setActiveDraft(match);
          setLoading(false);
          return;
        }
      }
      setActiveDraft((prev) => {
        if (prev !== null && existing.some((d) => d.id === prev.id)) {
          return prev;
        }
        return existing[0] ?? null;
      });
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [requestedDraftId]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (registry.isSandbox || !session.authenticated || session.activeAddress === null) {
      setOnChainRelics([]);
      setSelectedRemoteRelic(null);
      return;
    }
    const targetAddress = session.activeAddress;
    let cancelled = false;
    (async () => {
      try {
        const ids = await registry.getKeeperRelics(targetAddress);
        const records = await Promise.all(ids.map((id) => registry.getRelic(id)));
        if (!cancelled) {
          setOnChainRelics(records.filter((r): r is RelicRecord => r !== null));
        }
      } catch {
        if (!cancelled) {
          setOnChainRelics([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [registry, session.authenticated, session.activeAddress]);

  const remoteOnlyRelics = useMemo(() => {
    if (registry.isSandbox || onChainRelics.length === 0) {
      return [];
    }
    const localIds = new Set<number>();
    for (const item of shelf) {
      if (item.sealedMeta !== undefined) {
        localIds.add(item.sealedMeta.relicId);
      }
    }
    return onChainRelics.filter((r) => !localIds.has(r.relicId));
  }, [registry.isSandbox, onChainRelics, shelf]);

  const handleCopyKeeperAddress = async () => {
    if (session.activeAddress === null) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
        await navigator.clipboard.writeText(session.activeAddress);
      }
      setCopiedAddress(true);
      setTimeout(() => setCopiedAddress(false), 1800);
    } catch {
      setCopiedAddress(true);
      setTimeout(() => setCopiedAddress(false), 1800);
    }
  };

  const handleSwitchToBaseSepolia = async () => {
    if (isSwitchingChain) return;
    setErrorBanner(null);
    setIsSwitchingChain(true);
    try {
      await session.switchToBaseSepolia();
    } catch (err) {
      setErrorBanner(formatKeeperProviderError(err));
    } finally {
      setIsSwitchingChain(false);
    }
  };

  const persistDraftImmediate = useCallback(async (nextDraft: KeeperDraft): Promise<KeeperDraft> => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const saved = await saveDraft(nextDraft);
    const refreshed = await listDrafts();
    setShelf(refreshed);
    setActiveDraft(saved);
    return saved;
  }, []);

  const updateDraft = useCallback(
    (updater: (current: KeeperDraft) => KeeperDraft, immediate = false) => {
      setActiveDraft((prev) => {
        if (prev === null) return null;
        const next: KeeperDraft = {
          ...updater(prev),
          updatedAtIso: new Date().toISOString(),
        };
        setShelf((currentShelf) => {
          const exists = currentShelf.some((item) => item.id === next.id);
          return exists
            ? currentShelf.map((item) => (item.id === next.id ? next : item))
            : [next, ...currentShelf];
        });

        if (saveTimerRef.current !== null) {
          clearTimeout(saveTimerRef.current);
        }
        if (immediate) {
          void saveDraft(next);
        } else {
          saveTimerRef.current = setTimeout(() => {
            void saveDraft(next);
          }, 260);
        }
        return next;
      });
    },
    [],
  );

  // Blob URLs for portrait, voice preview, and photo thumbnails
  const portraitPreviewUrl = useMemo(() => {
    if (activeDraft?.portrait === null || activeDraft?.portrait === undefined) return null;
    return URL.createObjectURL(
      new Blob([toArrayBuffer(activeDraft.portrait.bytes)], { type: activeDraft.portrait.mime }),
    );
  }, [activeDraft?.portrait]);

  useEffect(() => {
    return () => {
      if (portraitPreviewUrl !== null) URL.revokeObjectURL(portraitPreviewUrl);
    };
  }, [portraitPreviewUrl]);

  const voicePreviewUrl = useMemo(() => {
    if (activeDraft?.voice === null || activeDraft?.voice === undefined) return null;
    return URL.createObjectURL(
      new Blob([toArrayBuffer(activeDraft.voice.bytes)], { type: activeDraft.voice.mime }),
    );
  }, [activeDraft?.voice]);

  useEffect(() => {
    return () => {
      if (voicePreviewUrl !== null) URL.revokeObjectURL(voicePreviewUrl);
    };
  }, [voicePreviewUrl]);

  const photoPreviewUrls = useMemo(() => {
    const map: Record<string, string> = {};
    if (activeDraft === null) return map;
    for (const photo of activeDraft.photos) {
      map[photo.path] = URL.createObjectURL(
        new Blob([toArrayBuffer(photo.bytes)], { type: photo.mime }),
      );
    }
    return map;
  }, [activeDraft?.photos]);

  useEffect(() => {
    return () => {
      for (const url of Object.values(photoPreviewUrls)) {
        URL.revokeObjectURL(url);
      }
    };
  }, [photoPreviewUrls]);

  const handleNewMonument = async () => {
    setErrorBanner(null);
    setStatusNotice(null);
    setSelectedRemoteRelic(null);
    const created = await saveDraft(createEmptyDraft());
    const refreshed = await listDrafts();
    setShelf(refreshed);
    setActiveDraft(created);
    setActiveSection('cover');
    navigateTo(`/workspace?draft=${encodeURIComponent(created.id)}`);
  };

  const handleSelectShelfItem = async (draftId: string) => {
    setErrorBanner(null);
    setStatusNotice(null);
    setSelectedRemoteRelic(null);
    const loaded = await getDraft(draftId);
    if (loaded !== null) {
      setActiveDraft(loaded);
      navigateTo(`/workspace?draft=${encodeURIComponent(loaded.id)}`);
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    setErrorBanner(null);
    await deleteDraft(draftId);
    let remaining = await listDrafts();
    if (remaining.length === 0) {
      const fresh = await saveDraft(createEmptyDraft());
      remaining = [fresh];
    }
    setShelf(remaining);
    if (activeDraft?.id === draftId) {
      const next = remaining[0]!;
      setActiveDraft(next);
      navigateTo(`/workspace?draft=${encodeURIComponent(next.id)}`);
    }
  };

  const handlePortraitFile = async (file: File | undefined) => {
    if (file === undefined || activeDraft === null) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|avif|svg)$/i.test(file.name)) {
      setErrorBanner('Please select an image file for the Main Portrait.');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const safeName = sanitizeMediaFilename(file.name, 'portrait.jpg');
    const path = `media/portrait_${safeName}`;
    setErrorBanner(null);
    updateDraft(
      (d) => ({
        ...d,
        portrait: {
          filename: file.name,
          path,
          mime: file.type || 'image/jpeg',
          bytes,
        },
      }),
      true,
    );
  };

  const handleVoiceFile = async (file: File | undefined) => {
    if (file === undefined || activeDraft === null) return;
    if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|ogg|webm|aac|flac)$/i.test(file.name)) {
      setErrorBanner('Please select an audio file for the Voice Note.');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = file.type || 'audio/mpeg';
    const durationSec = await detectAudioDurationSec(bytes, mime);
    const safeName = sanitizeMediaFilename(file.name, 'voice.mp3');
    const path = `media/voice_${safeName}`;
    setErrorBanner(null);
    updateDraft(
      (d) => ({
        ...d,
        voice: {
          filename: file.name,
          path,
          mime,
          durationSec,
          transcript: d.voice?.transcript ?? '',
          bytes,
        },
      }),
      true,
    );
  };

  const handleAddPhotoFile = async (file: File | undefined) => {
    if (file === undefined || activeDraft === null) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|avif)$/i.test(file.name)) {
      setErrorBanner('Please select an image file to add to Photos.');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = createClientId('photo');
    const safeName = sanitizeMediaFilename(file.name, 'photo.jpg');
    const path = `media/photos/${id}_${safeName}`;
    const newPhoto: DraftPhotoAsset = {
      id,
      filename: file.name,
      path,
      mime: file.type || 'image/jpeg',
      date_display: '',
      people: '',
      story: '',
      bytes,
    };
    setErrorBanner(null);
    updateDraft((d) => ({ ...d, photos: [...d.photos, newPhoto] }), true);
  };

  const handleSaveDraftLocally = async () => {
    if (activeDraft === null) return;
    setErrorBanner(null);
    try {
      const saved = await persistDraftImmediate(activeDraft);
      const { zipBytes, filename } = await exportDraftZipBytes(saved);
      triggerFileDownload(zipBytes, filename, 'application/zip');
      setStatusNotice(`Draft saved (${filename})`);
      setTimeout(() => setStatusNotice(null), 3500);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not pack .relic-draft.zip.');
    }
  };

  const handleImportDraftFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    setErrorBanner(null);
    try {
      const zipBytes = new Uint8Array(await file.arrayBuffer());
      const imported = await importDraftFromZipBytes(zipBytes);
      const refreshed = await listDrafts();
      setShelf(refreshed);
      setActiveDraft(imported);
      setActiveSection('cover');
      setStatusNotice(`Imported "${imported.fullName}" onto your Family Shelf.`);
      setTimeout(() => setStatusNotice(null), 3500);
      navigateTo(`/workspace?draft=${encodeURIComponent(imported.id)}`);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Could not open that .relic-draft.zip archive.',
      );
    }
  };

  const validateDraftForPreviewOrSeal = (draft: KeeperDraft): string | null => {
    if (draft.fullName.trim().length === 0) {
      return 'Please enter a Full Name on the Monument Cover before continuing.';
    }
    if (draft.portrait === null) {
      return 'Please upload a Main Portrait on the Monument Cover before continuing.';
    }
    if (draft.enableCalendarReminder) {
      try {
        if (draft.birthMmdd.trim().length > 0) {
          validateMmDd(draft.birthMmdd.trim(), 'Birth Month & Day');
        }
        if (draft.deathMmdd.trim().length > 0) {
          validateMmDd(draft.deathMmdd.trim(), 'Passing Month & Day');
        }
      } catch (err) {
        return err instanceof Error ? err.message : 'Invalid MM-DD calendar date.';
      }
    }
    for (let i = 0; i < draft.links.length; i += 1) {
      const link = draft.links[i]!;
      try {
        validateHttpUrl(link.url.trim(), `Link ${i + 1}`);
      } catch (err) {
        return err instanceof Error ? err.message : `Link ${i + 1} has an invalid URL.`;
      }
    }
    return null;
  };

  const handlePreviewMonument = async () => {
    if (activeDraft === null) return;
    const validationErr = validateDraftForPreviewOrSeal(activeDraft);
    if (validationErr !== null) {
      setErrorBanner(validationErr);
      return;
    }
    setErrorBanner(null);
    await persistDraftImmediate(activeDraft);
    setPreviewMode(true);
  };

  const handleProceedToSeal = async () => {
    if (activeDraft === null) return;
    const validationErr = validateDraftForPreviewOrSeal(activeDraft);
    if (validationErr !== null) {
      setErrorBanner(validationErr);
      return;
    }
    setErrorBanner(null);
    const saved = await persistDraftImmediate(activeDraft);
    navigateTo(`/seal?draft=${encodeURIComponent(saved.id)}`);
  };

  // Live MonumentView preview mode
  if (previewMode && activeDraft !== null && portraitPreviewUrl !== null) {
    const { manifest: draftManifest } = draftToArchiveInput(
      activeDraft,
      activeDraft.sealedMeta?.edition ?? 1,
    );
    const previewManifest: RelicManifest = {
      schema_version: '1.0',
      relic_meta: draftManifest.relic_meta,
      core: {
        full_name: draftManifest.core.full_name,
        birth_date_display: draftManifest.core.birth_date_display,
        death_date_display: draftManifest.core.death_date_display,
        ...(draftManifest.core.birth_mmdd !== undefined
          ? { birth_mmdd: draftManifest.core.birth_mmdd }
          : {}),
        ...(draftManifest.core.death_mmdd !== undefined
          ? { death_mmdd: draftManifest.core.death_mmdd }
          : {}),
        ...(draftManifest.core.note !== undefined ? { note: draftManifest.core.note } : {}),
        portrait: {
          ...draftManifest.core.portrait,
          sha256: '0'.repeat(64),
        },
        ...(draftManifest.core.voice !== undefined
          ? {
              voice: {
                ...draftManifest.core.voice,
                sha256: '0'.repeat(64),
              },
            }
          : {}),
      },
      ...(draftManifest.stories !== undefined ? { stories: draftManifest.stories } : {}),
      ...(draftManifest.photos !== undefined
        ? {
            photos: draftManifest.photos.map((p) => ({
              ...p,
              sha256: '0'.repeat(64),
            })),
          }
        : {}),
      ...(draftManifest.links !== undefined ? { links: draftManifest.links } : {}),
      extensions_v2: { inner_circle: [], time_capsules: [] },
    };

    const previewMediaUrls: Record<string, string> = {
      ...photoPreviewUrls,
      [activeDraft.portrait!.path]: portraitPreviewUrl,
      ...(activeDraft.voice !== null && voicePreviewUrl !== null
        ? { [activeDraft.voice.path]: voicePreviewUrl }
        : {}),
    };

    const archiveNum = activeDraft.sealedMeta
      ? String(activeDraft.sealedMeta.relicId).padStart(3, '0')
      : 'DRAFT';

    return (
      <div className="relative">
        <MonumentView
          manifest={previewManifest}
          mediaUrls={previewMediaUrls}
          deed={{
            archiveNumber: archiveNum,
            keeperDisplay: 'Family Keeper (Preview)',
            statusLabel: activeDraft.sealedMeta ? 'Sealed Preview' : 'Local Draft Preview',
            dualArchivingLabel: 'Preview before permanent sealing',
            primaryUri: activeDraft.sealedMeta?.primaryUri ?? 'Pending permanent archiving',
            mirrorUri: activeDraft.sealedMeta?.mirrorUri ?? '',
            contentHash: activeDraft.sealedMeta?.contentHash ?? (`0x${'0'.repeat(64)}` as const),
            registryRelicId: activeDraft.sealedMeta ? String(activeDraft.sealedMeta.relicId) : 'Draft',
            networkLabel: registry.networkLabel,
            ...(registry.registryAddress !== null
              ? {
                  registryAddress: registry.registryAddress,
                  registryExplorerUrl: buildAddressExplorerUrl(
                    registry.registryAddress,
                    networkConfig.explorerBaseUrl,
                  ),
                }
              : {}),
          }}
          relicId={`preview-${activeDraft.id}`}
        />
        <button
          type="button"
          aria-label="Return to Workspace"
          onClick={() => setPreviewMode(false)}
          className="fixed top-5 left-5 z-50 inline-flex items-center gap-gutter-xs bg-archival-sheet border border-archival-rule shadow-[0_6px_24px_rgba(30,29,27,0.08)] hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
        >
          ← Return to Workspace
        </button>
      </div>
    );
  }

  const activeNameLabel =
    activeDraft !== null && activeDraft.fullName.trim().length > 0
      ? activeDraft.fullName.trim()
      : 'Untitled Monument';
  const activeStageLabel =
    activeDraft?.sealedMeta !== undefined
      ? `Edition ${activeDraft.sealedMeta.edition}`
      : 'Draft';

  return (
    <SunlitCanvas className="px-gutter-lg sm:px-gutter-2xl py-gutter-lg">
      {/* 1. CALM TOP BAR */}
      <header className="relative z-10 w-full max-w-[1140px] mx-auto flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline pb-gutter-md mb-gutter-xl">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-gutter-sm text-light-on-surface-variant">
          <AppLink
            to="/"
            className="font-display text-[18px] text-light-on-surface hover:text-light-primary transition-colors mr-gutter-xs"
          >
            Quiet Monument
          </AppLink>
          <span aria-hidden="true" className="font-label text-label-sm">
            ·
          </span>
          <span className="font-label text-label-sm">
            Family Shelf ({shelf.length + remoteOnlyRelics.length})
          </span>
          <span aria-hidden="true" className="font-label text-label-sm">
            /
          </span>
          <span className="font-label text-label-sm text-light-on-surface">
            {selectedRemoteRelic !== null
              ? `Archive #${String(selectedRemoteRelic.relicId).padStart(3, '0')} · On-Chain Record`
              : `${activeNameLabel} · ${activeStageLabel}`}
          </span>
          <span className="ml-gutter-xs px-1.5 py-0.5 border border-archival-rule bg-archival-sheet rounded-sm font-label text-[10px] tracking-[0.12em] uppercase text-light-on-surface-variant">
            {registry.isSandbox ? 'LOCAL SANDBOX' : 'BASE SEPOLIA · LOCAL STORAGE'}
          </span>
        </nav>

        <div className="flex flex-wrap items-center gap-gutter-md">
          {!registry.isSandbox && session.authProvider === 'privy' && (
            <div className="flex flex-wrap items-center gap-gutter-sm">
              {!session.ready ? (
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Loading...
                </span>
              ) : !session.authenticated || session.activeAddress === null ? (
                <button
                  type="button"
                  onClick={() => session.signIn()}
                  className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 transition-colors cursor-pointer"
                >
                  Sign in as Keeper
                </button>
              ) : (
                <>
                  <div className="inline-flex items-center gap-gutter-xs bg-archival-sheet border border-archival-rule rounded-full px-gutter-md py-1">
                    <span className="font-label text-label-sm text-light-on-surface tabular-nums">
                      {formatShortAddress(session.activeAddress)}
                    </span>
                    <span className="text-light-on-surface-variant" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-label text-[10px] uppercase tracking-[0.08em] text-light-on-surface-variant">
                      {session.activeWalletType === 'embedded'
                        ? 'Embedded Account'
                        : 'External Account'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyKeeperAddress()}
                      className="ml-1 font-label text-[10px] uppercase tracking-[0.08em] text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-2 cursor-pointer"
                    >
                      {copiedAddress ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  {session.wallets.length > 1 && (
                    <select
                      aria-label="Active signing account"
                      value={session.activeAddress}
                      onChange={(e) => session.selectWallet(e.target.value as `0x${string}`)}
                      className="bg-archival-sheet border border-archival-rule rounded-sm px-2 py-1 font-label text-[11px] text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                    >
                      {session.wallets.map((w) => (
                        <option key={w.address} value={w.address}>
                          {formatShortAddress(w.address)} ·{' '}
                          {w.walletType === 'embedded' ? 'Embedded' : 'External'}
                        </option>
                      ))}
                    </select>
                  )}

                  {!session.isOnTargetChain && (
                    <button
                      type="button"
                      disabled={isSwitchingChain}
                      onClick={() => void handleSwitchToBaseSepolia()}
                      className="font-label text-label-sm text-amber-text hover:text-light-on-surface underline underline-offset-4 transition-colors cursor-pointer"
                    >
                      {isSwitchingChain ? 'Switching...' : 'Switch to Base Sepolia'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => session.connectExternalWallet()}
                    className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors cursor-pointer"
                  >
                    Use External Account
                  </button>

                  <button
                    type="button"
                    onClick={() => void session.signOut()}
                    className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors cursor-pointer"
                  >
                    Sign Out
                  </button>
                </>
              )}
            </div>
          )}
          <input
            ref={importInputRef}
            type="file"
            accept=".zip,.relic-draft.zip,application/zip"
            className="hidden"
            onChange={(e) => void handleImportDraftFile(e)}
          />
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm py-gutter-xs cursor-pointer"
          >
            Import Draft
          </button>

          <button
            type="button"
            onClick={() => void handleSaveDraftLocally()}
            className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm py-gutter-xs cursor-pointer"
          >
            {statusNotice ?? 'Save Draft Locally'}
          </button>

          <button
            type="button"
            onClick={() => void handlePreviewMonument()}
            className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
          >
            <span className="font-label text-label-lg">Preview Monument</span>
          </button>

          <button
            type="button"
            onClick={() => void handleProceedToSeal()}
            className="inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 rounded-full px-gutter-md py-gutter-xs transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
          >
            <span className="font-label text-label-lg">Proceed to Seal</span>
          </button>
        </div>
      </header>

      {/* 2-COLUMN EDITORIAL WORKSPACE */}
      <div className="relative z-10 w-full max-w-[1140px] mx-auto flex-1 flex flex-col md:flex-row items-start gap-gutter-2xl pb-gutter-2xl">
        {/* 2. LEFT NARROW RAIL (250px) */}
        <aside
          aria-label="Family shelf and sections"
          className="w-full md:w-[250px] shrink-0 flex flex-col gap-gutter-lg"
        >
          {/* FAMILY SHELF */}
          <div className="flex flex-col gap-gutter-sm">
            <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
              FAMILY SHELF
            </p>
            <ul className="flex flex-col gap-gutter-xs">
              {shelf.map((item) => {
                const isSelected = selectedRemoteRelic === null && activeDraft?.id === item.id;
                const label = item.fullName.trim().length > 0 ? item.fullName.trim() : 'Untitled Monument';
                const stage =
                  item.sealedMeta !== undefined
                    ? `Edition ${item.sealedMeta.edition}`
                    : 'Draft';
                return (
                  <li key={item.id} className="group flex items-center gap-gutter-xs">
                    <button
                      type="button"
                      onClick={() => void handleSelectShelfItem(item.id)}
                      className={`flex-1 text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer truncate ${
                        isSelected
                          ? 'bg-light-surface-container text-light-on-surface'
                          : 'text-light-on-surface-variant hover:text-light-on-surface'
                      }`}
                    >
                      {label} · {stage}
                    </button>
                    {item.sealedMeta === undefined && (
                      <button
                        type="button"
                        aria-label={`Delete draft ${label}`}
                        onClick={() => void handleDeleteDraft(item.id)}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-1.5 py-0.5 font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-opacity cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </li>
                );
              })}
              {remoteOnlyRelics.map((remote) => {
                const isSelected = selectedRemoteRelic?.relicId === remote.relicId;
                const padded = String(remote.relicId).padStart(3, '0');
                return (
                  <li key={`remote-${remote.relicId}`} className="flex items-center gap-gutter-xs">
                    <button
                      type="button"
                      onClick={() => setSelectedRemoteRelic(remote)}
                      className={`flex-1 text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer truncate ${
                        isSelected
                          ? 'bg-light-surface-container text-light-on-surface'
                          : 'text-light-on-surface-variant hover:text-light-on-surface'
                      }`}
                    >
                      Archive #{padded} · On-Chain Record (Ed. {remote.edition})
                    </button>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              onClick={() => void handleNewMonument()}
              className="self-start px-gutter-sm py-gutter-xs text-light-on-surface-variant hover:text-light-on-surface font-label text-label-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer"
            >
              + New Monument
            </button>
          </div>

          <div className="w-full border-t border-light-outline" aria-hidden="true" />

          {/* VISIBLE MONUMENT */}
          <div className="flex flex-col gap-gutter-sm">
            <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
              VISIBLE MONUMENT
            </p>
            <button
              type="button"
              onClick={() => setActiveSection('cover')}
              className={`text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer ${
                activeSection === 'cover'
                  ? 'bg-light-surface-container text-light-on-surface'
                  : 'text-light-on-surface-variant hover:text-light-on-surface'
              }`}
            >
              Monument Cover
            </button>
          </div>

          {/* HIDDEN DRAWERS (OPTIONAL) */}
          <div className="flex flex-col gap-gutter-sm">
            <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
              HIDDEN DRAWERS (OPTIONAL)
            </p>
            <ul className="flex flex-col gap-gutter-xs">
              <li>
                <button
                  type="button"
                  onClick={() => setActiveSection('stories')}
                  className={`w-full text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer ${
                    activeSection === 'stories'
                      ? 'bg-light-surface-container text-light-on-surface'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Stories ({activeDraft?.stories.length ?? 0})
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => setActiveSection('photos')}
                  className={`w-full text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer ${
                    activeSection === 'photos'
                      ? 'bg-light-surface-container text-light-on-surface'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Photos ({activeDraft?.photos.length ?? 0})
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => setActiveSection('links')}
                  className={`w-full text-left px-gutter-sm py-gutter-xs rounded-sm font-body text-body-md transition-colors cursor-pointer ${
                    activeSection === 'links'
                      ? 'bg-light-surface-container text-light-on-surface'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Links ({activeDraft?.links.length ?? 0})
                </button>
              </li>
            </ul>
          </div>
        </aside>

        {/* 3. MAIN RIGHT FORM AREA (max-width 640px) */}
        <main className="w-full max-w-2xl flex flex-col">
          {!registry.isSandbox && session.authProvider === 'missing-config' && (
            <div
              role="status"
              className="mb-gutter-lg px-gutter-md py-gutter-sm bg-archival-sheet border border-archival-rule rounded-sm font-body text-[14px] text-light-on-surface-variant text-pretty"
            >
              Keeper sign-in requires <code className="font-label">VITE_PRIVY_APP_ID</code> in{' '}
              <code className="font-label">apps/web/.env</code>. Local draft editing and archive
              backups remain available.
            </div>
          )}

          {errorBanner !== null && (
            <div
              role="alert"
              className="mb-gutter-lg px-gutter-md py-gutter-sm bg-[#FBF5EC] border border-amber-stroke rounded-sm font-body text-[14px] text-[#6B3B12]"
            >
              {errorBanner}
            </div>
          )}

          {loading || (activeDraft === null && selectedRemoteRelic === null) ? (
            <p className="font-body text-body-md text-light-on-surface-variant">
              Opening Family Shelf...
            </p>
          ) : selectedRemoteRelic !== null ? (
            <section
              aria-label="On-chain archive record"
              className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
            >
              <div className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm uppercase text-amber-text">
                  ON-CHAIN REGISTRY RECORD · {formatRelicStatusLabel(selectedRemoteRelic.status).toUpperCase()}
                </span>
                <h1 className="font-display text-display-lg-mobile text-light-on-surface">
                  Archive #{String(selectedRemoteRelic.relicId).padStart(3, '0')} · Edition{' '}
                  {selectedRemoteRelic.edition}
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                  This Ownership Deed is recorded under your Keeper account on Base Sepolia, while
                  its local draft files are not stored in this browser yet. Import a saved{' '}
                  <code className="font-label">.relic-draft.zip</code> backup to edit and publish
                  future editions here.
                </p>
              </div>

              <dl className="border-t border-archival-rule pt-gutter-md flex flex-col gap-gutter-sm">
                <div>
                  <dt className="font-label text-label-sm uppercase text-light-on-surface-variant">
                    PRIMARY ARCHIVE POINTER
                  </dt>
                  <dd className="font-label text-label-lg text-light-on-surface break-all">
                    {selectedRemoteRelic.primaryUri}
                  </dd>
                </div>
                <div>
                  <dt className="font-label text-label-sm uppercase text-light-on-surface-variant">
                    MIRROR ARCHIVE POINTER
                  </dt>
                  <dd className="font-label text-label-lg text-light-on-surface break-all">
                    {selectedRemoteRelic.mirrorUri || 'Pending mirror'}
                  </dd>
                </div>
                <div>
                  <dt className="font-label text-label-sm uppercase text-light-on-surface-variant">
                    REGISTRY RECORD
                  </dt>
                  <dd className="font-label text-label-lg text-light-on-surface break-all">
                    {registry.registryAddress !== null ? (
                      <a
                        href={buildAddressExplorerUrl(
                          registry.registryAddress,
                          networkConfig.explorerBaseUrl,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-4 hover:text-light-primary transition-colors"
                      >
                        Base Sepolia · {formatShortAddress(registry.registryAddress)} ↗
                      </a>
                    ) : (
                      registry.networkLabel
                    )}
                  </dd>
                </div>
              </dl>

              <div className="border-t border-archival-rule pt-gutter-md flex flex-wrap items-center gap-gutter-md">
                <AppLink
                  to={`/r/${selectedRemoteRelic.relicId}`}
                  className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors"
                >
                  Open Monument Page
                </AppLink>
                <button
                  type="button"
                  onClick={() => setSelectedRemoteRelic(null)}
                  className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors cursor-pointer"
                >
                  Return to Local Draft
                </button>
              </div>
            </section>
          ) : activeDraft !== null && (
            <>
              {/* SECTION 1: MONUMENT COVER */}
              {activeSection === 'cover' && (
                <div>
                  <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-xs">
                    Monument Cover
                  </h1>
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty mb-gutter-xl">
                    This is the single calm screen visitors see. Fill in at your own pace — any
                    language is supported for your entries, and empty optional fields remain
                    hidden.
                  </p>

                  <form className="flex flex-col gap-gutter-lg" onSubmit={(e) => e.preventDefault()}>
                    {/* Full Name */}
                    <div className="flex flex-col gap-gutter-xs">
                      <label
                        htmlFor="field-fullname"
                        className="font-label text-label-sm uppercase text-light-on-surface-variant"
                      >
                        Full Name
                      </label>
                      <input
                        id="field-fullname"
                        type="text"
                        value={activeDraft.fullName}
                        placeholder="e.g. Ivan Petrovich Sokolov or Иван Петрович Соколов"
                        onChange={(e) =>
                          updateDraft((d) => ({ ...d, fullName: e.target.value }))
                        }
                        className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-headline text-body-lg text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                      />
                    </div>

                    {/* Born & Passed + .ics toggle */}
                    <div className="flex flex-col gap-gutter-sm">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                        <div className="flex flex-col gap-gutter-xs">
                          <label
                            htmlFor="field-born"
                            className="font-label text-label-sm uppercase text-light-on-surface-variant"
                          >
                            Born
                          </label>
                          <input
                            id="field-born"
                            type="text"
                            value={activeDraft.birthDateDisplay}
                            placeholder="1941 or May 14, 1941"
                            onChange={(e) =>
                              updateDraft((d) => ({ ...d, birthDateDisplay: e.target.value }))
                            }
                            className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                          />
                        </div>

                        <div className="flex flex-col gap-gutter-xs">
                          <label
                            htmlFor="field-passed"
                            className="font-label text-label-sm uppercase text-light-on-surface-variant"
                          >
                            Passed
                          </label>
                          <input
                            id="field-passed"
                            type="text"
                            value={activeDraft.deathDateDisplay}
                            placeholder="2018 or November 3, 2018"
                            onChange={(e) =>
                              updateDraft((d) => ({ ...d, deathDateDisplay: e.target.value }))
                            }
                            className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                          />
                        </div>
                      </div>

                      <label className="inline-flex items-center gap-gutter-sm cursor-pointer self-start mt-gutter-xs">
                        <input
                          type="checkbox"
                          checked={activeDraft.enableCalendarReminder}
                          onChange={(e) =>
                            updateDraft(
                              (d) => ({ ...d, enableCalendarReminder: e.target.checked }),
                              true,
                            )
                          }
                          className="rounded-sm border-light-outline text-light-primary focus:ring-sage"
                        />
                        <span className="font-body text-body-md text-light-on-surface-variant">
                          Add exact month &amp; day for calendar reminder (.ics)
                        </span>
                      </label>

                      {activeDraft.enableCalendarReminder && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md pt-gutter-xs">
                          <div className="flex flex-col gap-gutter-xs">
                            <label
                              htmlFor="field-birth-mmdd"
                              className="font-label text-label-sm uppercase text-light-on-surface-variant"
                            >
                              Birth Month &amp; Day (MM-DD)
                            </label>
                            <input
                              id="field-birth-mmdd"
                              type="text"
                              value={activeDraft.birthMmdd}
                              placeholder="05-14"
                              onChange={(e) =>
                                updateDraft((d) => ({ ...d, birthMmdd: e.target.value }))
                              }
                              className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                            />
                          </div>

                          <div className="flex flex-col gap-gutter-xs">
                            <label
                              htmlFor="field-death-mmdd"
                              className="font-label text-label-sm uppercase text-light-on-surface-variant"
                            >
                              Passing Month &amp; Day (MM-DD)
                            </label>
                            <input
                              id="field-death-mmdd"
                              type="text"
                              value={activeDraft.deathMmdd}
                              placeholder="11-03"
                              onChange={(e) =>
                                updateDraft((d) => ({ ...d, deathMmdd: e.target.value }))
                              }
                              className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* One-line Remembrance Note */}
                    <div className="flex flex-col gap-gutter-xs">
                      <label
                        htmlFor="field-note"
                        className="font-label text-label-sm uppercase text-light-on-surface-variant"
                      >
                        One-line Remembrance Note (optional)
                      </label>
                      <input
                        id="field-note"
                        type="text"
                        value={activeDraft.note}
                        placeholder="He knew how to listen to the sea and fix any watch."
                        onChange={(e) => updateDraft((d) => ({ ...d, note: e.target.value }))}
                        className="bg-archival-sheet border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                      />
                    </div>

                    {/* Main Portrait Dropzone */}
                    <div className="flex flex-col gap-gutter-xs">
                      <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                        Main Portrait
                      </span>
                      <input
                        ref={portraitInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void handlePortraitFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />

                      <div
                        onDragOver={(e: DragEvent) => {
                          e.preventDefault();
                          setPortraitDragOver(true);
                        }}
                        onDragLeave={() => setPortraitDragOver(false)}
                        onDrop={(e: DragEvent) => {
                          e.preventDefault();
                          setPortraitDragOver(false);
                          void handlePortraitFile(e.dataTransfer.files?.[0]);
                        }}
                        className={`bg-archival-sheet border rounded-sm p-gutter-md flex items-center justify-between gap-gutter-md transition-colors ${
                          portraitDragOver ? 'border-amber-glow' : 'border-archival-rule'
                        }`}
                      >
                        {activeDraft.portrait !== null && portraitPreviewUrl !== null ? (
                          <>
                            <div className="flex items-center gap-gutter-md min-w-0">
                              <div className="w-16 h-20 overflow-hidden rounded-sm border border-light-outline bg-cotton-inset shrink-0">
                                <img
                                  src={portraitPreviewUrl}
                                  alt="Uploaded portrait preview"
                                  className="w-full h-full object-cover object-top"
                                />
                              </div>
                              <div className="flex flex-col gap-gutter-xs min-w-0">
                                <span className="font-body text-body-md text-light-on-surface truncate">
                                  {activeDraft.portrait.filename} (
                                  {formatByteSize(activeDraft.portrait.bytes.byteLength)})
                                </span>
                                <span className="font-label text-label-sm text-light-on-surface-variant">
                                  Original file preserved without compression
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => portraitInputRef.current?.click()}
                              className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0 cursor-pointer"
                            >
                              Replace
                            </button>
                          </>
                        ) : (
                          <>
                            <div className="flex flex-col gap-gutter-xs">
                              <span className="font-body text-body-md text-light-on-surface">
                                Drop a portrait photograph here, or choose a file
                              </span>
                              <span className="font-label text-label-sm text-light-on-surface-variant">
                                Original file preserved without compression
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => portraitInputRef.current?.click()}
                              className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0 cursor-pointer"
                            >
                              Select Image
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Voice Note Dropzone */}
                    <div className="flex flex-col gap-gutter-xs">
                      <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                        Voice Note (optional, 15–90 sec)
                      </span>
                      <input
                        ref={voiceInputRef}
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => {
                          void handleVoiceFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />

                      <div
                        onDragOver={(e: DragEvent) => {
                          e.preventDefault();
                          setVoiceDragOver(true);
                        }}
                        onDragLeave={() => setVoiceDragOver(false)}
                        onDrop={(e: DragEvent) => {
                          e.preventDefault();
                          setVoiceDragOver(false);
                          void handleVoiceFile(e.dataTransfer.files?.[0]);
                        }}
                        className={`bg-archival-sheet border border-dashed rounded-sm p-gutter-lg flex flex-col gap-gutter-md transition-colors ${
                          voiceDragOver ? 'border-amber-glow' : 'border-archival-rule'
                        }`}
                      >
                        {activeDraft.voice !== null && voicePreviewUrl !== null ? (
                          <>
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
                              <div className="flex flex-col gap-gutter-xs min-w-0">
                                <span className="font-body text-body-md text-light-on-surface truncate">
                                  {activeDraft.voice.filename} ·{' '}
                                  {formatDuration(activeDraft.voice.durationSec)} (
                                  {formatByteSize(activeDraft.voice.bytes.byteLength)})
                                </span>
                                <span className="font-label text-label-sm text-light-on-surface-variant">
                                  Original audio preserved without compression
                                </span>
                              </div>
                              <div className="flex items-center gap-gutter-sm shrink-0">
                                <button
                                  type="button"
                                  onClick={() => voiceInputRef.current?.click()}
                                  className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors cursor-pointer"
                                >
                                  Replace
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateDraft((d) => ({ ...d, voice: null }), true)
                                  }
                                  className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface px-2 py-1 cursor-pointer"
                                >
                                  Remove
                                </button>
                              </div>
                            </div>
                            <audio controls preload="metadata" src={voicePreviewUrl} className="w-full h-9" />
                            <div className="flex flex-col gap-gutter-xs">
                              <label
                                htmlFor="field-voice-transcript"
                                className="font-label text-label-sm uppercase text-light-on-surface-variant"
                              >
                                Transcript (optional)
                              </label>
                              <textarea
                                id="field-voice-transcript"
                                rows={2}
                                value={activeDraft.voice.transcript}
                                placeholder="Written words spoken in the recording..."
                                onChange={(e) =>
                                  updateDraft((d) =>
                                    d.voice === null
                                      ? d
                                      : {
                                          ...d,
                                          voice: { ...d.voice, transcript: e.target.value },
                                        },
                                  )
                                }
                                className="bg-cotton border border-archival-rule w-full rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage focus:border-sage"
                              />
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-gutter-md">
                            <div className="flex flex-col gap-gutter-xs">
                              <span className="font-body text-body-md text-light-on-surface">
                                Drop an audio clip here, or choose a file
                              </span>
                              <span className="font-body text-body-md text-light-on-surface-variant">
                                Even a brief voice clip from an old video or message is priceless.
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => voiceInputRef.current?.click()}
                              className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0 cursor-pointer"
                            >
                              Select Audio
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </form>
                </div>
              )}

              {/* SECTION 2: STORIES */}
              {activeSection === 'stories' && (
                <div className="flex flex-col gap-gutter-lg">
                  <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                    <div>
                      <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-xs">
                        Stories
                      </h1>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Chapters kept quietly in the right-hand sheet. If empty, Stories stays
                        hidden.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft(
                          (d) => ({
                            ...d,
                            stories: [
                              ...d.stories,
                              {
                                id: createClientId('story'),
                                period_display: '',
                                title: '',
                                text: '',
                              },
                            ],
                          }),
                          true,
                        )
                      }
                      className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors cursor-pointer"
                    >
                      + Add Story
                    </button>
                  </div>

                  {activeDraft.stories.length === 0 ? (
                    <div className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg font-body text-body-md text-light-on-surface-variant">
                      No chapters added yet. Click &ldquo;+ Add Story&rdquo; to preserve a memory
                      or family anecdote.
                    </div>
                  ) : (
                    activeDraft.stories.map((story, idx) => (
                      <article
                        key={story.id}
                        className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
                      >
                        <div className="flex items-center justify-between gap-gutter-md">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            CHAPTER {idx + 1}
                          </span>
                          <div className="flex items-center gap-gutter-sm">
                            {idx > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft((d) => {
                                    const copy = [...d.stories];
                                    const prevItem = copy[idx - 1];
                                    const curItem = copy[idx];
                                    if (prevItem !== undefined && curItem !== undefined) {
                                      copy[idx - 1] = curItem;
                                      copy[idx] = prevItem;
                                    }
                                    return { ...d, stories: copy };
                                  }, true)
                                }
                                className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
                              >
                                Move Up
                              </button>
                            )}
                            {idx < activeDraft.stories.length - 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft((d) => {
                                    const copy = [...d.stories];
                                    const nextItem = copy[idx + 1];
                                    const curItem = copy[idx];
                                    if (nextItem !== undefined && curItem !== undefined) {
                                      copy[idx + 1] = curItem;
                                      copy[idx] = nextItem;
                                    }
                                    return { ...d, stories: copy };
                                  }, true)
                                }
                                className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
                              >
                                Move Down
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                updateDraft(
                                  (d) => ({
                                    ...d,
                                    stories: d.stories.filter((s) => s.id !== story.id),
                                  }),
                                  true,
                                )
                              }
                              className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                          <label className="flex flex-col gap-gutter-xs">
                            <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                              Period
                            </span>
                            <input
                              type="text"
                              value={story.period_display}
                              placeholder="Late 1960s"
                              onChange={(e) =>
                                updateDraft((d) => ({
                                  ...d,
                                  stories: d.stories.map((s) =>
                                    s.id === story.id
                                      ? { ...s, period_display: e.target.value }
                                      : s,
                                  ),
                                }))
                              }
                              className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                            />
                          </label>

                          <label className="flex flex-col gap-gutter-xs">
                            <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                              Chapter Title
                            </span>
                            <input
                              type="text"
                              value={story.title}
                              placeholder="First Expedition to the North"
                              onChange={(e) =>
                                updateDraft((d) => ({
                                  ...d,
                                  stories: d.stories.map((s) =>
                                    s.id === story.id ? { ...s, title: e.target.value } : s,
                                  ),
                                }))
                              }
                              className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-headline text-body-lg text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                            />
                          </label>
                        </div>

                        <label className="flex flex-col gap-gutter-xs">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            Story Text
                          </span>
                          <textarea
                            rows={4}
                            value={story.text}
                            placeholder="Write the memory in any language..."
                            onChange={(e) =>
                              updateDraft((d) => ({
                                ...d,
                                stories: d.stories.map((s) =>
                                  s.id === story.id ? { ...s, text: e.target.value } : s,
                                ),
                              }))
                            }
                            className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-headline editorial-prose text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                          />
                        </label>
                      </article>
                    ))
                  )}
                </div>
              )}

              {/* SECTION 3: PHOTOS */}
              {activeSection === 'photos' && (
                <div className="flex flex-col gap-gutter-lg">
                  <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                    <div>
                      <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-xs">
                        Photos
                      </h1>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Every photograph is preserved untouched in its original resolution without
                        re-compression.
                      </p>
                    </div>
                    <input
                      ref={photoAddInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        void handleAddPhotoFile(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => photoAddInputRef.current?.click()}
                      className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors cursor-pointer"
                    >
                      + Add Photograph
                    </button>
                  </div>

                  {activeDraft.photos.length === 0 ? (
                    <div className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg font-body text-body-md text-light-on-surface-variant">
                      No photographs added yet. Click &ldquo;+ Add Photograph&rdquo; to attach
                      family frames.
                    </div>
                  ) : (
                    activeDraft.photos.map((photo, idx) => (
                      <article
                        key={photo.id}
                        className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
                      >
                        <div className="flex items-center justify-between gap-gutter-md">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            PLATE {idx + 1} · {photo.filename} ({formatByteSize(photo.bytes.byteLength)})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft(
                                (d) => ({
                                  ...d,
                                  photos: d.photos.filter((p) => p.id !== photo.id),
                                }),
                                true,
                              )
                            }
                            className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>

                        {photoPreviewUrls[photo.path] !== undefined && (
                          <img
                            src={photoPreviewUrls[photo.path]}
                            alt={photo.people || photo.filename}
                            className="w-full max-h-60 object-contain rounded-sm border border-light-outline bg-cotton-inset"
                          />
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                          <label className="flex flex-col gap-gutter-xs">
                            <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                              Date
                            </span>
                            <input
                              type="text"
                              value={photo.date_display}
                              placeholder="Autumn 1978"
                              onChange={(e) =>
                                updateDraft((d) => ({
                                  ...d,
                                  photos: d.photos.map((p) =>
                                    p.id === photo.id
                                      ? { ...p, date_display: e.target.value }
                                      : p,
                                  ),
                                }))
                              }
                              className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                            />
                          </label>

                          <label className="flex flex-col gap-gutter-xs">
                            <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                              People &amp; Place
                            </span>
                            <input
                              type="text"
                              value={photo.people}
                              placeholder="Northern Pier"
                              onChange={(e) =>
                                updateDraft((d) => ({
                                  ...d,
                                  photos: d.photos.map((p) =>
                                    p.id === photo.id ? { ...p, people: e.target.value } : p,
                                  ),
                                }))
                              }
                              className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                            />
                          </label>
                        </div>

                        <label className="flex flex-col gap-gutter-xs">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            Story Behind This Frame
                          </span>
                          <textarea
                            rows={2}
                            value={photo.story}
                            placeholder="What happened when this frame was taken..."
                            onChange={(e) =>
                              updateDraft((d) => ({
                                ...d,
                                photos: d.photos.map((p) =>
                                  p.id === photo.id ? { ...p, story: e.target.value } : p,
                                ),
                              }))
                            }
                            className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                          />
                        </label>
                      </article>
                    ))
                  )}
                </div>
              )}

              {/* SECTION 4: LINKS */}
              {activeSection === 'links' && (
                <div className="flex flex-col gap-gutter-lg">
                  <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                    <div>
                      <h1 className="font-display text-display-lg-mobile text-light-on-surface mb-gutter-xs">
                        Links
                      </h1>
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        External family records or archives using http:// or https:// addresses.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateDraft(
                          (d) => ({
                            ...d,
                            links: [
                              ...d.links,
                              { id: createClientId('link'), label: '', url: 'https://' },
                            ],
                          }),
                          true,
                        )
                      }
                      className="border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors cursor-pointer"
                    >
                      + Add Link
                    </button>
                  </div>

                  {activeDraft.links.length === 0 ? (
                    <div className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg font-body text-body-md text-light-on-surface-variant">
                      No external links added yet.
                    </div>
                  ) : (
                    activeDraft.links.map((link, idx) => (
                      <article
                        key={link.id}
                        className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
                      >
                        <div className="flex items-center justify-between gap-gutter-md">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            LINK {idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft(
                                (d) => ({
                                  ...d,
                                  links: d.links.filter((l) => l.id !== link.id),
                                }),
                                true,
                              )
                            }
                            className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface cursor-pointer"
                          >
                            Remove
                          </button>
                        </div>

                        <label className="flex flex-col gap-gutter-xs">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            Label
                          </span>
                          <input
                            type="text"
                            value={link.label}
                            placeholder="Family Photo Archive"
                            onChange={(e) =>
                              updateDraft((d) => ({
                                ...d,
                                links: d.links.map((l) =>
                                  l.id === link.id ? { ...l, label: e.target.value } : l,
                                ),
                              }))
                            }
                            className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-body text-body-md text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                          />
                        </label>

                        <label className="flex flex-col gap-gutter-xs">
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            URL (https:// or http://)
                          </span>
                          <input
                            type="url"
                            value={link.url}
                            placeholder="https://archive.example.org/family-record"
                            onChange={(e) =>
                              updateDraft((d) => ({
                                ...d,
                                links: d.links.map((l) =>
                                  l.id === link.id ? { ...l, url: e.target.value } : l,
                                ),
                              }))
                            }
                            className="bg-cotton border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                          />
                        </label>
                      </article>
                    ))
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </SunlitCanvas>
  );
}
