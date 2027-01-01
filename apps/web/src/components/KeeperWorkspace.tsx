import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  Base58Error,
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  toArrayBuffer,
  validateHttpUrl,
  validateMmDd,
  type RelicManifest,
} from '@quiet-monument/crypto-core';
import {
  ZEROG_GALILEO_FAUCET_URL,
  buildAddressExplorerUrl,
  buildZeroGExplorerTxUrl,
  formatShortAddress,
  getActiveNetworkConfig,
} from '../config/network.js';
import { AppLink, navigateTo, useLocationSearch } from '../router.js';
import {
  RELIC_STATUS_REVOKED,
  ZERO_ADDRESS,
  formatRelicStatusLabel,
  getActiveRegistryAdapter,
  type InheritanceClaimRecord,
  type RelicRecord,
} from '../services/chain.js';
import {
  clampStructuredMonthDay,
  normalizeValidMmDd,
  suggestMonthDayFromText,
  validateStructuredMonthDay,
} from '../services/calendarIcs.js';
import {
  extractRecoveryKeyInput,
  stripInvisibleKeyChars,
} from '../services/fragmentKey.js';
import {
  InsufficientZeroGBalanceError,
  ZeroGMirrorError,
  extractZeroGTechnicalDetail,
  getActiveZeroGStorage,
  isLocalSandboxZeroGMirrorUri,
  isRealZeroGMirrorUri,
} from '../services/storage0g.js';
import { getActiveArweaveStorage } from '../services/storageArweave.js';
import {
  KeeperChainSwitchError,
  extractKeeperTechnicalDetail,
  formatKeeperProviderError,
  useKeeperSession,
  type Eip1193Provider,
} from '../services/keeperAccount.js';
import {
  clearSessionFamilyPassKey,
  restoreEditableDraftFromNetwork,
  syncZeroGMirrorForRelic,
  type ZeroGMirrorSyncStage,
} from '../services/sealingService.js';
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
import { MobileBottomSheet } from './MobileBottomSheet.js';
import { MonumentView } from './MonumentView.js';
import { RecoveryKeyQrScanner, ScanQrButton } from './RecoveryKeyQrScanner.js';
import {
  AcceptKeepershipOfferCard,
  EntrustedSuccessorCard,
  PendingInheritanceClaimBanner,
  StewardshipSuccessionPanel,
} from './StewardshipPanel.js';
import { SunlitCanvas } from './SunlitCanvas.js';
import { TestnetBanner } from './TestnetBanner.js';

export type EditorSection = 'cover' | 'stories' | 'photos' | 'links';

const NOTE_SOFT_LIMIT = 120;

const CALENDAR_MONTH_OPTIONS = [
  { value: '01', label: 'January' },
  { value: '02', label: 'February' },
  { value: '03', label: 'March' },
  { value: '04', label: 'April' },
  { value: '05', label: 'May' },
  { value: '06', label: 'June' },
  { value: '07', label: 'July' },
  { value: '08', label: 'August' },
  { value: '09', label: 'September' },
  { value: '10', label: 'October' },
  { value: '11', label: 'November' },
  { value: '12', label: 'December' },
] as const;

/**
 * Hides the 1-line Monument Cover intro once the Keeper has entered a name.
 */
export function shouldShowCoverIntro(fullName: string): boolean {
  return fullName.trim().length === 0;
}

export interface MobileSectionTabDescriptor {
  id: EditorSection;
  label: string;
  count: number;
  isReady?: boolean;
}

/**
 * Builds the non-linear mobile underlined section tabs with readiness and item counts.
 */
export function buildMobileSectionTabs(
  draft: Pick<KeeperDraft, 'fullName' | 'portrait' | 'stories' | 'photos' | 'links'> | null,
): MobileSectionTabDescriptor[] {
  const coverReady =
    draft !== null && draft.fullName.trim().length > 0 && draft.portrait !== null;
  const storiesCount = draft?.stories.length ?? 0;
  const photosCount = draft?.photos.length ?? 0;
  const linksCount = draft?.links.length ?? 0;

  return [
    { id: 'cover', label: 'Cover', count: 0, isReady: coverReady },
    { id: 'stories', label: `Stories (${storiesCount})`, count: storiesCount },
    { id: 'photos', label: `Photos (${photosCount})`, count: photosCount },
    { id: 'links', label: `Links (${linksCount})`, count: linksCount },
  ];
}

export function parseMmDdParts(mmdd: string): { month: string; day: string } {
  const trimmed = mmdd.trim();
  if (trimmed.length === 0) {
    return { month: '', day: '' };
  }
  const dashIndex = trimmed.indexOf('-');
  if (dashIndex === -1) {
    return { month: '', day: trimmed.replace(/\D/g, '').slice(0, 2) };
  }
  const rawMonth = trimmed.slice(0, dashIndex).replace(/\D/g, '').slice(0, 2);
  const rawDay = trimmed.slice(dashIndex + 1).replace(/\D/g, '').slice(0, 2);
  return { month: rawMonth, day: rawDay };
}

export function combineMmDdParts(month: string, day: string, padDay = false): string {
  const cleanMonth = month.replace(/\D/g, '').slice(0, 2);
  let cleanDay = day.replace(/\D/g, '').slice(0, 2);
  if (padDay && cleanDay.length === 1 && cleanDay !== '0') {
    cleanDay = `0${cleanDay}`;
  }
  if (cleanMonth.length === 0 && cleanDay.length === 0) {
    return '';
  }
  return `${cleanMonth}-${cleanDay}`;
}

export interface DraftAndAccountSheetProps {
  open: boolean;
  onClose: () => void;
  autosaveLabel: string;
  needsAttention: boolean;
  accountContent: ReactNode;
  onExportBackup: () => void;
  onImportBackup: () => void;
  onNewMonument: () => void;
}

/**
 * Mobile `Draft & Account` bottom sheet.
 * Deliberately omits a duplicate header subtitle so save status appears once inside the status card.
 */
export function DraftAndAccountSheet({
  open,
  onClose,
  autosaveLabel,
  needsAttention,
  accountContent,
  onExportBackup,
  onImportBackup,
  onNewMonument,
}: DraftAndAccountSheetProps) {
  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      title="Draft & Account"
      bodyClassName="px-4 py-4"
    >
      <div className="flex flex-col gap-5">
        {/* Save status card (single location for exact timestamp) */}
        <div className="rounded-[14px] bg-[#F5F0E6] border border-[#D9D0BE] px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                needsAttention ? 'bg-[#C47A3B]' : 'bg-[#5B704E]'
              }`}
            />
            <span
              aria-live="polite"
              className="font-body text-[0.875rem] text-[#1C1A17] tabular-nums truncate"
            >
              {autosaveLabel}
            </span>
          </div>
          <AppLink
            to="/"
            className="font-body text-[0.8125rem] font-medium text-[#7A4E2D] hover:underline shrink-0"
          >
            Home
          </AppLink>
        </div>

        {/* Keeper Account */}
        <div className="rounded-[14px] bg-[#FBF9F4] border border-[#D9D0BE] p-4 flex flex-col gap-3 shadow-[var(--shadow-card)]">
          <span className="font-body text-[0.8125rem] font-semibold text-[#5A5247]">
            Keeper Account
          </span>
          {accountContent}
        </div>

        {/* Draft Actions */}
        <div className="rounded-[14px] bg-[#FBF9F4] border border-[#D9D0BE] p-4 flex flex-col gap-2.5 shadow-[var(--shadow-card)]">
          <span className="font-body text-[0.8125rem] font-semibold text-[#5A5247]">
            Draft Backup
          </span>
          <button
            type="button"
            onClick={onExportBackup}
            className="qm-btn-secondary w-full rounded-[10px] px-4 justify-start cursor-pointer"
          >
            Export Backup (.relic-draft.zip)
          </button>
          <button
            type="button"
            onClick={onImportBackup}
            className="qm-btn-secondary w-full rounded-[10px] px-4 justify-start cursor-pointer"
          >
            Import Backup (.relic-draft.zip)
          </button>
          <button
            type="button"
            onClick={onNewMonument}
            className="qm-btn-ghost w-full rounded-[10px] px-4 justify-start text-[#7A4E2D] font-medium cursor-pointer"
          >
            + New Monument
          </button>
        </div>
      </div>
    </MobileBottomSheet>
  );
}

export function MobileSectionTabs({
  tabs,
  activeSection,
  onSelectSection,
}: {
  tabs: MobileSectionTabDescriptor[];
  activeSection: EditorSection;
  onSelectSection: (section: EditorSection) => void;
}) {
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeSection),
  );
  const indicatorWidthPct = tabs.length > 0 ? 100 / tabs.length : 25;

  return (
    <nav
      aria-label="Monument sections mobile"
      className="md:hidden relative z-10 w-full bg-[#FBF9F4] border-b border-[#D9D0BE] px-1.5"
    >
      <div role="tablist" className="relative grid grid-cols-4">
        {tabs.map((tab) => {
          const isActive = tab.id === activeSection;
          return (
            <button
              key={`mobile-sec-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelectSection(tab.id)}
              className={`min-h-[44px] px-1 py-2.5 flex items-center justify-center gap-1 font-body text-[0.8125rem] tabular-nums transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#7A4E2D] ${
                isActive
                  ? 'text-[#1C1A17] font-semibold'
                  : 'text-[#5A5247] font-normal hover:text-[#1C1A17]'
              }`}
            >
              <span className="truncate">{tab.label}</span>
              {tab.id === 'cover' && tab.isReady === true && (
                <span
                  aria-label="Cover ready"
                  className="w-1.5 h-1.5 rounded-full bg-[#5B704E] shrink-0"
                />
              )}
            </button>
          );
        })}

        <span
          aria-hidden="true"
          className="qm-tab-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] bg-[#7A4E2D] rounded-full"
          style={{
            width: `${indicatorWidthPct}%`,
            transform: `translateX(${activeIndex * 100}%)`,
          }}
        />
      </div>
    </nav>
  );
}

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

function formatSavedTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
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

function MirrorSpinner() {
  return (
    <svg
      className="w-4 h-4 shrink-0 animate-spin text-[#7A4E2D]"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="2"
        strokeOpacity="0.25"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function sanitizeMirrorSubstatus(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (/\b(nft|mint|gas|wallet|blockchain|hash|token|seed phrase|tx|txseq)\b/i.test(trimmed)) {
    return 'Confirming backup copy on 0G Storage...';
  }
  return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
}

function formatRestoreKeyError(err: unknown): string {
  if (err instanceof Base58Error) {
    return 'The Family Pass key is not formatted correctly. Please check all characters from your passport or link.';
  }
  if (err instanceof ContentHashMismatchError) {
    return 'Archive integrity verification failed against the Ownership Deed checksum.';
  }
  if (err instanceof ContainerFormatError) {
    return 'The stored file does not appear to be a valid Quiet Monument archive.';
  }
  if (err instanceof DecryptionError) {
    return 'Unable to decrypt this monument. The Family Pass key may not match this archive.';
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return 'Could not restore this draft right now. Please check your Family Pass key and try again.';
}

function WarningIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0 mt-0.5 text-[#8A2C17]"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M8 2.2L14 13H2L8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M8 6.2V9.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11.4" r="0.8" fill="currentColor" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5L6.5 11.5L12.5 4.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronDownIcon({ open = false }: { open?: boolean }) {
  return (
    <svg
      className={`w-4 h-4 shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4 6L8 10L12 6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FieldError({ id, message }: { id?: string; message?: string }) {
  if (message === undefined || message.length === 0) {
    return null;
  }
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-[13px] leading-snug text-[#8A2C17]">
      <WarningIcon />
      <span>{message}</span>
    </p>
  );
}

export function KeeperWorkspace() {
  const search = useLocationSearch();
  const requestedDraftId = useMemo(() => {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return params.get('draft');
  }, [search]);

  const registry = useMemo(() => getActiveRegistryAdapter(), []);
  const networkConfig = useMemo(() => getActiveNetworkConfig(), []);
  const arweaveStorage = useMemo(() => getActiveArweaveStorage(networkConfig), [networkConfig]);
  const zeroGStorage = useMemo(() => getActiveZeroGStorage(networkConfig), [networkConfig]);
  const session = useKeeperSession();

  const [shelf, setShelf] = useState<KeeperDraft[]>([]);
  const [activeDraft, setActiveDraft] = useState<KeeperDraft | null>(null);
  const [isSwitchingChain, setIsSwitchingChain] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [onChainRelics, setOnChainRelics] = useState<RelicRecord[]>([]);
  const [guardianRelics, setGuardianRelics] = useState<RelicRecord[]>([]);
  const [claimsByRelicId, setClaimsByRelicId] = useState<Record<number, InheritanceClaimRecord>>(
    {},
  );
  const [onChainError, setOnChainError] = useState<string | null>(null);
  const [onChainTechnicalDetail, setOnChainTechnicalDetail] = useState<string | null>(null);
  const [onChainReloadNonce, setOnChainReloadNonce] = useState(0);
  const [selectedRemoteRelic, setSelectedRemoteRelic] = useState<RelicRecord | null>(null);
  const [selectedGuardianRelic, setSelectedGuardianRelic] = useState<RelicRecord | null>(null);
  const [acceptOfferOpen, setAcceptOfferOpen] = useState(false);
  const [pendingKeeperByRelicId, setPendingKeeperByRelicId] = useState<
    Record<number, `0x${string}`>
  >({});
  const [bannerCancellingId, setBannerCancellingId] = useState<number | null>(null);
  const [bannerCancelError, setBannerCancelError] = useState<string | null>(null);
  const [bannerCancelTechnical, setBannerCancelTechnical] = useState<string | null>(null);
  const [isSyncingRemoteMirror, setIsSyncingRemoteMirror] = useState(false);
  const [remoteMirrorStage, setRemoteMirrorStage] = useState<ZeroGMirrorSyncStage | null>(null);
  const [remoteMirrorSubstatus, setRemoteMirrorSubstatus] = useState<string | null>(null);
  const [remoteMirrorError, setRemoteMirrorError] = useState<string | null>(null);
  const [remoteMirrorFailedStage, setRemoteMirrorFailedStage] =
    useState<ZeroGMirrorSyncStage | null>(null);
  const [remoteMirrorTechnicalDetail, setRemoteMirrorTechnicalDetail] = useState<string | null>(
    null,
  );
  const [remoteNeedsZeroGFaucet, setRemoteNeedsZeroGFaucet] = useState(false);
  const [remoteZeroGTxHashes, setRemoteZeroGTxHashes] = useState<Record<number, string>>({});
  const [restorePanelOpen, setRestorePanelOpen] = useState(false);
  const [restoreKeyInput, setRestoreKeyInput] = useState('');
  const [restoreKeyHint, setRestoreKeyHint] = useState<string | null>(null);
  const [restoreQrOpen, setRestoreQrOpen] = useState(false);
  const [isRestoringDraft, setIsRestoringDraft] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeSection, setActiveSection] = useState<EditorSection>('cover');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [lastSavedIso, setLastSavedIso] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [previewMode, setPreviewMode] = useState(false);
  const [portraitDragOver, setPortraitDragOver] = useState(false);
  const [voiceDragOver, setVoiceDragOver] = useState(false);
  const [draftMenuOpen, setDraftMenuOpen] = useState(false);
  const [keeperMenuOpen, setKeeperMenuOpen] = useState(false);
  const [mobileShelfOpen, setMobileShelfOpen] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [hasPendingSave, setHasPendingSave] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const portraitInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const photoAddInputRef = useRef<HTMLInputElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftMenuRef = useRef<HTMLDivElement | null>(null);
  const keeperMenuRef = useRef<HTMLDivElement | null>(null);
  const switchToZeroGChainRef = useRef(session.switchToZeroGChain);
  switchToZeroGChainRef.current = session.switchToZeroGChain;
  const switchToRegistryChainRef = useRef(session.switchToRegistryChain);
  switchToRegistryChainRef.current = session.switchToRegistryChain;
  const getEip1193ProviderRef = useRef(session.getEip1193Provider);
  getEip1193ProviderRef.current = session.getEip1193Provider;
  const activeAddressRef = useRef(session.activeAddress);
  activeAddressRef.current = session.activeAddress;

  // Reset transient remote mirror / restore panel state when switching on-chain shelf items.
  useEffect(() => {
    setRemoteMirrorError(null);
    setRemoteMirrorFailedStage(null);
    setRemoteMirrorTechnicalDetail(null);
    setRemoteMirrorSubstatus(null);
    setRemoteNeedsZeroGFaucet(false);
    setRestorePanelOpen(false);
    setRestoreKeyInput('');
    setRestoreError(null);
  }, [selectedRemoteRelic?.relicId]);

  // Close desktop top-bar dropdowns on outside click or Escape
  useEffect(() => {
    if (!draftMenuOpen && !keeperMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (draftMenuOpen && draftMenuRef.current !== null && !draftMenuRef.current.contains(target)) {
        setDraftMenuOpen(false);
      }
      if (keeperMenuOpen && keeperMenuRef.current !== null && !keeperMenuRef.current.contains(target)) {
        setKeeperMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDraftMenuOpen(false);
        setKeeperMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [draftMenuOpen, keeperMenuOpen]);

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
        setLastSavedIso(fresh.updatedAtIso);
        setLoading(false);
        return;
      }

      setShelf(existing);
      if (requestedDraftId !== null) {
        const match = existing.find((d) => d.id === requestedDraftId) ?? (await getDraft(requestedDraftId));
        if (!cancelled && match !== null) {
          setActiveDraft(match);
          setLastSavedIso(match.updatedAtIso);
          setLoading(false);
          return;
        }
      }
      setActiveDraft((prev) => {
        const next =
          prev !== null && existing.some((d) => d.id === prev.id)
            ? prev
            : (existing[0] ?? null);
        if (next !== null) {
          setLastSavedIso(next.updatedAtIso);
        }
        return next;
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

  const reloadOnChainShelf = useCallback(async () => {
    setOnChainReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (registry.isSandbox || !session.authenticated || session.activeAddress === null) {
      setOnChainRelics([]);
      setGuardianRelics([]);
      setClaimsByRelicId({});
      setOnChainError(null);
      setOnChainTechnicalDetail(null);
      setSelectedRemoteRelic(null);
      setSelectedGuardianRelic(null);
      setAcceptOfferOpen(false);
      return;
    }
    const targetAddress = session.activeAddress;
    let cancelled = false;
    (async () => {
      try {
        setOnChainError(null);
        setOnChainTechnicalDetail(null);
        const [keeperIds, guardianIds] = await Promise.all([
          registry.getKeeperRelics(targetAddress),
          registry.getGuardianRelics(targetAddress),
        ]);
        const [keeperRecords, guardianRecords] = await Promise.all([
          registry.getRelics(keeperIds),
          registry.getRelics(guardianIds),
        ]);
        const validKeeper = keeperRecords.filter(
          (r): r is RelicRecord => r !== null && r.status !== RELIC_STATUS_REVOKED,
        );
        const validGuardian = guardianRecords.filter(
          (r): r is RelicRecord => r !== null && r.status !== RELIC_STATUS_REVOKED,
        );

        const uniqueIds = Array.from(
          new Set([...validKeeper.map((r) => r.relicId), ...validGuardian.map((r) => r.relicId)]),
        );
        const fetchedClaims = uniqueIds.length > 0 ? await registry.getClaims(uniqueIds) : [];
        const claimMap: Record<number, InheritanceClaimRecord> = {};
        for (const claim of fetchedClaims) {
          if (claim !== null && claim.active) {
            claimMap[claim.relicId] = claim;
          }
        }

        if (!cancelled) {
          setOnChainRelics(validKeeper);
          setGuardianRelics(validGuardian);
          setClaimsByRelicId(claimMap);
          setSelectedRemoteRelic((prev) =>
            prev === null ? null : (validKeeper.find((r) => r.relicId === prev.relicId) ?? null),
          );
          setSelectedGuardianRelic((prev) =>
            prev === null ? null : (validGuardian.find((r) => r.relicId === prev.relicId) ?? null),
          );
        }
      } catch (err) {
        if (!cancelled) {
          setOnChainError('Could not load your on-chain records right now.');
          setOnChainTechnicalDetail(extractKeeperTechnicalDetail(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [registry, session.authenticated, session.activeAddress, onChainReloadNonce]);

  const focusedOwnedRelicId = useMemo(() => {
    if (selectedRemoteRelic !== null) {
      return selectedRemoteRelic.relicId;
    }
    if (selectedGuardianRelic !== null || acceptOfferOpen) {
      return null;
    }
    return activeDraft?.sealedMeta?.relicId ?? null;
  }, [selectedRemoteRelic, selectedGuardianRelic, acceptOfferOpen, activeDraft?.sealedMeta?.relicId]);

  useEffect(() => {
    if (registry.isSandbox || focusedOwnedRelicId === null) {
      return;
    }
    const targetId = focusedOwnedRelicId;
    let cancelled = false;
    (async () => {
      try {
        const pending = await registry.getPendingKeeper(targetId);
        if (!cancelled) {
          setPendingKeeperByRelicId((prev) => ({ ...prev, [targetId]: pending }));
        }
      } catch {
        // Keep previous cached pending offer on transient RPC failure.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [registry, focusedOwnedRelicId, onChainReloadNonce]);

  const activeDraftOnChainRecord = useMemo(() => {
    const relicId = activeDraft?.sealedMeta?.relicId;
    if (relicId === undefined) return null;
    return onChainRelics.find((r) => r.relicId === relicId) ?? null;
  }, [activeDraft?.sealedMeta?.relicId, onChainRelics]);

  const getStewardshipSigner = useCallback(async () => {
    const account = activeAddressRef.current;
    if (account === null) {
      throw new Error('Please sign in as Keeper before updating this monument.');
    }
    if (!session.isOnTargetChain && !registry.isSandbox) {
      const switched = await switchToRegistryChainRef.current();
      if (switched !== undefined) {
        return { account, provider: switched };
      }
    }
    return { account, provider: await getEip1193ProviderRef.current() };
  }, [registry.isSandbox, session.isOnTargetChain]);

  const handleCancelBannerClaim = async (relicId: number) => {
    if (bannerCancellingId !== null) return;
    setBannerCancelError(null);
    setBannerCancelTechnical(null);
    setBannerCancellingId(relicId);
    try {
      const signer = await getStewardshipSigner();
      await registry.cancelInheritance(relicId, signer);
      await reloadOnChainShelf();
    } catch (err) {
      setBannerCancelError(formatKeeperProviderError(err, networkConfig.chainName));
      setBannerCancelTechnical(extractKeeperTechnicalDetail(err));
    } finally {
      setBannerCancellingId(null);
    }
  };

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

  const clearFieldError = useCallback((key: string) => {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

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
      await session.switchToRegistryChain();
    } catch (err) {
      setErrorBanner(formatKeeperProviderError(err, networkConfig.chainName));
    } finally {
      setIsSwitchingChain(false);
    }
  };

  const handleSyncRemoteZeroGMirror = async () => {
    const targetRelic = selectedRemoteRelic;
    if (targetRelic === null || isSyncingRemoteMirror) {
      return;
    }
    if (!session.ready || !session.authenticated || session.activeAddress === null) {
      setRemoteMirrorError('Please sign in as Keeper before adding the 0G backup mirror.');
      return;
    }

    setRemoteMirrorError(null);
    setRemoteMirrorFailedStage(null);
    setRemoteMirrorTechnicalDetail(null);
    setRemoteMirrorSubstatus(null);
    setRemoteNeedsZeroGFaucet(false);
    setIsSyncingRemoteMirror(true);
    let latestStage: ZeroGMirrorSyncStage = 'fetching-archive';
    setRemoteMirrorStage(latestStage);

    try {
      const activeWalletOption = session.wallets.find(
        (w) => w.address.toLowerCase() === session.activeAddress?.toLowerCase(),
      );
      const walletHint =
        activeWalletOption?.walletClientType ?? session.activeWalletType ?? undefined;

      const synced = await syncZeroGMirrorForRelic({
        relicId: targetRelic.relicId,
        primaryUri: targetRelic.primaryUri,
        expectedContentHash: targetRelic.contentHash,
        switchToZeroG: () => switchToZeroGChainRef.current(),
        switchToBase: () => switchToRegistryChainRef.current(),
        getSigner: async (verifiedProvider?: Eip1193Provider) => {
          const account = activeAddressRef.current;
          if (account === null) {
            throw new Error('Please sign in as Keeper before adding the 0G backup mirror.');
          }
          return {
            account,
            provider: verifiedProvider ?? (await getEip1193ProviderRef.current()),
          };
        },
        ...(walletHint !== undefined ? { walletHint } : {}),
        adapters: {
          arweave: arweaveStorage,
          zerog: zeroGStorage,
          chain: registry,
        },
        onProgress: (stage, substatus) => {
          latestStage = stage;
          setRemoteMirrorStage(stage);
          if (substatus !== undefined) {
            setRemoteMirrorSubstatus(substatus);
          } else if (stage !== 'uploading-0g' && stage !== 'resuming-0g') {
            setRemoteMirrorSubstatus(null);
          }
        },
      });

      if (synced.zeroGTxHash !== undefined) {
        const txHash = synced.zeroGTxHash;
        setRemoteZeroGTxHashes((prev) => ({ ...prev, [targetRelic.relicId]: txHash }));
      }

      let refreshedRecord = synced.record;
      try {
        const latestOnChain = await registry.getRelic(targetRelic.relicId);
        if (latestOnChain !== null) {
          refreshedRecord = latestOnChain;
        }
      } catch {
        // Keep the confirmed write record when follow-up read RPC is temporarily unavailable.
      }

      setOnChainRelics((prev) =>
        prev.map((item) => (item.relicId === refreshedRecord.relicId ? refreshedRecord : item)),
      );
      setSelectedRemoteRelic((prev) =>
        prev !== null && prev.relicId === refreshedRecord.relicId ? refreshedRecord : prev,
      );
    } catch (err) {
      const failedStage =
        (err as { mirrorStage?: ZeroGMirrorSyncStage } | null)?.mirrorStage ?? latestStage;
      const technicalDetail = extractZeroGTechnicalDetail(err);
      setRemoteMirrorFailedStage(failedStage);
      setRemoteMirrorTechnicalDetail(technicalDetail);
      console.error('[Quiet Monument · 0G Mirror]', { stage: failedStage, error: err });

      const zeroGLabel = networkConfig.zeroGMode === 'mainnet' ? '0G Mainnet' : '0G Galileo';
      if (err instanceof InsufficientZeroGBalanceError) {
        setRemoteNeedsZeroGFaucet(err.zeroGMode === 'galileo');
        setRemoteMirrorError(err.message);
      } else if (err instanceof KeeperChainSwitchError) {
        if (err.expectedChainId === networkConfig.zeroGChainId) {
          setRemoteMirrorError(
            `Could not switch your account to ${zeroGLabel} to finish the backup copy. Your primary monument remains safely sealed.`,
          );
        } else {
          setRemoteMirrorError(
            `Could not return your account to ${networkConfig.chainName} to record the backup pointer. Your primary monument remains safely sealed.`,
          );
        }
      } else if (err instanceof ZeroGMirrorError) {
        setRemoteMirrorError(err.message);
      } else if (
        technicalDetail !== null &&
        /network changed|NETWORK_ERROR|eth_chainId/i.test(technicalDetail)
      ) {
        setRemoteMirrorError(
          `Could not switch your account to ${zeroGLabel} to finish the backup copy. Your primary monument remains safely sealed.`,
        );
      } else {
        setRemoteMirrorError(formatKeeperProviderError(err));
      }
    } finally {
      setIsSyncingRemoteMirror(false);
      setRemoteMirrorStage(null);
      setRemoteMirrorSubstatus(null);
    }
  };

  const remoteMirrorButtonLabel = (() => {
    if (!isSyncingRemoteMirror) {
      return 'Add 0G Backup Mirror';
    }
    switch (remoteMirrorStage) {
      case 'fetching-archive':
        return 'Preparing verified archive...';
      case 'switching-0g':
        return networkConfig.zeroGMode === 'mainnet'
          ? 'Switching account to 0G Mainnet...'
          : 'Switching account to 0G Galileo...';
      case 'uploading-0g':
        return 'Uploading backup copy to 0G Storage...';
      case 'resuming-0g':
        return 'Resuming backup upload (no extra 0G fee needed)...';
      case 'switching-base':
        return `Returning to ${networkConfig.chainName}...`;
      case 'updating-registry':
        return 'Recording mirror pointer in Deed...';
      default:
        return 'Adding 0G Backup Mirror...';
    }
  })();

  const handleRestoreRemoteDraft = async (event: FormEvent) => {
    event.preventDefault();
    const targetRelic = selectedRemoteRelic;
    if (targetRelic === null || isRestoringDraft) {
      return;
    }

    setRestoreError(null);
    setIsRestoringDraft(true);
    try {
      const mirrorTxHash = remoteZeroGTxHashes[targetRelic.relicId];
      const { draft: restored } = await restoreEditableDraftFromNetwork({
        relicId: targetRelic.relicId,
        recoveryKeyInput: restoreKeyInput,
        adapters: {
          arweave: arweaveStorage,
          zerog: zeroGStorage,
          chain: registry,
        },
        ...(mirrorTxHash !== undefined ? { mirrorTxHash } : {}),
      });

      setRestoreKeyInput('');
      setRestoreKeyHint(null);
      setRestorePanelOpen(false);
      const refreshedShelf = await listDrafts();
      setShelf(refreshedShelf);
      setSelectedRemoteRelic(null);
      setActiveDraft(restored);
      setLastSavedIso(restored.updatedAtIso);
      setActiveSection('cover');
      setStatusNotice(
        `Restored "${restored.fullName}" (Edition ${restored.sealedMeta?.edition ?? 1})`,
      );
      setTimeout(() => setStatusNotice(null), 4500);
      navigateTo(`/workspace?draft=${encodeURIComponent(restored.id)}`);
    } catch (err) {
      setRestoreError(formatRestoreKeyError(err));
    } finally {
      setIsRestoringDraft(false);
    }
  };

  const persistDraftImmediate = useCallback(async (nextDraft: KeeperDraft): Promise<KeeperDraft> => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const saved = await saveDraft(nextDraft);
    setHasPendingSave(false);
    setLastSavedIso(saved.updatedAtIso);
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
        setHasPendingSave(true);
        if (immediate) {
          void saveDraft(next).then((saved) => {
            setHasPendingSave(false);
            setLastSavedIso(saved.updatedAtIso);
          });
        } else {
          saveTimerRef.current = setTimeout(() => {
            void saveDraft(next).then((saved) => {
              setHasPendingSave(false);
              setLastSavedIso(saved.updatedAtIso);
            });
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

  const liveMobilePreview = useMemo(() => {
    if (activeDraft === null) {
      return null;
    }
    const birthDisplay = activeDraft.birthDateDisplay.trim();
    const deathDisplay = activeDraft.deathDateDisplay.trim();
    const validBirthMmDd = activeDraft.enableCalendarReminder
      ? normalizeValidMmDd(activeDraft.birthMmdd)
      : null;
    const validDeathMmDd = activeDraft.enableCalendarReminder
      ? normalizeValidMmDd(activeDraft.deathMmdd)
      : null;
    const manifest: RelicManifest = {
      schema_version: '1.0',
      relic_meta: {
        edition: activeDraft.sealedMeta?.edition ?? 1,
        created_at_iso: activeDraft.updatedAtIso,
        language: activeDraft.language,
      },
      core: {
        full_name:
          activeDraft.fullName.trim().length > 0
            ? activeDraft.fullName.trim()
            : 'Untitled monument',
        birth_date_display: birthDisplay.length > 0 ? birthDisplay : 'Born',
        death_date_display: deathDisplay.length > 0 ? deathDisplay : 'Passed',
        ...(validBirthMmDd !== null ? { birth_mmdd: validBirthMmDd } : {}),
        ...(validDeathMmDd !== null ? { death_mmdd: validDeathMmDd } : {}),
        ...(activeDraft.note.trim().length > 0 ? { note: activeDraft.note.trim() } : {}),
        portrait: {
          original_path: activeDraft.portrait?.path ?? 'media/portrait_placeholder',
          mime: activeDraft.portrait?.mime ?? 'image/jpeg',
          sha256: '0'.repeat(64),
        },
        ...(activeDraft.voice !== null
          ? {
              voice: {
                original_path: activeDraft.voice.path,
                duration_sec: activeDraft.voice.durationSec,
                ...(activeDraft.voice.transcript.trim().length > 0
                  ? { transcript: activeDraft.voice.transcript.trim() }
                  : {}),
                mime: activeDraft.voice.mime,
                sha256: '0'.repeat(64),
              },
            }
          : {}),
      },
      ...(activeDraft.stories.length > 0
        ? {
            stories: activeDraft.stories.map((s) => ({
              id: s.id,
              period_display: s.period_display.trim() || 'Chapter',
              title: s.title.trim() || 'Untitled story',
              text: s.text.trim(),
            })),
          }
        : {}),
      ...(activeDraft.photos.length > 0
        ? {
            photos: activeDraft.photos.map((p) => ({
              id: p.id,
              date_display: p.date_display.trim(),
              people: p.people.trim(),
              story: p.story.trim(),
              original_path: p.path,
              mime: p.mime,
              sha256: '0'.repeat(64),
            })),
          }
        : {}),
      ...(activeDraft.links.length > 0
        ? {
            links: activeDraft.links.map((l) => ({
              id: l.id,
              label: l.label.trim() || l.url.trim() || 'Link',
              url: l.url.trim(),
            })),
          }
        : {}),
      extensions_v2: { inner_circle: [], time_capsules: [] },
    };

    const mediaUrls: Record<string, string> = {
      ...photoPreviewUrls,
      ...(activeDraft.portrait !== null && portraitPreviewUrl !== null
        ? { [activeDraft.portrait.path]: portraitPreviewUrl }
        : {}),
      ...(activeDraft.voice !== null && voicePreviewUrl !== null
        ? { [activeDraft.voice.path]: voicePreviewUrl }
        : {}),
    };

    const archiveNumber = activeDraft.sealedMeta
      ? String(activeDraft.sealedMeta.relicId).padStart(3, '0')
      : 'DRAFT';

    return {
      manifest,
      mediaUrls,
      deed: {
        archiveNumber,
        keeperDisplay: 'Family Keeper (Preview)',
        statusLabel: activeDraft.sealedMeta ? 'Sealed Preview' : 'Local Draft Preview',
        dualArchivingLabel: 'Preview before permanent sealing',
        primaryUri: activeDraft.sealedMeta?.primaryUri ?? 'Pending permanent archiving',
        mirrorUri: activeDraft.sealedMeta?.mirrorUri ?? '',
        contentHash: activeDraft.sealedMeta?.contentHash ?? (`0x${'0'.repeat(64)}` as const),
        registryRelicId: activeDraft.sealedMeta
          ? String(activeDraft.sealedMeta.relicId)
          : 'Draft',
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
      },
      relicId: `live-preview-${activeDraft.id}`,
    };
  }, [
    activeDraft,
    networkConfig.explorerBaseUrl,
    photoPreviewUrls,
    portraitPreviewUrl,
    registry.networkLabel,
    registry.registryAddress,
    voicePreviewUrl,
  ]);

  const handleNewMonument = async () => {
    setDraftMenuOpen(false);
    setMobileShelfOpen(false);
    setMobileAccountOpen(false);
    setErrorBanner(null);
    setFieldErrors({});
    setStatusNotice(null);
    setSelectedRemoteRelic(null);
    setSelectedGuardianRelic(null);
    setAcceptOfferOpen(false);
    const created = await saveDraft(createEmptyDraft());
    setLastSavedIso(created.updatedAtIso);
    const refreshed = await listDrafts();
    setShelf(refreshed);
    setActiveDraft(created);
    setActiveSection('cover');
    navigateTo(`/workspace?draft=${encodeURIComponent(created.id)}`);
  };

  const handleSelectShelfItem = async (draftId: string) => {
    setMobileShelfOpen(false);
    setErrorBanner(null);
    setFieldErrors({});
    setStatusNotice(null);
    setSelectedRemoteRelic(null);
    setSelectedGuardianRelic(null);
    setAcceptOfferOpen(false);
    const loaded = await getDraft(draftId);
    if (loaded !== null) {
      setActiveDraft(loaded);
      setLastSavedIso(loaded.updatedAtIso);
      navigateTo(`/workspace?draft=${encodeURIComponent(loaded.id)}`);
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    setErrorBanner(null);
    setFieldErrors({});
    clearSessionFamilyPassKey(draftId);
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
      setLastSavedIso(next.updatedAtIso);
      navigateTo(`/workspace?draft=${encodeURIComponent(next.id)}`);
    }
  };

  const handlePortraitFile = async (file: File | undefined) => {
    if (file === undefined || activeDraft === null) return;
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|avif|svg)$/i.test(file.name)) {
      setFieldErrors((prev) => ({
        ...prev,
        portrait: 'Please select an image file (JPG, PNG, or WebP) for the Main Portrait.',
      }));
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const safeName = sanitizeMediaFilename(file.name, 'portrait.jpg');
    const path = `media/portrait_${safeName}`;
    setErrorBanner(null);
    clearFieldError('portrait');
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
    setDraftMenuOpen(false);
    setMobileAccountOpen(false);
    if (activeDraft === null) return;
    setErrorBanner(null);
    try {
      const saved = await persistDraftImmediate(activeDraft);
      const { zipBytes, filename } = await exportDraftZipBytes(saved);
      triggerFileDownload(zipBytes, filename, 'application/zip');
      setStatusNotice(`Backup exported (${filename})`);
      setTimeout(() => setStatusNotice(null), 4000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not pack .relic-draft.zip.');
    }
  };

  const handleImportDraftFile = async (event: ChangeEvent<HTMLInputElement>) => {
    setDraftMenuOpen(false);
    setMobileAccountOpen(false);
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    setErrorBanner(null);
    setFieldErrors({});
    try {
      const zipBytes = new Uint8Array(await file.arrayBuffer());
      const imported = await importDraftFromZipBytes(zipBytes);
      const refreshed = await listDrafts();
      setShelf(refreshed);
      setActiveDraft(imported);
      setLastSavedIso(imported.updatedAtIso);
      setActiveSection('cover');
      setStatusNotice(`Imported "${imported.fullName}"`);
      setTimeout(() => setStatusNotice(null), 4000);
      navigateTo(`/workspace?draft=${encodeURIComponent(imported.id)}`);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Could not open that .relic-draft.zip archive.',
      );
    }
  };

  const validateDraftForPreviewOrSeal = (draft: KeeperDraft): {
    summary: string | null;
    errors: Record<string, string>;
    targetSection: EditorSection | null;
  } => {
    const errors: Record<string, string> = {};
    let targetSection: EditorSection | null = null;

    if (draft.fullName.trim().length === 0) {
      errors.fullName = 'Please enter a full name for the monument cover.';
      targetSection ??= 'cover';
    }
    if (draft.portrait === null) {
      errors.portrait = 'Please upload a main portrait photograph.';
      targetSection ??= 'cover';
    }
    if (draft.enableCalendarReminder) {
      const birthParts = parseMmDdParts(draft.birthMmdd);
      const birthCheck = validateStructuredMonthDay(birthParts.month, birthParts.day);
      if (birthCheck.status === 'incomplete' || birthCheck.status === 'invalid') {
        errors.birthMmdd = birthCheck.message;
        targetSection ??= 'cover';
      } else if (birthCheck.status === 'valid') {
        try {
          validateMmDd(birthCheck.mmdd, 'Birth anniversary');
        } catch (err) {
          errors.birthMmdd =
            err instanceof Error ? err.message : 'Select a valid birth month and day.';
          targetSection ??= 'cover';
        }
      }

      const deathParts = parseMmDdParts(draft.deathMmdd);
      const deathCheck = validateStructuredMonthDay(deathParts.month, deathParts.day);
      if (deathCheck.status === 'incomplete' || deathCheck.status === 'invalid') {
        errors.deathMmdd = deathCheck.message;
        targetSection ??= 'cover';
      } else if (deathCheck.status === 'valid') {
        try {
          validateMmDd(deathCheck.mmdd, 'Passing remembrance');
        } catch (err) {
          errors.deathMmdd =
            err instanceof Error ? err.message : 'Select a valid passing month and day.';
          targetSection ??= 'cover';
        }
      }
    }
    for (let i = 0; i < draft.links.length; i += 1) {
      const link = draft.links[i]!;
      try {
        validateHttpUrl(link.url.trim(), `Link ${i + 1}`);
      } catch (err) {
        errors[`link:${link.id}`] =
          err instanceof Error ? err.message : 'Enter a valid https:// or http:// URL.';
        targetSection ??= 'links';
      }
    }

    const firstMessage = Object.values(errors)[0] ?? null;
    return { summary: firstMessage, errors, targetSection };
  };

  const handlePreviewMonument = async () => {
    if (activeDraft === null) return;
    const { summary, errors, targetSection } = validateDraftForPreviewOrSeal(activeDraft);
    setFieldErrors(errors);
    if (summary !== null) {
      setErrorBanner(summary);
      if (targetSection !== null) setActiveSection(targetSection);
      return;
    }
    setErrorBanner(null);
    await persistDraftImmediate(activeDraft);
    setPreviewMode(true);
  };

  const handleProceedToSeal = async () => {
    if (activeDraft === null) return;
    const { summary, errors, targetSection } = validateDraftForPreviewOrSeal(activeDraft);
    setFieldErrors(errors);
    if (summary !== null) {
      setErrorBanner(summary);
      if (targetSection !== null) setActiveSection(targetSection);
      return;
    }
    setErrorBanner(null);
    const saved = await persistDraftImmediate(activeDraft);
    navigateTo(`/seal?draft=${encodeURIComponent(saved.id)}`);
  };

  // Live full-screen MonumentView preview mode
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
        onReturnToWorkspace={() => setPreviewMode(false)}
      />
    );
  }

  const coverReady =
    activeDraft !== null &&
    activeDraft.fullName.trim().length > 0 &&
    activeDraft.portrait !== null;
  const savedTimeLabel = lastSavedIso !== null ? formatSavedTime(lastSavedIso) : '';
  const autosaveLabel =
    statusNotice ??
    (savedTimeLabel.length > 0
      ? `Saved on this device · ${savedTimeLabel}`
      : 'Saved on this device');

  const previewDatesLabel = (() => {
    if (activeDraft === null) return '';
    const born = activeDraft.birthDateDisplay.trim();
    const passed = activeDraft.deathDateDisplay.trim();
    if (born.length > 0 && passed.length > 0) return `${born} — ${passed}`;
    return born || passed;
  })();

  const previewDrawerLinks = (() => {
    if (activeDraft === null) return ['Ownership Deed'];
    const labels: string[] = [];
    if (activeDraft.stories.length > 0) labels.push('Stories');
    if (activeDraft.photos.length > 0) labels.push('Photos');
    if (activeDraft.links.length > 0) labels.push('Links');
    labels.push('Ownership Deed');
    return labels;
  })();

  const totalMonumentsCount = shelf.length + remoteOnlyRelics.length;
  const anyActiveClaim = Object.values(claimsByRelicId).some((c) => c.active);
  const mobileActiveTitle = acceptOfferOpen
    ? 'Accept Keepership Offer'
    : selectedGuardianRelic !== null
      ? `Successor · Archive #${String(selectedGuardianRelic.relicId).padStart(3, '0')}`
      : selectedRemoteRelic !== null
        ? `Archive #${String(selectedRemoteRelic.relicId).padStart(3, '0')}`
        : activeDraft !== null && activeDraft.fullName.trim().length > 0
          ? activeDraft.fullName.trim()
          : 'Untitled monument';

  const sectionItems = [
    {
      id: 'cover' as const,
      label: 'Cover & Voice',
      isCover: true,
      count: 0,
    },
    {
      id: 'stories' as const,
      label: 'Stories',
      isCover: false,
      count: activeDraft?.stories.length ?? 0,
    },
    {
      id: 'photos' as const,
      label: 'Photos',
      isCover: false,
      count: activeDraft?.photos.length ?? 0,
    },
    {
      id: 'links' as const,
      label: 'Links',
      isCover: false,
      count: activeDraft?.links.length ?? 0,
    },
  ];

  const mobileSectionTabs = buildMobileSectionTabs(activeDraft);

  const isEditingLocalDraft =
    activeDraft !== null &&
    selectedRemoteRelic === null &&
    selectedGuardianRelic === null &&
    !acceptOfferOpen;

  const mobileNeedsAttention =
    hasPendingSave ||
    (!registry.isSandbox && session.authenticated && !session.isOnTargetChain);

  const renderShelfSwitcherContents = () => (
    <>
      {/* Layer 1: Monuments (Family Shelf switcher) */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="font-body text-[0.8125rem] font-semibold text-[#5A5247]">
            Monuments
          </span>
          <span className="font-body text-[0.8125rem] text-[#5A5247] tabular-nums">
            {totalMonumentsCount}
          </span>
        </div>

        <ul className="flex flex-col gap-2">
          {shelf.map((item) => {
            const isSelected =
              !acceptOfferOpen &&
              selectedGuardianRelic === null &&
              selectedRemoteRelic === null &&
              activeDraft?.id === item.id;
            const displayName =
              item.fullName.trim().length > 0 ? item.fullName.trim() : 'Untitled monument';
            const hasRealMirror =
              networkConfig.zeroGMode === 'sandbox'
                ? (item.sealedMeta?.mirrorUri.trim().length ?? 0) > 0
                : isRealZeroGMirrorUri(item.sealedMeta?.mirrorUri);
            const hasActiveClaim =
              item.sealedMeta !== undefined &&
              claimsByRelicId[item.sealedMeta.relicId]?.active === true;
            const stage =
              item.sealedMeta !== undefined
                ? `Edition ${item.sealedMeta.edition} · ${
                    hasRealMirror ? 'Primary + Mirror' : 'Primary only'
                  }`
                : 'Draft';
            const dates =
              item.birthDateDisplay.trim() || item.deathDateDisplay.trim()
                ? `${item.birthDateDisplay.trim()}${item.birthDateDisplay.trim() && item.deathDateDisplay.trim() ? ' — ' : ''}${item.deathDateDisplay.trim()}`
                : '';
            const subtitle = dates.length > 0 ? `${dates} · ${stage}` : stage;

            return (
              <li key={item.id} className="group relative flex items-stretch">
                <button
                  type="button"
                  onClick={() => void handleSelectShelfItem(item.id)}
                  className={`w-full text-left rounded-[14px] px-3.5 py-2.5 pr-10 border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] ${
                    isSelected
                      ? 'bg-[#FBF9F4] border-[#8C8272] shadow-[0_1px_3px_rgba(28,26,23,0.06)]'
                      : 'bg-transparent border-transparent hover:bg-[#E5DEC9]/55'
                  }`}
                >
                  <span className="block font-body text-[0.9375rem] font-medium text-[#1C1A17] leading-snug line-clamp-2 break-words">
                    {displayName}
                  </span>
                  <span className="block font-body text-[0.8125rem] text-[#5A5247] mt-0.5 truncate">
                    {subtitle}
                  </span>
                  {hasActiveClaim && (
                    <span className="inline-block mt-1.5 text-[0.75rem] font-medium px-2 py-0.5 rounded-full bg-[#FFF1C2] text-[#5C4400] border border-[#D4B45A]">
                      Claim active
                    </span>
                  )}
                </button>
                {item.sealedMeta === undefined && (
                  <button
                    type="button"
                    aria-label={`Delete draft ${displayName}`}
                    onClick={() => void handleDeleteDraft(item.id)}
                    className="absolute top-2 right-2 w-8 h-8 flex items-center justify-center rounded-[10px] text-[#5A5247] hover:text-[#8A2C17] hover:bg-[#FDF2EE] opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
                  >
                    <span aria-hidden="true" className="text-lg leading-none">
                      ×
                    </span>
                  </button>
                )}
              </li>
            );
          })}

          {remoteOnlyRelics.map((remote) => {
            const isSelected =
              !acceptOfferOpen &&
              selectedGuardianRelic === null &&
              selectedRemoteRelic?.relicId === remote.relicId;
            const padded = String(remote.relicId).padStart(3, '0');
            const hasActiveClaim = claimsByRelicId[remote.relicId]?.active === true;
            return (
              <li key={`remote-${remote.relicId}`}>
                <button
                  type="button"
                  onClick={() => {
                    setMobileShelfOpen(false);
                    setAcceptOfferOpen(false);
                    setSelectedGuardianRelic(null);
                    setSelectedRemoteRelic(remote);
                  }}
                  className={`w-full text-left rounded-[14px] px-3.5 py-2.5 border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] ${
                    isSelected
                      ? 'bg-[#FBF9F4] border-[#8C8272] shadow-[0_1px_3px_rgba(28,26,23,0.06)]'
                      : 'bg-transparent border-transparent hover:bg-[#E5DEC9]/55'
                  }`}
                >
                  <span className="block font-body text-[0.9375rem] font-medium text-[#1C1A17] leading-snug">
                    Archive #{padded}
                  </span>
                  <span className="block font-body text-[0.8125rem] text-[#5A5247] mt-0.5">
                    On-chain record · Edition {remote.edition} ·{' '}
                    {(
                      networkConfig.zeroGMode === 'sandbox'
                        ? remote.mirrorUri.trim().length > 0
                        : isRealZeroGMirrorUri(remote.mirrorUri)
                    )
                      ? 'Primary + Mirror'
                      : 'Primary only'}
                  </span>
                  {hasActiveClaim && (
                    <span className="inline-block mt-1.5 text-[0.75rem] font-medium px-2 py-0.5 rounded-full bg-[#FFF1C2] text-[#5C4400] border border-[#D4B45A]">
                      Claim active
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        {onChainError !== null && (
          <div
            role="alert"
            className="rounded-[14px] bg-[#FDF2EE] border border-[#C97A63] p-3 flex flex-col gap-2"
          >
            <p className="font-body text-[0.8125rem] text-[#8A2C17] leading-snug">{onChainError}</p>
            <button
              type="button"
              onClick={() => void reloadOnChainShelf()}
              className="self-start min-h-[36px] font-body text-[0.8125rem] font-medium text-[#8A2C17] underline underline-offset-4 cursor-pointer"
            >
              Retry
            </button>
            {onChainTechnicalDetail !== null && (
              <details className="text-[#5A5247]">
                <summary className="cursor-pointer font-body text-[0.75rem] text-[#8A2C17] hover:underline">
                  Technical details
                </summary>
                <p className="mt-1 font-label text-[0.6875rem] break-all">
                  {onChainTechnicalDetail}
                </p>
              </details>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleNewMonument()}
          className="qm-btn-secondary w-full rounded-[10px] px-3.5 mt-1 cursor-pointer"
        >
          + New Monument
        </button>

        {!registry.isSandbox && session.authenticated && session.activeAddress !== null && (
          <button
            type="button"
            onClick={() => {
              setMobileShelfOpen(false);
              setSelectedRemoteRelic(null);
              setSelectedGuardianRelic(null);
              setAcceptOfferOpen((v) => !v);
            }}
            className="w-full min-h-[44px] text-left px-2 py-2 font-body text-[0.875rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
          >
            {acceptOfferOpen ? 'Close keepership offer lookup' : 'Accept keepership offer...'}
          </button>
        )}
      </div>

      {!registry.isSandbox && guardianRelics.length > 0 && (
        <>
          <div className="border-t border-[#D9D0BE] my-5" aria-hidden="true" />
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between px-1">
              <span className="font-body text-[0.8125rem] font-semibold text-[#5A5247]">
                Entrusted as Successor
              </span>
              <span className="font-body text-[0.8125rem] text-[#5A5247] tabular-nums">
                {guardianRelics.length}
              </span>
            </div>
            <ul className="flex flex-col gap-1.5">
              {guardianRelics.map((entrusted) => {
                const isSelected =
                  !acceptOfferOpen && selectedGuardianRelic?.relicId === entrusted.relicId;
                const padded = String(entrusted.relicId).padStart(3, '0');
                const hasActiveClaim = claimsByRelicId[entrusted.relicId]?.active === true;
                return (
                  <li key={`guardian-${entrusted.relicId}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileShelfOpen(false);
                        setAcceptOfferOpen(false);
                        setSelectedRemoteRelic(null);
                        setSelectedGuardianRelic(entrusted);
                      }}
                      className={`w-full text-left rounded-[14px] px-3.5 py-2.5 border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] ${
                        isSelected
                          ? 'bg-[#FBF9F4] border-[#8C8272] shadow-[0_1px_3px_rgba(28,26,23,0.06)]'
                          : 'bg-transparent border-transparent hover:bg-[#E5DEC9]/55'
                      }`}
                    >
                      <span className="block font-body text-[0.875rem] font-medium text-[#1C1A17] leading-snug">
                        Archive #{padded}
                      </span>
                      <span className="block font-body text-[0.75rem] text-[#5A5247] mt-0.5">
                        Edition {entrusted.edition} · Successor role
                      </span>
                      {hasActiveClaim && (
                        <span className="inline-block mt-1 text-[0.75rem] font-medium px-2 py-0.5 rounded-full bg-[#FFF1C2] text-[#5C4400] border border-[#D4B45A]">
                          Claim active
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </>
  );

  const renderSidebarContents = () => (
    <>
      {renderShelfSwitcherContents()}

      <div className="border-t border-[#D9D0BE] my-5" aria-hidden="true" />

      {/* Layer 2: Sections Navigation (desktop sidebar) */}
      <nav aria-label="Monument sections" className="flex flex-col gap-1.5">
        <span className="font-body text-[0.8125rem] font-semibold text-[#5A5247] px-1 mb-1">
          Sections
        </span>

        {sectionItems.map((item) => {
          const isActive =
            !acceptOfferOpen &&
            selectedGuardianRelic === null &&
            selectedRemoteRelic === null &&
            activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                setMobileShelfOpen(false);
                setAcceptOfferOpen(false);
                setSelectedGuardianRelic(null);
                setSelectedRemoteRelic(null);
                setActiveSection(item.id);
              }}
              className={`w-full min-h-[44px] rounded-[10px] px-3 flex items-center justify-between gap-2 text-[0.9375rem] border-l-[3px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] ${
                isActive
                  ? 'border-[#7A4E2D] bg-[#FBF9F4] font-semibold text-[#1C1A17] shadow-[0_1px_2px_rgba(28,26,23,0.05)]'
                  : 'border-transparent text-[#1C1A17] font-normal hover:bg-[#E5DEC9]/60'
              }`}
            >
              <span>{item.label}</span>
              {item.isCover ? (
                coverReady ? (
                  <span className="inline-flex items-center gap-1 text-[0.8125rem] font-medium text-[#4F5B42]">
                    <CheckIcon />
                    Ready
                  </span>
                ) : (
                  <span className="text-[0.75rem] font-medium px-2 py-0.5 rounded-full bg-[#EFEAE0] text-[#5A5247] border border-[#D9D0BE]">
                    Required
                  </span>
                )
              ) : item.count > 0 ? (
                <span className="text-[0.8125rem] font-medium px-2 py-0.5 rounded-full bg-[#EFEAE0] text-[#1C1A17] tabular-nums">
                  {item.count}
                </span>
              ) : (
                <span className="text-[0.75rem] font-medium px-2 py-0.5 rounded-full border border-[#8C8272]/60 text-[#5A5247]">
                  + Add
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </>
  );

  const renderKeeperAccountDetails = (closeMenu: () => void) => {
    if (registry.isSandbox) {
      return (
        <div className="flex flex-col gap-1">
          <span className="font-body text-[0.875rem] font-semibold text-[#1C1A17]">
            Local Sandbox Account
          </span>
          <p className="font-body text-[0.8125rem] text-[#5A5247] leading-relaxed">
            Drafts and test deeds are stored locally in this browser.
          </p>
        </div>
      );
    }
    if (session.authProvider === 'missing-config') {
      return (
        <div className="flex flex-col gap-1">
          <span className="font-body text-[0.875rem] font-semibold text-[#1C1A17]">
            Sign-in not configured
          </span>
          <p className="font-body text-[0.8125rem] text-[#5A5247] leading-relaxed">
            Set <code className="font-label">VITE_PRIVY_APP_ID</code> in{' '}
            <code className="font-label">apps/web/.env</code> to connect on Base Sepolia.
          </p>
        </div>
      );
    }
    if (!session.ready) {
      return <p className="font-body text-[0.875rem] text-[#5A5247]">Checking session...</p>;
    }
    if (!session.authenticated || session.activeAddress === null) {
      return (
        <div className="flex flex-col gap-3">
          <p className="font-body text-[0.875rem] text-[#5A5247] leading-relaxed">
            Sign in with email or a wallet to sync your sealed monuments on {networkConfig.chainName}.
          </p>
          <button
            type="button"
            onClick={() => {
              closeMenu();
              session.signIn();
            }}
            className="qm-btn-primary w-full rounded-full px-4 cursor-pointer"
          >
            Sign in as Keeper
          </button>
        </div>
      );
    }

    return (
      <>
        <div className="flex flex-col gap-1">
          <span className="font-body text-[0.8125rem] font-medium text-[#5A5247]">
            {session.activeWalletType === 'embedded' ? 'Embedded Account' : 'External Account'}
          </span>
          <div className="flex items-center justify-between gap-2">
            <span className="font-label text-[0.8125rem] text-[#1C1A17] tabular-nums">
              {formatShortAddress(session.activeAddress)}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyKeeperAddress()}
              className="min-h-[36px] px-1 font-body text-[0.8125rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
            >
              {copiedAddress ? 'Copied' : 'Copy address'}
            </button>
          </div>
        </div>

        {session.wallets.length > 1 && (
          <label className="flex flex-col gap-1 pt-2 border-t border-[#D9D0BE]">
            <span className="font-body text-[0.8125rem] font-medium text-[#5A5247]">
              Active signing account
            </span>
            <select
              value={session.activeAddress}
              onChange={(e) => session.selectWallet(e.target.value as `0x${string}`)}
              className="qm-select font-label text-[1rem] sm:text-[0.8125rem] py-2 min-h-[44px]"
            >
              {session.wallets.map((w) => (
                <option key={w.address} value={w.address}>
                  {formatShortAddress(w.address)} ·{' '}
                  {w.walletType === 'embedded' ? 'Embedded' : 'External'}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="pt-2 border-t border-[#D9D0BE] flex flex-col gap-1.5">
          {!session.isOnTargetChain && (
            <button
              type="button"
              role="menuitem"
              disabled={isSwitchingChain}
              onClick={() => {
                closeMenu();
                void handleSwitchToBaseSepolia();
              }}
              className="w-full text-left px-3 py-2 min-h-[44px] rounded-[10px] font-body text-[0.875rem] font-medium text-[#5C4400] bg-[#FFF1C2] hover:bg-[#F7E5A8] transition-colors cursor-pointer"
            >
              {isSwitchingChain ? 'Switching...' : `Switch to ${networkConfig.chainName}`}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeMenu();
              session.connectExternalWallet();
            }}
            className="w-full text-left px-3 py-2 min-h-[44px] rounded-[10px] font-body text-[0.875rem] text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer"
          >
            Connect External Account
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              closeMenu();
              clearSessionFamilyPassKey();
              void session.signOut();
            }}
            className="w-full text-left px-3 py-2 min-h-[44px] rounded-[10px] font-body text-[0.875rem] text-[#5A5247] hover:text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </>
    );
  };

  return (
    <SunlitCanvas className="!justify-start !items-stretch bg-[#F5F0E6] text-[#1C1A17]">
      {/* Hidden file input used by Draft dropdown menu and mobile Draft & Account sheet */}
      <input
        ref={importInputRef}
        type="file"
        accept=".zip,.relic-draft.zip,application/zip"
        className="hidden"
        onChange={(e) => void handleImportDraftFile(e)}
      />

      {/* Slim high-contrast environment strip (1 compact collapsible line on mobile) */}
      <TestnetBanner isSandbox={registry.isSandbox} arweaveMode={networkConfig.arweaveMode} />

      {/* 1A. COMPACT 1-ROW MOBILE HEADER (< 768px) */}
      <header className="md:hidden relative z-20 w-full min-h-[52px] bg-[#FBF9F4] border-b border-[#D9D0BE] px-3 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={mobileShelfOpen}
          aria-label={`Switch monument, ${mobileActiveTitle}, ${totalMonumentsCount} on shelf`}
          onClick={() => setMobileShelfOpen(true)}
          className="min-h-[44px] flex-1 min-w-0 rounded-[10px] px-2.5 py-1.5 flex items-center gap-2 text-left hover:bg-[#EFEAE0]/70 transition-colors cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
        >
          <span className="font-body text-[0.9375rem] font-semibold text-[#1C1A17] truncate">
            {mobileActiveTitle}
          </span>
          <span className="inline-flex items-center justify-center rounded-full bg-[#EFEAE0] border border-[#D9D0BE] px-2 py-0.5 font-body text-[0.75rem] font-medium text-[#5A5247] tabular-nums shrink-0">
            {totalMonumentsCount}
          </span>
          {anyActiveClaim && (
            <span
              className="w-2 h-2 rounded-full bg-[#C47A3B] shrink-0"
              aria-label="Active handover claim"
            />
          )}
          <span className="text-[#5A5247] shrink-0">
            <ChevronDownIcon open={mobileShelfOpen} />
          </span>
        </button>

        <button
          type="button"
          aria-expanded={mobileAccountOpen}
          aria-label="Draft and account"
          onClick={() => setMobileAccountOpen(true)}
          className="min-h-[44px] min-w-[44px] rounded-[10px] px-2.5 border border-[#D9D0BE] bg-[#F5F0E6]/75 hover:bg-[#EFEAE0] flex items-center gap-2 shrink-0 transition-colors cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
        >
          <span
            aria-label={mobileNeedsAttention ? 'Saving or attention needed' : 'Saved on this device'}
            className={`w-2 h-2 rounded-full shrink-0 ${
              mobileNeedsAttention ? 'bg-[#C47A3B]' : 'bg-[#5B704E]'
            }`}
          />
          <span className="font-body text-[0.875rem] font-medium text-[#1C1A17]">
            Account
          </span>
        </button>
      </header>

      {/* 1B. UNDERLINED MOBILE SECTION TABS (< 768px) */}
      {isEditingLocalDraft && (
        <MobileSectionTabs
          tabs={mobileSectionTabs}
          activeSection={activeSection}
          onSelectSection={setActiveSection}
        />
      )}

      {/* 1C. DESKTOP SINGLE-ROW TOP BAR (>= 768px, unchanged desktop layout) */}
      <header className="hidden md:flex relative z-20 w-full min-h-[64px] bg-[#FBF9F4] border-b border-[#D9D0BE] px-6 items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 min-w-0">
          <AppLink
            to="/"
            className="font-display wordmark-serif text-[#1C1A17] hover:text-[#7A4E2D] transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
          >
            Quiet Monument
          </AppLink>
          <span
            aria-live="polite"
            className="font-body text-[0.875rem] text-[#5A5247] tabular-nums truncate max-w-full"
          >
            {autosaveLabel}
          </span>
        </div>

        {/* Right: ONLY 4 clear controls */}
        <div className="flex items-center justify-end gap-2.5">
          {/* 1. Draft ▾ dropdown */}
          <div ref={draftMenuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={draftMenuOpen}
              onClick={() => {
                setKeeperMenuOpen(false);
                setDraftMenuOpen((open) => !open);
              }}
              className="qm-btn-ghost rounded-[10px] px-3 cursor-pointer"
            >
              <span>Draft</span>
              <ChevronDownIcon open={draftMenuOpen} />
            </button>

            {draftMenuOpen && (
              <div
                role="menu"
                aria-label="Draft actions"
                className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] bg-[#FBF9F4] border border-[#8C8272] rounded-[14px] shadow-[0_14px_34px_rgba(28,26,23,0.12)] p-1.5 z-40"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleSaveDraftLocally()}
                  className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-[10px] font-body text-[0.875rem] text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer"
                >
                  Export Backup (.relic-draft.zip)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setDraftMenuOpen(false);
                    importInputRef.current?.click();
                  }}
                  className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-[10px] font-body text-[0.875rem] text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer"
                >
                  Import Backup (.relic-draft.zip)
                </button>
                <div className="my-1 border-t border-[#D9D0BE]" aria-hidden="true" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleNewMonument()}
                  className="w-full text-left px-3 py-2.5 min-h-[44px] rounded-[10px] font-body text-[0.875rem] font-medium text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer"
                >
                  New Monument
                </button>
              </div>
            )}
          </div>

          {/* 2. Keeper ▾ dropdown (or Sign in when signed out on Base Sepolia) */}
          {!registry.isSandbox &&
          session.authProvider === 'privy' &&
          session.ready &&
          (!session.authenticated || session.activeAddress === null) ? (
            <button
              type="button"
              onClick={() => session.signIn()}
              className="qm-btn-ghost rounded-[10px] px-3 cursor-pointer"
            >
              Sign in
            </button>
          ) : (
            <div ref={keeperMenuRef} className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={keeperMenuOpen}
                onClick={() => {
                  setDraftMenuOpen(false);
                  setKeeperMenuOpen((open) => !open);
                }}
                className="qm-btn-ghost rounded-[10px] px-3 cursor-pointer"
              >
                <span>Keeper</span>
                {!registry.isSandbox && session.authenticated && !session.isOnTargetChain && (
                  <span
                    className="w-2 h-2 rounded-full bg-[#C47A3B]"
                    aria-label="Wrong network"
                  />
                )}
                <ChevronDownIcon open={keeperMenuOpen} />
              </button>

              {keeperMenuOpen && (
                <div
                  role="menu"
                  aria-label="Keeper account menu"
                  className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] bg-[#FBF9F4] border border-[#8C8272] rounded-[14px] shadow-[0_14px_34px_rgba(28,26,23,0.12)] p-3 z-40 flex flex-col gap-3"
                >
                  {renderKeeperAccountDetails(() => setKeeperMenuOpen(false))}
                </div>
              )}
            </div>
          )}

          {/* 3. Preview secondary outlined pill */}
          <button
            type="button"
            onClick={() => void handlePreviewMonument()}
            className="qm-btn-secondary rounded-full px-4 cursor-pointer"
          >
            Preview
          </button>

          {/* 4. Review & Seal primary ink pill */}
          <button
            type="button"
            onClick={() => void handleProceedToSeal()}
            className="qm-btn-primary rounded-full px-5 cursor-pointer"
          >
            Review &amp; Seal
          </button>
        </div>
      </header>

      {/* MOBILE BOTTOM SHEET 1: FAMILY SHELF SWITCHER (< 768px) */}
      <MobileBottomSheet
        open={mobileShelfOpen}
        onClose={() => setMobileShelfOpen(false)}
        title="Family Shelf"
        subtitle={`${totalMonumentsCount} ${totalMonumentsCount === 1 ? 'monument' : 'monuments'}`}
        bodyClassName="px-4 py-4 bg-[#EFEAE0]/55"
      >
        <div className="flex flex-col">
          {renderShelfSwitcherContents()}
          <div className="border-t border-[#D9D0BE] mt-5 pt-4">
            <AppLink
              to="/"
              className="inline-flex items-center min-h-[44px] px-2 font-body text-[0.875rem] text-[#5A5247] hover:text-[#1C1A17] transition-colors"
            >
              ← Return to Quiet Monument Cover
            </AppLink>
          </div>
        </div>
      </MobileBottomSheet>

      {/* MOBILE BOTTOM SHEET 2: DRAFT & ACCOUNT (< 768px) */}
      <DraftAndAccountSheet
        open={mobileAccountOpen}
        onClose={() => setMobileAccountOpen(false)}
        autosaveLabel={autosaveLabel}
        needsAttention={mobileNeedsAttention}
        accountContent={renderKeeperAccountDetails(() => setMobileAccountOpen(false))}
        onExportBackup={() => void handleSaveDraftLocally()}
        onImportBackup={() => {
          setMobileAccountOpen(false);
          importInputRef.current?.click();
        }}
        onNewMonument={() => void handleNewMonument()}
      />

      {/* MOBILE BOTTOM SHEET 3: LIVE MONUMENT PREVIEW (< 768px) */}
      <MobileBottomSheet
        open={mobilePreviewOpen && liveMobilePreview !== null}
        onClose={() => setMobilePreviewOpen(false)}
        title="Live Monument Preview"
        subtitle="Updates as you edit"
        bodyClassName="px-3 py-3 bg-[#F4F1E8]"
      >
        {liveMobilePreview !== null && (
          <div className="flex flex-col gap-3">
            {!coverReady && (
              <p className="px-3.5 py-2 rounded-[10px] bg-[#FBF9F4] border border-[#D9D0BE] font-body text-[0.8125rem] text-[#5A5247]">
                Add a full name and main portrait before sealing — optional sections stay hidden
                until filled.
              </p>
            )}
            <div className="rounded-[14px] border border-[#D9D0BE] overflow-hidden shadow-[var(--shadow-card)]">
              <MonumentView
                embeddedInSheet
                manifest={liveMobilePreview.manifest}
                mediaUrls={liveMobilePreview.mediaUrls}
                deed={liveMobilePreview.deed}
                relicId={liveMobilePreview.relicId}
              />
            </div>
          </div>
        )}
      </MobileBottomSheet>

      {/* 3-COLUMN ARCHITECTURAL WORKSPACE */}
      <div className="relative z-10 w-full flex-1 flex flex-col md:flex-row items-stretch">
        {/* ANCHORED LEFT SIDEBAR (272px on tablet/desktop) */}
        <aside
          aria-label="Monuments and sections"
          className="hidden md:flex md:w-[272px] shrink-0 bg-[#EFEAE0]/70 border-r border-[#D9D0BE] p-5 flex-col"
        >
          {renderSidebarContents()}
        </aside>

        {/* MAIN EDITOR + STICKY LIVE PREVIEW */}
        <div className="flex-1 min-w-0 px-4 sm:px-8 lg:px-10 py-5 sm:py-8 flex items-start justify-center gap-10">
          {/* CENTER FORM COLUMN (clears sticky mobile bottom bar safely on < md) */}
          <main className="w-full max-w-2xl flex-1 min-w-0 flex flex-col pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-16">
            {!registry.isSandbox && session.authProvider === 'missing-config' && (
              <div
                role="status"
                className="mb-6 px-4 py-3 bg-[#FBF9F4] border border-[#D9D0BE] rounded-lg font-body text-[14px] text-[#5A5247] text-pretty"
              >
                Keeper sign-in requires <code className="font-label">VITE_PRIVY_APP_ID</code> in{' '}
                <code className="font-label">apps/web/.env</code>. Local draft editing and archive
                backups remain available.
              </div>
            )}

            {errorBanner !== null && (
              <div
                role="alert"
                className="mb-6 px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex items-start gap-2.5 font-body text-[14px] text-[#8A2C17]"
              >
                <WarningIcon />
                <span>{errorBanner}</span>
              </div>
            )}

            {loading ||
            (activeDraft === null &&
              selectedRemoteRelic === null &&
              selectedGuardianRelic === null &&
              !acceptOfferOpen) ? (
              <p className="font-body text-[15px] text-[#5A5247]">Opening Family Shelf...</p>
            ) : acceptOfferOpen && session.activeAddress !== null ? (
              <AcceptKeepershipOfferCard
                context={{
                  registry,
                  activeAddress: session.activeAddress,
                  chainName: networkConfig.chainName,
                  getSigner: getStewardshipSigner,
                  onRefresh: reloadOnChainShelf,
                }}
                onClose={() => setAcceptOfferOpen(false)}
              />
            ) : selectedGuardianRelic !== null && session.activeAddress !== null ? (
              <EntrustedSuccessorCard
                record={selectedGuardianRelic}
                claim={claimsByRelicId[selectedGuardianRelic.relicId] ?? null}
                context={{
                  registry,
                  activeAddress: session.activeAddress,
                  chainName: networkConfig.chainName,
                  getSigner: getStewardshipSigner,
                  onRefresh: reloadOnChainShelf,
                }}
              />
            ) : selectedRemoteRelic !== null ? (
              <section
                aria-label="On-chain archive record"
                className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-6 flex flex-col gap-5"
              >
                {claimsByRelicId[selectedRemoteRelic.relicId]?.active &&
                  session.activeAddress !== null && (
                    <PendingInheritanceClaimBanner
                      relicId={selectedRemoteRelic.relicId}
                      claim={claimsByRelicId[selectedRemoteRelic.relicId]!}
                      chainName={networkConfig.chainName}
                      isCancelling={bannerCancellingId === selectedRemoteRelic.relicId}
                      error={bannerCancelError}
                      technicalDetail={bannerCancelTechnical}
                      onCancelClaim={() =>
                        void handleCancelBannerClaim(selectedRemoteRelic.relicId)
                      }
                    />
                  )}
                <div className="flex flex-col gap-1.5">
                  <span className="font-body text-[13px] font-semibold text-[#7A4E2D]">
                    On-chain registry record · {formatRelicStatusLabel(selectedRemoteRelic.status)}
                  </span>
                  <h1 className="font-display qm-heading-sub text-[#1C1A17]">
                    Archive #{String(selectedRemoteRelic.relicId).padStart(3, '0')} · Edition{' '}
                    {selectedRemoteRelic.edition}
                  </h1>
                  <p className="font-body text-[15px] text-[#5A5247] text-pretty">
                    This Ownership Deed is recorded under your Keeper account on{' '}
                    {networkConfig.chainName}, while its local draft files are not stored in this
                    browser yet. Restore an editable draft with your Family Pass key below, or
                    import a saved <code className="font-label text-[13px]">.relic-draft.zip</code>{' '}
                    backup.
                  </p>
                </div>

                <dl className="border-t border-[#D9D0BE] pt-4 flex flex-col gap-3">
                  <div>
                    <dt className="font-body text-[13px] font-medium text-[#5A5247]">
                      Primary archive pointer
                    </dt>
                    <dd className="font-label text-[13px] text-[#1C1A17] break-all mt-0.5">
                      {selectedRemoteRelic.primaryUri}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-body text-[13px] font-medium text-[#5A5247]">
                      Mirror archive pointer
                    </dt>
                    <dd className="font-label text-[13px] text-[#1C1A17] break-all mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        {networkConfig.zeroGMode !== 'sandbox' &&
                        isLocalSandboxZeroGMirrorUri(selectedRemoteRelic.mirrorUri)
                          ? 'Local test mirror only (not on 0G network)'
                          : selectedRemoteRelic.mirrorUri || 'Not synced yet (Primary only)'}
                      </span>
                      {networkConfig.zeroGMode !== 'sandbox' &&
                        isRealZeroGMirrorUri(selectedRemoteRelic.mirrorUri) &&
                        remoteZeroGTxHashes[selectedRemoteRelic.relicId] !== undefined && (
                          <a
                            href={buildZeroGExplorerTxUrl(
                              remoteZeroGTxHashes[selectedRemoteRelic.relicId]!,
                              networkConfig.zeroGExplorerUrl,
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-body text-[13px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 transition-colors shrink-0"
                          >
                            View 0G Transaction ↗
                          </a>
                        )}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-body text-[13px] font-medium text-[#5A5247]">
                      Registry record
                    </dt>
                    <dd className="font-label text-[13px] text-[#1C1A17] break-all mt-0.5">
                      {registry.registryAddress !== null ? (
                        <a
                          href={buildAddressExplorerUrl(
                            registry.registryAddress,
                            networkConfig.explorerBaseUrl,
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline underline-offset-4 hover:text-[#7A4E2D] transition-colors"
                        >
                          {networkConfig.chainName} · {formatShortAddress(registry.registryAddress)} ↗
                        </a>
                      ) : (
                        registry.networkLabel
                      )}
                    </dd>
                  </div>
                </dl>

                {/* Detached 0G Backup Mirror directly on the on-chain Shelf card */}
                {networkConfig.zeroGMode !== 'sandbox' &&
                  selectedRemoteRelic.status !== RELIC_STATUS_REVOKED &&
                  (() => {
                    const isSynced = isRealZeroGMirrorUri(selectedRemoteRelic.mirrorUri);
                    const isLocalOnly = isLocalSandboxZeroGMirrorUri(selectedRemoteRelic.mirrorUri);
                    const txHash = remoteZeroGTxHashes[selectedRemoteRelic.relicId];
                    const cleanSubstatus = sanitizeMirrorSubstatus(remoteMirrorSubstatus);

                    return (
                      <div className="bg-[#F5F0E6]/65 border border-[#D9D0BE] rounded-xl p-5 flex flex-col gap-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span className="font-body text-[14px] font-semibold text-[#1C1A17]">
                              Independent Backup Mirror (0G Storage)
                            </span>
                            {isSynced ? (
                              <p className="font-body text-[14px] text-[#4E5947]">
                                Backup mirror (0G Storage): Synced
                              </p>
                            ) : isLocalOnly ? (
                              <p className="font-body text-[14px] text-[#7A4E2D] text-pretty">
                                Local test mirror only (not on 0G network). Add a real 0G backup
                                mirror below to replace this placeholder pointer.
                              </p>
                            ) : (
                              <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                                Copies your already-encrypted archive to a second independent
                                network. Your monument works fine without it.
                              </p>
                            )}
                          </div>

                          {!isSynced && (
                            <button
                              type="button"
                              disabled={isSyncingRemoteMirror}
                              onClick={() => void handleSyncRemoteZeroGMirror()}
                              className="qm-btn-secondary w-full sm:w-auto shrink-0 inline-flex items-center gap-2 rounded-[10px] px-4 disabled:opacity-70 cursor-pointer disabled:cursor-wait"
                            >
                              {isSyncingRemoteMirror && <MirrorSpinner />}
                              <span>{remoteMirrorButtonLabel}</span>
                            </button>
                          )}
                        </div>

                        {isSyncingRemoteMirror && (
                          <div
                            role="status"
                            aria-live="polite"
                            className="px-3.5 py-2.5 bg-[#EFEAE0]/80 border border-[#D9D0BE] rounded-lg flex items-center gap-2.5 font-body text-[13px] text-[#1C1A17]"
                          >
                            <MirrorSpinner />
                            <div className="flex flex-col gap-0.5 min-w-0">
                              <span className="font-medium animate-pulse">
                                {remoteMirrorButtonLabel}
                              </span>
                              {cleanSubstatus !== null && (
                                <span className="text-[12px] text-[#5A5247] truncate">
                                  {cleanSubstatus}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {isSynced && (
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#D9D0BE]">
                            <span className="font-label text-[12px] text-[#1C1A17] break-all">
                              {selectedRemoteRelic.mirrorUri}
                            </span>
                            {txHash !== undefined && (
                              <a
                                href={buildZeroGExplorerTxUrl(
                                  txHash,
                                  networkConfig.zeroGExplorerUrl,
                                )}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-body text-[14px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 transition-colors shrink-0"
                              >
                                View 0G Transaction ↗
                              </a>
                            )}
                          </div>
                        )}

                        {remoteMirrorError !== null && (
                          <div
                            role="alert"
                            className="px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex flex-col gap-2 font-body text-[14px] text-[#8A2C17]"
                          >
                            <div className="flex items-start gap-2">
                              <WarningIcon />
                              <span>{remoteMirrorError}</span>
                            </div>
                            {remoteNeedsZeroGFaucet && session.activeAddress !== null && (
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 pl-6 text-[#1C1A17]">
                                <span className="font-label text-[12px] tabular-nums">
                                  {formatShortAddress(session.activeAddress)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyKeeperAddress()}
                                  className="font-body text-[13px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                                >
                                  {copiedAddress ? 'Copied' : 'Copy address'}
                                </button>
                                <a
                                  href={ZEROG_GALILEO_FAUCET_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-body text-[13px] font-medium text-[#7A4E2D] hover:underline underline-offset-4"
                                >
                                  Open 0G Galileo Faucet (faucet.0g.ai) ↗
                                </a>
                              </div>
                            )}
                            {(remoteMirrorFailedStage !== null ||
                              remoteMirrorTechnicalDetail !== null) && (
                              <details className="pt-1 pl-6 text-[#5A5247]">
                                <summary className="cursor-pointer font-body text-[12px] font-medium text-[#8A2C17] hover:underline underline-offset-4 select-none">
                                  Technical details
                                </summary>
                                <div className="mt-1.5 px-3 py-2 bg-[#FBF9F4] border border-[#E5C9BE] rounded font-label text-xs text-[#1C1A17] break-all whitespace-pre-wrap">
                                  {remoteMirrorFailedStage !== null && (
                                    <div>Stage: {remoteMirrorFailedStage}</div>
                                  )}
                                  {remoteMirrorTechnicalDetail !== null && (
                                    <div>{remoteMirrorTechnicalDetail}</div>
                                  )}
                                </div>
                              </details>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                {/* One-click restore editable draft directly from Arweave / 0G using Family Pass key */}
                {selectedRemoteRelic.status !== RELIC_STATUS_REVOKED && (
                  <div className="bg-[#F5F0E6]/65 border border-[#D9D0BE] rounded-xl p-5 flex flex-col gap-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-body text-[14px] font-semibold text-[#1C1A17]">
                          Edit This Monument on This Device
                        </span>
                        <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                          Decrypt your permanent archive directly in this browser to restore a full
                          editable draft without needing a <code className="font-label text-[12px]">.relic-draft.zip</code> backup.
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-expanded={restorePanelOpen}
                        onClick={() => {
                          setRestoreError(null);
                          setRestorePanelOpen((open) => !open);
                        }}
                        className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-4 cursor-pointer"
                      >
                        {restorePanelOpen ? 'Hide Restore' : 'Restore Draft to This Browser'}
                      </button>
                    </div>

                    {restorePanelOpen && (
                      <form
                        onSubmit={(e) => void handleRestoreRemoteDraft(e)}
                        className="pt-3 border-t border-[#D9D0BE] flex flex-col gap-3"
                      >
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="restore-family-pass-key"
                            className="font-body text-[14px] font-medium text-[#1C1A17]"
                          >
                            Family Pass key
                          </label>
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <input
                              id="restore-family-pass-key"
                              type="text"
                              value={restoreKeyInput}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setRestoreError(null);
                                const parsed = extractRecoveryKeyInput(raw);
                                if (parsed.extractedFromUrl) {
                                  setRestoreKeyInput(parsed.key);
                                  setRestoreKeyHint('Key extracted from Family Pass link');
                                } else {
                                  const cleaned = stripInvisibleKeyChars(raw);
                                  setRestoreKeyInput(cleaned);
                                  if (cleaned.trim().length === 0) {
                                    setRestoreKeyHint(null);
                                  }
                                }
                              }}
                              onBlur={() => setRestoreKeyInput((prev) => prev.trim())}
                              placeholder="Paste Recovery Key or full Family Pass link"
                              autoComplete="off"
                              spellCheck={false}
                              className="qm-input flex-1 min-w-0 font-label text-base sm:text-[14px] text-[#1C1A17]"
                            />
                            <ScanQrButton
                              onClick={() => setRestoreQrOpen(true)}
                              disabled={isRestoringDraft}
                            />
                          </div>
                          {restoreKeyHint !== null && (
                            <span
                              role="status"
                              className="font-body text-[13px] text-[#4E5947]"
                            >
                              {restoreKeyHint}
                            </span>
                          )}
                          <span className="font-body text-[13px] text-[#5A5247]">
                            Grouped keys from your printed passport and full{' '}
                            <code className="font-label text-[12px]">#k=</code> links both work.
                            Decryption runs strictly on this device and the key is not saved.
                          </span>
                        </div>

                        {restoreError !== null && (
                          <div
                            role="alert"
                            className="px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex items-start gap-2 font-body text-[14px] text-[#8A2C17]"
                          >
                            <WarningIcon />
                            <span>{restoreError}</span>
                          </div>
                        )}

                        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
                          <button
                            type="submit"
                            disabled={isRestoringDraft}
                            className="qm-btn-primary w-full sm:w-auto rounded-full px-5 disabled:opacity-70 cursor-pointer disabled:cursor-wait inline-flex items-center gap-2"
                          >
                            {isRestoringDraft && <MirrorSpinner />}
                            <span>
                              {isRestoringDraft
                                ? 'Decrypting & Restoring...'
                                : 'Restore Editable Draft'}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={isRestoringDraft}
                            onClick={() => {
                              setRestorePanelOpen(false);
                              setRestoreError(null);
                              setRestoreKeyInput('');
                              setRestoreKeyHint(null);
                            }}
                            className="qm-btn-ghost w-full sm:w-auto rounded-full px-4 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                        <RecoveryKeyQrScanner
                          open={restoreQrOpen}
                          onClose={() => setRestoreQrOpen(false)}
                          onDetected={(result) => {
                            setRestoreError(null);
                            setRestoreKeyInput(result.key);
                            setRestoreKeyHint(
                              result.extractedFromUrl
                                ? 'Key extracted from Family Pass link'
                                : 'Recovery Key scanned from QR code',
                            );
                          }}
                        />
                      </form>
                    )}
                  </div>
                )}

                {session.activeAddress !== null &&
                  selectedRemoteRelic.status !== RELIC_STATUS_REVOKED && (
                    <StewardshipSuccessionPanel
                      record={selectedRemoteRelic}
                      claim={claimsByRelicId[selectedRemoteRelic.relicId] ?? null}
                      pendingKeeper={
                        pendingKeeperByRelicId[selectedRemoteRelic.relicId] ?? ZERO_ADDRESS
                      }
                      context={{
                        registry,
                        activeAddress: session.activeAddress,
                        chainName: networkConfig.chainName,
                        getSigner: getStewardshipSigner,
                        onRefresh: reloadOnChainShelf,
                      }}
                    />
                  )}

                <div className="border-t border-[#D9D0BE] pt-4 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
                  <AppLink
                    to={`/r/${selectedRemoteRelic.relicId}`}
                    className="qm-btn-secondary w-full sm:w-auto rounded-full px-5"
                  >
                    Open Monument Page
                  </AppLink>
                  <button
                    type="button"
                    onClick={() => setSelectedRemoteRelic(null)}
                    className="qm-btn-ghost w-full sm:w-auto rounded-full px-4 cursor-pointer"
                  >
                    Return to Local Draft
                  </button>
                </div>
              </section>
            ) : activeDraft !== null && (
              <>
                {activeDraft.sealedMeta !== undefined &&
                  claimsByRelicId[activeDraft.sealedMeta.relicId]?.active &&
                  session.activeAddress !== null && (
                    <div className="mb-6">
                      <PendingInheritanceClaimBanner
                        relicId={activeDraft.sealedMeta.relicId}
                        claim={claimsByRelicId[activeDraft.sealedMeta.relicId]!}
                        chainName={networkConfig.chainName}
                        isCancelling={bannerCancellingId === activeDraft.sealedMeta.relicId}
                        error={bannerCancelError}
                        technicalDetail={bannerCancelTechnical}
                        onCancelClaim={() =>
                          void handleCancelBannerClaim(activeDraft.sealedMeta!.relicId)
                        }
                      />
                    </div>
                  )}
                {/* SECTION 1: COVER & VOICE */}
                {activeSection === 'cover' && (
                  <div>
                    <h1
                      className={`font-display qm-heading-section text-[#1C1A17] ${
                        shouldShowCoverIntro(activeDraft.fullName) ? 'mb-1.5' : 'mb-5 sm:mb-6'
                      }`}
                    >
                      Monument Cover
                    </h1>
                    {shouldShowCoverIntro(activeDraft.fullName) && (
                      <p className="font-body text-[0.9375rem] leading-relaxed text-[#5A5247] text-pretty mb-6 sm:mb-7">
                        One calm screen for visitors — empty optional fields stay hidden.
                      </p>
                    )}

                    <form className="flex flex-col gap-5 sm:gap-6" onSubmit={(e) => e.preventDefault()}>
                      {/* Full Name */}
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="field-fullname"
                          className="font-body text-[0.875rem] font-medium text-[#1C1A17]"
                        >
                          Full name
                        </label>
                        <input
                          id="field-fullname"
                          type="text"
                          value={activeDraft.fullName}
                          aria-invalid={fieldErrors.fullName !== undefined}
                          aria-describedby={fieldErrors.fullName ? 'error-fullname' : undefined}
                          placeholder="Full name (any language)"
                          onChange={(e) => {
                            clearFieldError('fullName');
                            updateDraft((d) => ({ ...d, fullName: e.target.value }));
                          }}
                          className="qm-input font-body text-[#1C1A17]"
                        />
                        <FieldError id="error-fullname" message={fieldErrors.fullName} />
                      </div>

                      {/* Born & Passed (free-text) + .ics toggle */}
                      <div className="flex flex-col gap-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="field-born"
                              className="font-body text-[0.875rem] font-medium text-[#1C1A17]"
                            >
                              Born
                            </label>
                            <input
                              id="field-born"
                              type="text"
                              value={activeDraft.birthDateDisplay}
                              placeholder="1936 or May 14, 1936"
                              onChange={(e) =>
                                updateDraft((d) => ({ ...d, birthDateDisplay: e.target.value }))
                              }
                              className="qm-input font-body"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label
                              htmlFor="field-passed"
                              className="font-body text-[0.875rem] font-medium text-[#1C1A17]"
                            >
                              Passed
                            </label>
                            <input
                              id="field-passed"
                              type="text"
                              value={activeDraft.deathDateDisplay}
                              placeholder="2018 or Nov 3, 2018"
                              onChange={(e) =>
                                updateDraft((d) => ({ ...d, deathDateDisplay: e.target.value }))
                              }
                              className="qm-input font-body"
                            />
                          </div>
                        </div>

                        <label className="inline-flex items-center gap-3 min-h-[44px] cursor-pointer self-start select-none">
                          <input
                            type="checkbox"
                            checked={activeDraft.enableCalendarReminder}
                            onChange={(e) => {
                              const nextChecked = e.target.checked;
                              clearFieldError('birthMmdd');
                              clearFieldError('deathMmdd');
                              updateDraft(
                                (d) => {
                                  let nextBirthMmdd = d.birthMmdd;
                                  let nextDeathMmdd = d.deathMmdd;
                                  if (nextChecked) {
                                    if (nextBirthMmdd.trim().length === 0) {
                                      const suggestedBirth = suggestMonthDayFromText(
                                        d.birthDateDisplay,
                                      );
                                      if (suggestedBirth !== null) {
                                        nextBirthMmdd = suggestedBirth.mmdd;
                                      }
                                    }
                                    if (nextDeathMmdd.trim().length === 0) {
                                      const suggestedDeath = suggestMonthDayFromText(
                                        d.deathDateDisplay,
                                      );
                                      if (suggestedDeath !== null) {
                                        nextDeathMmdd = suggestedDeath.mmdd;
                                      }
                                    }
                                  }
                                  return {
                                    ...d,
                                    enableCalendarReminder: nextChecked,
                                    birthMmdd: nextBirthMmdd,
                                    deathMmdd: nextDeathMmdd,
                                  };
                                },
                                true,
                              );
                            }}
                            className="qm-checkbox"
                          />
                          <span className="font-body text-[0.875rem] text-[#1C1A17]">
                            Add exact month &amp; day for calendar reminder (.ics)
                          </span>
                        </label>

                        {activeDraft.enableCalendarReminder && (() => {
                          const birthParts = parseMmDdParts(activeDraft.birthMmdd);
                          const deathParts = parseMmDdParts(activeDraft.deathMmdd);
                          return (
                            <div className="flex flex-col gap-3 rounded-[14px] bg-[#FBF9F4] border border-[#D9D0BE] p-3.5 sm:p-4">
                              <p className="font-body text-[0.8125rem] leading-relaxed text-[#5A5247]">
                                Optional — leave a date blank if the exact day is unknown. You can
                                set just one or both.
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <fieldset className="flex flex-col gap-1.5 min-w-0">
                                  <legend className="font-body text-[0.875rem] font-medium text-[#1C1A17] mb-1">
                                    Birth anniversary
                                  </legend>
                                  <div className="grid grid-cols-[1fr_5.25rem] gap-2">
                                    <select
                                      id="field-birth-month"
                                      aria-label="Birth reminder month"
                                      value={birthParts.month}
                                      aria-invalid={fieldErrors.birthMmdd !== undefined}
                                      onChange={(e) => {
                                        clearFieldError('birthMmdd');
                                        const clamped = clampStructuredMonthDay(
                                          e.target.value,
                                          birthParts.day,
                                        );
                                        updateDraft((d) => ({
                                          ...d,
                                          birthMmdd: combineMmDdParts(clamped.month, clamped.day),
                                        }));
                                      }}
                                      className="qm-select font-body"
                                    >
                                      <option value="">Month</option>
                                      {CALENDAR_MONTH_OPTIONS.map((m) => (
                                        <option key={m.value} value={m.value}>
                                          {m.label}
                                        </option>
                                      ))}
                                    </select>
                                    <input
                                      id="field-birth-mmdd"
                                      type="text"
                                      inputMode="numeric"
                                      pattern="[0-9]*"
                                      maxLength={2}
                                      aria-label="Birth reminder day"
                                      value={birthParts.day}
                                      aria-invalid={fieldErrors.birthMmdd !== undefined}
                                      aria-describedby={
                                        fieldErrors.birthMmdd ? 'error-birth-mmdd' : undefined
                                      }
                                      placeholder="Day"
                                      onChange={(e) => {
                                        clearFieldError('birthMmdd');
                                        const clamped = clampStructuredMonthDay(
                                          birthParts.month,
                                          e.target.value,
                                        );
                                        updateDraft((d) => ({
                                          ...d,
                                          birthMmdd: combineMmDdParts(clamped.month, clamped.day),
                                        }));
                                      }}
                                      onBlur={() => {
                                        if (birthParts.month.length > 0 && birthParts.day.length === 1) {
                                          updateDraft((d) => ({
                                            ...d,
                                            birthMmdd: combineMmDdParts(
                                              birthParts.month,
                                              birthParts.day,
                                              true,
                                            ),
                                          }));
                                        }
                                      }}
                                      className="qm-input font-body text-center tabular-nums"
                                    />
                                  </div>
                                  <FieldError id="error-birth-mmdd" message={fieldErrors.birthMmdd} />
                                </fieldset>

                                <fieldset className="flex flex-col gap-1.5 min-w-0">
                                  <legend className="font-body text-[0.875rem] font-medium text-[#1C1A17] mb-1">
                                    Passing remembrance
                                  </legend>
                                  <div className="grid grid-cols-[1fr_5.25rem] gap-2">
                                    <select
                                      id="field-death-month"
                                      aria-label="Passing reminder month"
                                      value={deathParts.month}
                                      aria-invalid={fieldErrors.deathMmdd !== undefined}
                                      onChange={(e) => {
                                        clearFieldError('deathMmdd');
                                        const clamped = clampStructuredMonthDay(
                                          e.target.value,
                                          deathParts.day,
                                        );
                                        updateDraft((d) => ({
                                          ...d,
                                          deathMmdd: combineMmDdParts(clamped.month, clamped.day),
                                        }));
                                      }}
                                      className="qm-select font-body"
                                    >
                                      <option value="">Month</option>
                                      {CALENDAR_MONTH_OPTIONS.map((m) => (
                                        <option key={m.value} value={m.value}>
                                          {m.label}
                                        </option>
                                      ))}
                                    </select>
                                    <input
                                      id="field-death-mmdd"
                                      type="text"
                                      inputMode="numeric"
                                      pattern="[0-9]*"
                                      maxLength={2}
                                      aria-label="Passing reminder day"
                                      value={deathParts.day}
                                      aria-invalid={fieldErrors.deathMmdd !== undefined}
                                      aria-describedby={
                                        fieldErrors.deathMmdd ? 'error-death-mmdd' : undefined
                                      }
                                      placeholder="Day"
                                      onChange={(e) => {
                                        clearFieldError('deathMmdd');
                                        const clamped = clampStructuredMonthDay(
                                          deathParts.month,
                                          e.target.value,
                                        );
                                        updateDraft((d) => ({
                                          ...d,
                                          deathMmdd: combineMmDdParts(clamped.month, clamped.day),
                                        }));
                                      }}
                                      onBlur={() => {
                                        if (deathParts.month.length > 0 && deathParts.day.length === 1) {
                                          updateDraft((d) => ({
                                            ...d,
                                            deathMmdd: combineMmDdParts(
                                              deathParts.month,
                                              deathParts.day,
                                              true,
                                            ),
                                          }));
                                        }
                                      }}
                                      className="qm-input font-body text-center tabular-nums"
                                    />
                                  </div>
                                  <FieldError id="error-death-mmdd" message={fieldErrors.deathMmdd} />
                                </fieldset>
                              </div>
                            </div>
                          );
                        })()}
                      </div>

                      {/* One-line Remembrance Note with quiet character counter */}
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <label
                            htmlFor="field-note"
                            className="font-body text-[0.875rem] font-medium text-[#1C1A17]"
                          >
                            One-line remembrance note{' '}
                            <span className="font-normal text-[#5A5247]">(optional)</span>
                          </label>
                          <span
                            className={`font-label text-[0.75rem] tabular-nums ${
                              activeDraft.note.length > NOTE_SOFT_LIMIT
                                ? 'text-[#8A2C17]'
                                : 'text-[#5A5247]'
                            }`}
                          >
                            {activeDraft.note.length} / {NOTE_SOFT_LIMIT}
                          </span>
                        </div>
                        <input
                          id="field-note"
                          type="text"
                          value={activeDraft.note}
                          placeholder='e.g. "He knew how to listen to the sea and fix any watch."'
                          onChange={(e) => updateDraft((d) => ({ ...d, note: e.target.value }))}
                          className="qm-input font-body"
                        />
                      </div>

                      {/* Main Portrait Dropzone */}
                      <div className="flex flex-col gap-2">
                        <span className="font-body text-[0.875rem] font-medium text-[#1C1A17]">
                          Main portrait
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
                          className={`bg-[#FBF9F4] border rounded-[14px] p-4 sm:p-5 shadow-[var(--shadow-card)] transition-colors ${
                            fieldErrors.portrait !== undefined
                              ? 'border-[#C97A63] bg-[#FDF2EE]'
                              : portraitDragOver
                                ? 'border-[#7A4E2D] border-2'
                                : 'border-[#8C8272]'
                          }`}
                        >
                          {activeDraft.portrait !== null && portraitPreviewUrl !== null ? (
                            <div className="flex flex-row items-center gap-4 sm:gap-5">
                              <div className="w-[72px] h-[88px] sm:w-[152px] sm:h-[176px] p-1 sm:p-2 bg-[#F5F0E6] border border-[#D9D0BE] rounded-[10px] shrink-0 shadow-[0_6px_18px_rgba(28,26,23,0.06)]">
                                <img
                                  src={portraitPreviewUrl}
                                  alt="Uploaded portrait preview"
                                  className="w-full h-full object-cover object-top rounded-[6px]"
                                />
                              </div>
                              <div className="flex-1 flex flex-col gap-2 sm:gap-3 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => portraitInputRef.current?.click()}
                                  className="qm-btn-secondary self-start rounded-[10px] px-4 cursor-pointer"
                                >
                                  Replace Photo
                                </button>
                                {/* Mobile progressive disclosure for technical file details */}
                                <details className="sm:hidden text-[#5A5247]">
                                  <summary className="cursor-pointer font-body text-[0.8125rem] font-medium text-[#5A5247] hover:text-[#1C1A17] select-none py-1">
                                    File details
                                  </summary>
                                  <p className="mt-1 font-body text-[0.8125rem] text-[#5A5247] leading-relaxed break-words">
                                    Original file preserved without compression ·{' '}
                                    {activeDraft.portrait.filename} ·{' '}
                                    <span className="tabular-nums">
                                      {formatByteSize(activeDraft.portrait.bytes.byteLength)}
                                    </span>
                                  </p>
                                </details>
                                {/* Desktop metadata inline */}
                                <p className="hidden sm:block font-body text-[0.8125rem] text-[#5A5247] leading-relaxed break-words">
                                  Original file preserved without compression ·{' '}
                                  {activeDraft.portrait.filename} ·{' '}
                                  <span className="tabular-nums">
                                    {formatByteSize(activeDraft.portrait.bytes.byteLength)}
                                  </span>
                                </p>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5 py-1">
                              <div className="flex flex-col gap-1">
                                <span className="font-body text-[0.9375rem] font-medium text-[#1C1A17]">
                                  Drop a portrait photograph here, or choose a file
                                </span>
                                <span className="font-body text-[0.8125rem] text-[#5A5247]">
                                  Original file preserved without compression
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => portraitInputRef.current?.click()}
                                className="qm-btn-secondary rounded-[10px] px-4 shrink-0 cursor-pointer"
                              >
                                Choose Photo
                              </button>
                            </div>
                          )}
                        </div>
                        <FieldError message={fieldErrors.portrait} />
                      </div>

                      {/* Voice Note Dropzone */}
                      <div className="flex flex-col gap-2">
                        <span className="font-body text-[0.875rem] font-medium text-[#1C1A17]">
                          Voice note{' '}
                          <span className="font-normal text-[#5A5247]">(optional, 15–90 sec)</span>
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
                          className={`bg-[#FBF9F4] border border-dashed rounded-[14px] p-4 sm:p-5 flex flex-col gap-3.5 sm:gap-4 shadow-[var(--shadow-card)] transition-colors ${
                            voiceDragOver ? 'border-[#7A4E2D] border-2' : 'border-[#8C8272]'
                          }`}
                        >
                          {activeDraft.voice !== null && voicePreviewUrl !== null ? (
                            <>
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="flex flex-col gap-0.5 min-w-0">
                                  <span className="font-body text-[0.9375rem] font-medium text-[#1C1A17] truncate">
                                    Voice recording · {formatDuration(activeDraft.voice.durationSec)}
                                  </span>
                                  <span className="hidden sm:inline font-body text-[0.8125rem] text-[#5A5247] tabular-nums truncate">
                                    {activeDraft.voice.filename} ·{' '}
                                    {formatByteSize(activeDraft.voice.bytes.byteLength)} · Original
                                    audio preserved
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => voiceInputRef.current?.click()}
                                    className="qm-btn-secondary rounded-[10px] px-4 cursor-pointer"
                                  >
                                    Replace
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateDraft((d) => ({ ...d, voice: null }), true)
                                    }
                                    className="qm-btn-ghost rounded-[10px] px-3 text-[#5A5247] hover:text-[#8A2C17] cursor-pointer"
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                              <audio
                                controls
                                preload="metadata"
                                src={voicePreviewUrl}
                                className="w-full h-10"
                              />
                              <details className="sm:hidden text-[#5A5247]">
                                <summary className="cursor-pointer font-body text-[0.8125rem] font-medium text-[#5A5247] hover:text-[#1C1A17] select-none py-1">
                                  Details
                                </summary>
                                <p className="mt-1 font-body text-[0.8125rem] text-[#5A5247] leading-relaxed break-words">
                                  {activeDraft.voice.filename} ·{' '}
                                  <span className="tabular-nums">
                                    {formatByteSize(activeDraft.voice.bytes.byteLength)}
                                  </span>{' '}
                                  · Original audio preserved
                                </p>
                              </details>
                              <div className="flex flex-col gap-1.5">
                                <label
                                  htmlFor="field-voice-transcript"
                                  className="font-body text-[0.875rem] font-medium text-[#1C1A17]"
                                >
                                  Transcript{' '}
                                  <span className="font-normal text-[#5A5247]">(optional)</span>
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
                                  className="qm-textarea font-body"
                                />
                              </div>
                            </>
                          ) : (
                            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3.5">
                              <div className="flex flex-col gap-1">
                                <span className="font-body text-[0.9375rem] font-medium text-[#1C1A17]">
                                  Drop an audio clip here, or choose a file
                                </span>
                                <span className="font-body text-[0.8125rem] text-[#5A5247]">
                                  Even a brief voice clip from an old video or message is priceless.
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => voiceInputRef.current?.click()}
                                className="qm-btn-secondary rounded-[10px] px-4 shrink-0 cursor-pointer"
                              >
                                Select Audio
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </form>

                    <div className="mt-6 pt-4 border-t border-[#D9D0BE] flex justify-end">
                      <button
                        type="button"
                        onClick={() => setActiveSection('stories')}
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-2 font-body text-[0.9375rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                      >
                        Next: Stories →
                      </button>
                    </div>
                  </div>
                )}

                {/* SECTION 2: STORIES */}
                {activeSection === 'stories' && (
                  <div className="flex flex-col gap-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <h1 className="font-display qm-heading-section text-[#1C1A17] mb-1.5">
                          Stories
                        </h1>
                        <p className="font-body text-[0.9375rem] text-[#5A5247]">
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
                        className="qm-btn-secondary rounded-[10px] px-4 cursor-pointer"
                      >
                        + Add Story
                      </button>
                    </div>

                    {activeDraft.stories.length === 0 ? (
                      <div className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-5 sm:p-6 font-body text-[0.9375rem] text-[#5A5247]">
                        No chapters added yet. Tap &ldquo;+ Add Story&rdquo; to preserve a memory
                        or family anecdote.
                      </div>
                    ) : (
                      activeDraft.stories.map((story, idx) => (
                        <article
                          key={story.id}
                          className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-6 flex flex-col gap-4"
                        >
                          <div className="flex items-center justify-between gap-4">
                            <span className="font-body text-[14px] font-semibold text-[#5A5247] tabular-nums">
                              Chapter {idx + 1}
                            </span>
                            <div className="flex items-center gap-3">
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
                                  className="font-body text-[13px] font-medium text-[#5A5247] hover:text-[#1C1A17] cursor-pointer"
                                >
                                  Move up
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
                                  className="font-body text-[13px] font-medium text-[#5A5247] hover:text-[#1C1A17] cursor-pointer"
                                >
                                  Move down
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
                                className="font-body text-[13px] font-medium text-[#5A5247] hover:text-[#8A2C17] cursor-pointer"
                              >
                                Remove
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <label className="flex flex-col gap-1.5">
                              <span className="font-body text-[14px] font-medium text-[#1C1A17]">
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
                                className="qm-input font-body"
                              />
                            </label>

                            <label className="flex flex-col gap-1.5">
                              <span className="font-body text-[14px] font-medium text-[#1C1A17]">
                                Chapter title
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
                                className="qm-input font-body text-base sm:text-[15px] text-[#1C1A17]"
                              />
                            </label>
                          </div>

                          <label className="flex flex-col gap-1.5">
                            <span className="font-body text-[0.875rem] font-medium text-[#1C1A17]">
                              Story text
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
                              className="qm-textarea font-body text-[#1C1A17]"
                            />
                          </label>
                        </article>
                      ))
                    )}

                    <div className="pt-4 border-t border-[#D9D0BE] flex justify-end">
                      <button
                        type="button"
                        onClick={() => setActiveSection('photos')}
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-2 font-body text-[0.9375rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                      >
                        Next: Photos →
                      </button>
                    </div>
                  </div>
                )}

                {/* SECTION 3: PHOTOS */}
                {activeSection === 'photos' && (
                  <div className="flex flex-col gap-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <h1 className="font-display qm-heading-section text-[#1C1A17] mb-1.5">
                          Photos
                        </h1>
                        <p className="font-body text-[0.9375rem] text-[#5A5247]">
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
                        className="qm-btn-secondary rounded-[10px] px-4 cursor-pointer"
                      >
                        + Add Photograph
                      </button>
                    </div>

                    {activeDraft.photos.length === 0 ? (
                      <div className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-5 sm:p-6 font-body text-[0.9375rem] text-[#5A5247]">
                        No photographs added yet. Tap &ldquo;+ Add Photograph&rdquo; to attach
                        family frames.
                      </div>
                    ) : (
                      activeDraft.photos.map((photo, idx) => (
                        <article
                          key={photo.id}
                          className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-6 flex flex-col gap-4"
                        >
                          <div className="flex items-center justify-between gap-4">
                            <span className="font-body text-[13px] text-[#5A5247] truncate">
                              Plate {idx + 1} · {photo.filename} ·{' '}
                              <span className="tabular-nums">
                                {formatByteSize(photo.bytes.byteLength)}
                              </span>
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
                              className="font-body text-[13px] font-medium text-[#5A5247] hover:text-[#8A2C17] shrink-0 cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>

                          {photoPreviewUrls[photo.path] !== undefined && (
                            <img
                              src={photoPreviewUrls[photo.path]}
                              alt={photo.people || photo.filename}
                              className="w-full max-h-60 object-contain rounded-lg border border-[#D9D0BE] bg-[#EFEAE0]"
                            />
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <label className="flex flex-col gap-1.5">
                              <span className="font-body text-[14px] font-medium text-[#1C1A17]">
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
                                className="qm-input font-body"
                              />
                            </label>

                            <label className="flex flex-col gap-1.5">
                              <span className="font-body text-[14px] font-medium text-[#1C1A17]">
                                People &amp; place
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
                                className="qm-input font-body"
                              />
                            </label>
                          </div>

                          <label className="flex flex-col gap-1.5">
                            <span className="font-body text-[14px] font-medium text-[#1C1A17]">
                              Story behind this frame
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
                              className="qm-textarea font-body"
                            />
                          </label>
                        </article>
                      ))
                    )}

                    <div className="pt-4 border-t border-[#D9D0BE] flex justify-end">
                      <button
                        type="button"
                        onClick={() => setActiveSection('links')}
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-2 font-body text-[0.9375rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                      >
                        Next: Links →
                      </button>
                    </div>
                  </div>
                )}

                {/* SECTION 4: LINKS */}
                {activeSection === 'links' && (
                  <div className="flex flex-col gap-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <h1 className="font-display qm-heading-section text-[#1C1A17] mb-1.5">
                          Links
                        </h1>
                        <p className="font-body text-[0.9375rem] text-[#5A5247]">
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
                        className="qm-btn-secondary rounded-[10px] px-4 cursor-pointer"
                      >
                        + Add Link
                      </button>
                    </div>

                    {activeDraft.links.length === 0 ? (
                      <div className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-5 sm:p-6 font-body text-[0.9375rem] text-[#5A5247]">
                        No external links added yet.
                      </div>
                    ) : (
                      activeDraft.links.map((link, idx) => {
                        const errKey = `link:${link.id}`;
                        return (
                          <article
                            key={link.id}
                            className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-6 flex flex-col gap-4"
                          >
                            <div className="flex items-center justify-between gap-4">
                              <span className="font-body text-[14px] font-semibold text-[#5A5247] tabular-nums">
                                Link {idx + 1}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  clearFieldError(errKey);
                                  updateDraft(
                                    (d) => ({
                                      ...d,
                                      links: d.links.filter((l) => l.id !== link.id),
                                    }),
                                    true,
                                  );
                                }}
                                className="font-body text-[13px] font-medium text-[#5A5247] hover:text-[#8A2C17] cursor-pointer"
                              >
                                Remove
                              </button>
                            </div>

                            <label className="flex flex-col gap-1.5">
                              <span className="font-body text-[14px] font-medium text-[#1C1A17]">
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
                                className="qm-input font-body"
                              />
                            </label>

                            <div className="flex flex-col gap-1.5">
                              <label
                                htmlFor={`link-url-${link.id}`}
                                className="font-body text-[14px] font-medium text-[#1C1A17]"
                              >
                                URL (https:// or http://)
                              </label>
                              <input
                                id={`link-url-${link.id}`}
                                type="url"
                                value={link.url}
                                aria-invalid={fieldErrors[errKey] !== undefined}
                                placeholder="https://archive.example.org/family-record"
                                onChange={(e) => {
                                  clearFieldError(errKey);
                                  updateDraft((d) => ({
                                    ...d,
                                    links: d.links.map((l) =>
                                      l.id === link.id ? { ...l, url: e.target.value } : l,
                                    ),
                                  }));
                                }}
                                className="qm-input font-body"
                              />
                              <FieldError message={fieldErrors[errKey]} />
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                )}

                {activeDraftOnChainRecord !== null &&
                  session.activeAddress !== null &&
                  activeDraftOnChainRecord.status !== RELIC_STATUS_REVOKED && (
                    <div className="mt-8">
                      <StewardshipSuccessionPanel
                        record={activeDraftOnChainRecord}
                        claim={claimsByRelicId[activeDraftOnChainRecord.relicId] ?? null}
                        pendingKeeper={
                          pendingKeeperByRelicId[activeDraftOnChainRecord.relicId] ?? ZERO_ADDRESS
                        }
                        context={{
                          registry,
                          activeAddress: session.activeAddress,
                          chainName: networkConfig.chainName,
                          getSigner: getStewardshipSigner,
                          onRefresh: reloadOnChainShelf,
                        }}
                      />
                    </div>
                  )}
              </>
            )}
          </main>

          {/* STICKY RIGHT LIVE COVER PREVIEW (≥1280px) */}
          {activeDraft !== null &&
            selectedRemoteRelic === null &&
            selectedGuardianRelic === null &&
            !acceptOfferOpen && (
            <aside
              aria-label="Live cover preview"
              className="hidden xl:flex flex-col gap-3 w-[360px] shrink-0 sticky top-24"
            >
              <span className="font-body text-[13px] font-medium text-[#5A5247] px-1">
                Live cover preview
              </span>

              <div className="bg-[#F5F0E6] border border-[#D9D0BE] rounded-xl p-6 shadow-[0_10px_28px_rgba(28,26,23,0.06)] flex flex-col items-center text-center gap-4">
                <div className="w-[184px] aspect-[4/5] p-2.5 bg-[#FBF9F4] border border-[#D9D0BE] rounded-[2px] sunlit-print-shadow">
                  {portraitPreviewUrl !== null ? (
                    <img
                      src={portraitPreviewUrl}
                      alt={activeDraft.fullName || 'Monument portrait preview'}
                      className="w-full h-full object-cover object-top"
                    />
                  ) : (
                    <div className="w-full h-full bg-[#EFEAE0] flex items-center justify-center px-3 text-center font-body text-[13px] text-[#5A5247]">
                      Portrait appears here
                    </div>
                  )}
                </div>

                <div className="flex flex-col items-center gap-1 w-full">
                  <span className="font-label text-[11px] tracking-[0.14em] uppercase text-[#5A5247] tabular-nums">
                    {activeDraft.sealedMeta !== undefined
                      ? `ARCHIVE NO. ${String(activeDraft.sealedMeta.relicId).padStart(3, '0')}`
                      : 'ARCHIVE DRAFT'}
                  </span>
                  {previewDatesLabel.length > 0 && (
                    <span className="font-body text-[13px] text-[#5A5247]">
                      {previewDatesLabel}
                    </span>
                  )}
                  <h2 className="font-display text-[24px] leading-snug text-[#1C1A17] text-balance break-words w-full mt-0.5">
                    {activeDraft.fullName.trim().length > 0
                      ? activeDraft.fullName.trim()
                      : 'Full name'}
                  </h2>
                  {activeDraft.note.trim().length > 0 && (
                    <p className="font-headline italic text-[15px] leading-relaxed text-[#5A5247] text-pretty line-clamp-2 mt-0.5">
                      {activeDraft.note.trim()}
                    </p>
                  )}
                </div>

                {activeDraft.voice !== null && (
                  <div className="w-full border-t border-[#D9D0BE] pt-3 flex items-center justify-center gap-2 text-[#5A5247]">
                    <span
                      className="w-6 h-6 rounded-full border border-[#8C8272] flex items-center justify-center"
                      aria-hidden="true"
                    >
                      <svg className="w-2.5 h-2.5 ml-0.5" viewBox="0 0 10 12" fill="currentColor">
                        <path d="M1 1.5L9 6L1 10.5V1.5Z" />
                      </svg>
                    </span>
                    <span className="font-body text-[13px] tabular-nums">
                      Voice note · {formatDuration(activeDraft.voice.durationSec)}
                    </span>
                  </div>
                )}

                <div className="w-full border-t border-[#D9D0BE] pt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 font-body text-[12px] text-[#5A5247]">
                  {previewDrawerLinks.map((label, idx) => (
                    <span key={label} className="inline-flex items-center gap-2">
                      {idx > 0 && <span aria-hidden="true">·</span>}
                      <span>{label}</span>
                    </span>
                  ))}
                </div>
              </div>

              <p className="font-body text-[13px] text-[#5A5247] px-1">
                Optional sections stay hidden until you add them.
              </p>
            </aside>
          )}
        </div>
      </div>

      {/* STICKY THUMB-ZONE ACTION BAR (< 768px) */}
      {isEditingLocalDraft && (
        <div
          aria-label="Monument actions"
          className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-[#FBF9F4]/92 backdrop-blur-md border-t border-[#D9D0BE] px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] shadow-[0_-6px_24px_rgba(28,26,23,0.06)]"
        >
          <div className="grid grid-cols-2 gap-3 max-w-lg mx-auto">
            <button
              type="button"
              onClick={() => setMobilePreviewOpen(true)}
              className="qm-btn-secondary w-full rounded-full px-4 cursor-pointer"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={() => void handleProceedToSeal()}
              className="qm-btn-primary w-full rounded-full px-4 cursor-pointer"
            >
              Review &amp; Seal
            </button>
          </div>
        </div>
      )}
    </SunlitCanvas>
  );
}
