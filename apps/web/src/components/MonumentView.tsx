import { useEffect, useRef, useState } from 'react';
import type { RelicManifest } from '@quiet-monument/crypto-core';
import type { OwnershipDeedMetadata } from '../data/exampleRelic.js';
import { AppLink } from '../router.js';
import { getVisibleDrawerTabs, type DrawerTabId } from '../services/drawerTabs.js';
import { ArchivalDrawer } from './ArchivalDrawer.js';
import { RemembranceRitual } from './RemembranceRitual.js';
import { SunlitCanvas } from './SunlitCanvas.js';

export interface MonumentBackLink {
  label: string;
  ariaLabel?: string;
  to?: string;
  onClick?: () => void;
}

export interface MonumentViewProps {
  manifest: RelicManifest;
  mediaUrls: Record<string, string>;
  deed: OwnershipDeedMetadata;
  relicId: string;
  onDownloadEncryptedArchive?: () => void;
  /** Optional handler to show a quiet archival return link in workspace preview mode. */
  onReturnToWorkspace?: () => void;
  /** Optional quiet archival top-left back navigation (e.g. `← Back to Home` on `/example`). */
  backLink?: MonumentBackLink;
  /** Optional in-memory Family Pass URL for sharing a live unlocked monument (omitted on `/example` and previews). */
  familyPassUrl?: string;
  /** Renders gracefully inside a scrollable mobile bottom sheet without locking height to 100dvh. */
  embeddedInSheet?: boolean;
}

function formatClock(totalSeconds: number): string {
  const whole = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Primary Monument Cover (`h-[100dvh] overflow-hidden` across desktop, tablet, and mobile).
 * Displays ONLY Portrait, ARCHIVE NO. XXX, Dates, Name, Note, optional Voice trigger,
 * isolated Hold-to-Remember ritual, and whisper-quiet bottom drawer links.
 */
export function MonumentView({
  manifest,
  mediaUrls,
  deed,
  relicId,
  onDownloadEncryptedArchive,
  onReturnToWorkspace,
  backLink,
  familyPassUrl,
  embeddedInSheet = false,
}: MonumentViewProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTabId>('stories');
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0);
  const [remainingSec, setRemainingSec] = useState<number>(
    manifest.core.voice?.duration_sec ?? 0,
  );
  const [showTranscript, setShowTranscript] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  const portraitPath = manifest.core.portrait.restored_path ?? manifest.core.portrait.original_path;
  const portraitSrc = mediaUrls[portraitPath] ?? mediaUrls[manifest.core.portrait.original_path];

  const voice = manifest.core.voice;
  const voicePath = voice !== undefined ? (voice.cleaned_path ?? voice.original_path) : undefined;
  const voiceSrc =
    voice !== undefined && voicePath !== undefined
      ? (mediaUrls[voicePath] ?? mediaUrls[voice.original_path])
      : undefined;

  useEffect(() => {
    setRemainingSec(voice?.duration_sec ?? 0);
    setAudioProgress(0);
    setIsPlaying(false);
    setShowTranscript(false);
  }, [voice?.duration_sec, voiceSrc]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (audio !== null) {
        audio.pause();
      }
    };
  }, []);

  const toggleVoicePlayback = async () => {
    const audio = audioRef.current;
    if (audio === null) {
      return;
    }
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }
    try {
      await audio.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const visibleTabs = getVisibleDrawerTabs(manifest);

  const resolvedBackLink: MonumentBackLink | null =
    embeddedInSheet
      ? null
      : backLink !== undefined
        ? backLink
        : onReturnToWorkspace !== undefined
          ? {
              label: '← Return to Workspace',
              ariaLabel: 'Return to Workspace',
              onClick: onReturnToWorkspace,
            }
          : null;
  const ghostBackLinkClass =
    'inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-3.5 -ml-2 rounded-full bg-transparent font-body text-[0.875rem] font-medium text-[#6E655B] hover:text-[#2A2621] hover:bg-[#2A2621]/[0.05] transition-colors duration-200 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] cursor-pointer';
  const portraitImgMaxHClass = embeddedInSheet
    ? 'max-h-[36dvh]'
    : 'max-h-[34dvh] sm:max-h-[54dvh] lg:max-h-[60dvh]';
  const spreadGridClass = embeddedInSheet
    ? 'w-full grid grid-cols-1 items-center gap-3 sm:gap-gutter-xl'
    : 'w-full grid grid-cols-1 md:grid-cols-[auto_minmax(0,440px)] lg:grid-cols-[auto_minmax(0,480px)] items-center md:justify-center gap-3 sm:gap-gutter-xl md:gap-12 lg:gap-14';

  const openDrawerTab = (tabId: DrawerTabId) => {
    setActiveTab(tabId);
    setDrawerOpen(true);
  };

  return (
    <SunlitCanvas
      lockedViewport={!embeddedInSheet}
      embedded={embeddedInSheet}
      className={
        embeddedInSheet
          ? 'px-4 py-5 rounded-[14px]'
          : 'px-4 sm:px-gutter-2xl py-gutter-sm sm:py-gutter-lg'
      }
    >
      {/* Top quiet space or subtle archival back navigation */}
      {resolvedBackLink !== null ? (
        <header className="relative z-20 w-full max-w-5xl mx-auto shrink-0 flex items-center justify-start pt-0.5 sm:pt-1 pb-3 md:pb-5">
          {resolvedBackLink.to !== undefined ? (
            <AppLink
              to={resolvedBackLink.to}
              aria-label={resolvedBackLink.ariaLabel ?? resolvedBackLink.label.replace(/^←\s*/, '')}
              className={ghostBackLinkClass}
            >
              {resolvedBackLink.label}
            </AppLink>
          ) : (
            <button
              type="button"
              aria-label={resolvedBackLink.ariaLabel ?? resolvedBackLink.label.replace(/^←\s*/, '')}
              onClick={resolvedBackLink.onClick}
              className={ghostBackLinkClass}
            >
              {resolvedBackLink.label}
            </button>
          )}
        </header>
      ) : (
        <div className="h-1 shrink-0" aria-hidden="true" />
      )}

      {/* Centered content-hugging 2-column diptych (desktop) / single-viewport stack (mobile) */}
      <main className="relative z-10 w-full max-w-5xl mx-auto my-auto min-h-0 flex items-center justify-center">
        <div className={spreadGridClass}>
          {/* LEFT COLUMN: Content-hugging archival portrait mat + ARCHIVE NO. XXX */}
          <figure
            className={
              embeddedInSheet
                ? 'flex flex-col items-center min-w-0 w-full'
                : 'flex flex-col items-center md:items-start min-w-0 w-full md:w-fit'
            }
          >
            <div
              className={
                embeddedInSheet
                  ? 'w-full max-w-[220px] sm:max-w-[360px] lg:max-w-[400px] flex flex-col items-center'
                  : 'w-full md:w-fit max-w-[220px] sm:max-w-[360px] lg:max-w-[400px] flex flex-col items-center md:items-start'
              }
            >
              {portraitSrc !== undefined ? (
                <div className="inline-block w-fit max-w-full bg-white p-2.5 sm:p-3.5 border border-light-outline sunlit-print-shadow rounded-sm">
                  <img
                    src={portraitSrc}
                    alt={`Portrait of ${manifest.core.full_name}`}
                    className={`block w-auto h-auto max-w-full ${portraitImgMaxHClass} object-contain rounded-[2px]`}
                  />
                </div>
              ) : (
                <div
                  className={
                    embeddedInSheet
                      ? 'w-full bg-white p-2.5 sm:p-3.5 border border-light-outline sunlit-print-shadow rounded-sm'
                      : 'w-full md:w-[260px] lg:w-[300px] bg-white p-2.5 sm:p-3.5 border border-light-outline sunlit-print-shadow rounded-sm'
                  }
                >
                  <div className="w-full aspect-[4/5] rounded-[2px] bg-cotton-inset flex items-center justify-center px-3 text-center font-body text-[0.8125rem] text-light-on-surface-variant">
                    Portrait appears here
                  </div>
                </div>
              )}
              <figcaption className="font-label text-label-sm uppercase text-light-on-surface-variant tabular-nums mt-gutter-sm sm:mt-gutter-md">
                ARCHIVE NO. {deed.archiveNumber}
              </figcaption>
            </div>
          </figure>

          {/* RIGHT COLUMN: Editorial dates, name, note, discreet voice bar, Hold to Remember */}
          <section
            className={
              embeddedInSheet
                ? 'flex flex-col items-center text-center min-w-0 w-full'
                : 'flex flex-col items-center md:items-start text-center md:text-left min-w-0 w-full'
            }
          >
            <p className="font-label text-label-sm uppercase text-light-on-surface-variant tabular-nums mb-1 sm:mb-gutter-md max-w-full break-words">
              {manifest.core.birth_date_display} — {manifest.core.death_date_display}
            </p>

            <h1 className="font-display text-[26px] leading-[32px] sm:text-display-lg-mobile lg:text-display-lg text-light-on-surface text-balance max-w-full break-words [overflow-wrap:anywhere] mb-1.5 sm:mb-gutter-lg">
              {manifest.core.full_name}
            </h1>

            {manifest.core.note !== undefined && manifest.core.note.trim().length > 0 && (
              <p className="font-body text-body-md sm:text-body-lg text-light-on-surface-variant text-pretty max-w-md w-full break-words mb-2.5 sm:mb-gutter-xl line-clamp-2">
                {manifest.core.note}
              </p>
            )}

            {/* Minimal inline voice bar (rendered only when voice exists) */}
            {voice !== undefined && voiceSrc !== undefined && (
              <div className="w-full max-w-sm border-t border-b border-light-outline py-2 sm:py-gutter-md mb-3 sm:mb-gutter-xl text-left">
                <audio
                  ref={audioRef}
                  src={voiceSrc}
                  preload="metadata"
                  onTimeUpdate={(event) => {
                    const el = event.currentTarget;
                    const duration = Number.isFinite(el.duration) && el.duration > 0
                      ? el.duration
                      : voice.duration_sec;
                    if (duration > 0) {
                      const ratio = Math.min(1, el.currentTime / duration);
                      setAudioProgress(ratio * 100);
                      setRemainingSec(Math.max(0, Math.ceil(duration - el.currentTime)));
                    }
                  }}
                  onEnded={() => {
                    setIsPlaying(false);
                    setAudioProgress(0);
                    setRemainingSec(voice.duration_sec);
                  }}
                />
                <div className="flex items-center gap-gutter-md">
                  <button
                    type="button"
                    aria-label={isPlaying ? 'Pause voice note' : 'Play voice note'}
                    onClick={() => {
                      void toggleVoicePlayback();
                    }}
                    className="w-11 h-11 sm:w-10 sm:h-10 rounded-full border border-light-on-surface flex items-center justify-center text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0 cursor-pointer"
                  >
                    {isPlaying ? (
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                        <rect x="2" y="2" width="2.8" height="8" />
                        <rect x="7.2" y="2" width="2.8" height="8" />
                      </svg>
                    ) : (
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                        <path d="M3 1.8L10.2 6L3 10.2V1.8Z" />
                      </svg>
                    )}
                  </button>

                  <div className="flex-1 flex flex-col gap-gutter-xs min-w-0">
                    <div className="flex items-center justify-between gap-gutter-sm">
                      <span className="font-label text-label-lg text-light-on-surface tabular-nums">
                        Voice note · {formatClock(remainingSec)}
                      </span>
                      {typeof voice.transcript === 'string' && voice.transcript.trim().length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowTranscript((prev) => !prev)}
                          className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer"
                        >
                          {showTranscript ? 'Hide note' : 'Read'}
                        </button>
                      )}
                    </div>
                    <div className="w-full h-px bg-light-outline relative overflow-hidden">
                      <div
                        className="h-full bg-light-primary transition-all duration-150"
                        style={{ width: `${audioProgress.toFixed(1)}%` }}
                      />
                    </div>
                    {showTranscript && typeof voice.transcript === 'string' && (
                      <p className="font-body text-[13px] leading-[18px] text-light-on-surface-variant line-clamp-2 pt-gutter-xs">
                        {voice.transcript}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Signature isolated Hold-to-Remember ritual */}
            <div className="w-full max-w-[260px] mx-auto md:mx-0">
              <RemembranceRitual relicKey={relicId} />
            </div>
          </section>
        </div>
      </main>

      {/* Bottom whisper-quiet navigation */}
      <footer className="relative z-10 w-full max-w-5xl mx-auto border-t border-light-outline pt-gutter-xs sm:pt-gutter-md flex justify-center shrink-0">
        <nav
          aria-label="Herbarium archive links"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 sm:gap-gutter-lg text-light-on-surface-variant"
        >
          {visibleTabs.map((tab, index) => (
            <span key={tab.id} className="inline-flex items-center gap-3 sm:gap-gutter-lg">
              {index > 0 && (
                <span aria-hidden="true" className="font-body text-body-md">
                  ·
                </span>
              )}
              <button
                type="button"
                onClick={() => openDrawerTab(tab.id)}
                className="inline-flex items-center min-h-[40px] sm:min-h-[36px] px-0.5 font-body text-[14px] sm:text-body-md hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer"
              >
                {tab.label}
              </button>
            </span>
          ))}
        </nav>
      </footer>

      <ArchivalDrawer
        open={drawerOpen}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onClose={() => setDrawerOpen(false)}
        manifest={manifest}
        mediaUrls={mediaUrls}
        deed={deed}
        relicId={relicId}
        {...(familyPassUrl !== undefined ? { familyPassUrl } : {})}
        {...(onDownloadEncryptedArchive !== undefined ? { onDownloadEncryptedArchive } : {})}
      />
    </SunlitCanvas>
  );
}
