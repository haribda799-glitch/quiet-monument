import { useEffect, useState } from 'react';
import type { RelicManifest } from '@quiet-monument/crypto-core';
import { buildArweaveGatewayUrl, getActiveNetworkConfig } from '../config/network.js';
import type { OwnershipDeedMetadata } from '../data/exampleRelic.js';
import { downloadRemembranceIcs, hasRemembranceDates } from '../services/calendarIcs.js';
import { getVisibleDrawerTabs, type DrawerTabId } from '../services/drawerTabs.js';
import { ShareFamilyPassAction } from './ShareFamilyPassAction.js';

function isIllustrativeExampleUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.endsWith('.example') || host === 'example.com' || host === 'example.org';
  } catch {
    return false;
  }
}

export interface ArchivalDrawerProps {
  open: boolean;
  activeTab: DrawerTabId;
  onSelectTab: (tab: DrawerTabId) => void;
  onClose: () => void;
  manifest: RelicManifest;
  mediaUrls: Record<string, string>;
  deed: OwnershipDeedMetadata;
  relicId: string;
  familyPassUrl?: string;
  onDownloadEncryptedArchive?: () => void;
}

/**
 * Calm slide-over archival paper sheet (`max-width: 540px`, `#FAF8F3`)
 * matching `sunlit_archival_herbarium_stories_drawer/code.html`.
 */
export function ArchivalDrawer({
  open,
  activeTab,
  onSelectTab,
  onClose,
  manifest,
  mediaUrls,
  deed,
  relicId,
  familyPassUrl,
  onDownloadEncryptedArchive,
}: ArchivalDrawerProps) {
  const [techOpen, setTechOpen] = useState(false);
  const [icsSaved, setIcsSaved] = useState(false);

  const visibleTabs = getVisibleDrawerTabs(manifest);
  const resolvedTab: DrawerTabId = visibleTabs.some((t) => t.id === activeTab)
    ? activeTab
    : (visibleTabs[0]?.id ?? 'deed');

  useEffect(() => {
    if (!open) {
      setTechOpen(false);
      setIcsSaved(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const showCalendarButton = hasRemembranceDates(manifest.core);

  const handleSaveDates = () => {
    const emitted = downloadRemembranceIcs(manifest, { relicId });
    if (emitted) {
      setIcsSaved(true);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Archival records sheet"
    >
      {/* Single clean warm cotton veil directly over the live MonumentView */}
      <div
        className="fixed inset-0 bg-cotton/75 backdrop-blur-[1.5px] transition-opacity duration-state-change"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Right slide-over archival paper sheet */}
      <aside className="relative z-50 w-full max-w-[540px] qm-viewport-locked bg-archival-sheet border-l border-archival-rule drawer-sheet-shadow flex flex-col">
        {/* Non-scrolling top tab header */}
        <header className="shrink-0 flex items-center justify-between border-b border-archival-rule px-4 sm:px-8 pt-4 sm:pt-6 pb-3 sm:pb-4 gap-3">
          <nav
            aria-label="Sheet sections"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 sm:gap-gutter-sm text-light-on-surface-variant min-w-0"
          >
            {visibleTabs.map((tab, index) => {
              const isActive = tab.id === resolvedTab;
              return (
                <span key={tab.id} className="inline-flex items-center gap-2.5 sm:gap-gutter-sm">
                  {index > 0 && (
                    <span aria-hidden="true" className="font-body text-body-md">
                      ·
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectTab(tab.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex items-center min-h-[40px] font-body text-[14px] sm:text-body-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer ${
                      isActive
                        ? 'text-light-on-surface underline underline-offset-4'
                        : 'text-light-on-surface-variant hover:text-light-on-surface'
                    }`}
                  >
                    {tab.label}
                  </button>
                </span>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center min-h-[44px] px-1 font-body text-[14px] sm:text-body-md text-light-on-surface-variant hover:text-light-on-surface transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer"
          >
            Close ×
          </button>
        </header>

        {/* Independently scrollable content body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-5 sm:py-6">
          {resolvedTab === 'stories' && manifest.stories !== undefined && (
            <section className="flex flex-col">
              <p className="font-label text-label-sm uppercase text-light-on-surface-variant mb-gutter-lg">
                ARCHIVAL NOTES · EDITION {manifest.relic_meta.edition}
              </p>

              {manifest.stories.map((story, idx) => (
                <div key={story.id}>
                  {idx > 0 && (
                    <div
                      className="w-full border-t border-light-outline my-gutter-lg"
                      aria-hidden="true"
                    />
                  )}
                  <article className="min-w-0">
                    <h2 className="font-display text-[28px] leading-[34px] sm:text-display-lg-mobile text-light-on-surface text-balance break-words [overflow-wrap:anywhere] mb-gutter-xs">
                      {story.title}
                    </h2>
                    {story.period_display.trim().length > 0 && (
                      <p className="font-label text-label-sm text-light-on-surface-variant break-words mb-gutter-md">
                        {story.period_display}
                      </p>
                    )}
                    <p className="font-headline text-[17px] sm:editorial-prose leading-[1.7] text-light-on-surface text-pretty whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                      {story.text}
                    </p>
                  </article>
                </div>
              ))}
            </section>
          )}

          {resolvedTab === 'photos' && manifest.photos !== undefined && (
            <section className="flex flex-col gap-gutter-lg">
              <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                PHOTOGRAPHIC PLATES · {manifest.photos.length}{' '}
                {manifest.photos.length === 1 ? 'ITEM' : 'ITEMS'}
              </p>

              {manifest.photos.map((photo) => {
                const photoPath = photo.restored_path ?? photo.original_path;
                const photoUrl = mediaUrls[photoPath] ?? mediaUrls[photo.original_path];
                return (
                  <figure key={photo.id} className="flex flex-col gap-gutter-sm">
                    {photoUrl !== undefined && (
                      <img
                        src={photoUrl}
                        alt={photo.people.trim().length > 0 ? photo.people : photo.date_display}
                        className="w-full aspect-[3/2] object-cover object-[50%_25%] rounded-sm border border-light-outline shadow-[0_2px_10px_rgba(30,29,27,0.05)] bg-cotton-inset"
                      />
                    )}
                    <figcaption className="flex flex-col gap-gutter-xs">
                      {(photo.people.trim().length > 0 || photo.date_display.trim().length > 0) && (
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          {[photo.people, photo.date_display]
                            .filter((part) => part.trim().length > 0)
                            .join(' · ')}
                        </span>
                      )}
                      {photo.story.trim().length > 0 && (
                        <span className="font-body text-body-md text-light-on-surface text-pretty">
                          {photo.story}
                        </span>
                      )}
                    </figcaption>
                  </figure>
                );
              })}
            </section>
          )}

          {resolvedTab === 'links' && manifest.links !== undefined && (
            <section className="flex flex-col gap-gutter-md">
              <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                FAMILY ARCHIVE CONNECTIONS
              </p>
              <div className="border-t border-light-outline pt-gutter-md flex flex-col gap-gutter-md">
                {manifest.links.map((link) => {
                  const isDemo = isIllustrativeExampleUrl(link.url);
                  if (isDemo) {
                    return (
                      <div
                        key={link.id}
                        className="flex flex-col gap-gutter-xs rounded-sm border border-archival-rule bg-cotton/70 px-3.5 py-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-headline editorial-prose text-light-on-surface">
                            {link.label}
                          </span>
                          <span className="font-label text-[11px] uppercase tracking-[0.08em] text-light-on-surface-variant border border-archival-rule rounded-full px-2.5 py-0.5 bg-archival-sheet">
                            Illustrative example
                          </span>
                        </div>
                        <span className="font-label text-label-sm text-light-on-surface-variant break-all">
                          {link.url}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <a
                      key={link.id}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex flex-col gap-gutter-xs font-headline editorial-prose text-light-on-surface hover:text-light-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
                    >
                      <span className="underline underline-offset-4 decoration-hairline">
                        {link.label}
                      </span>
                      <span className="font-label text-label-sm text-light-on-surface-variant break-all">
                        {link.url}
                      </span>
                    </a>
                  );
                })}
              </div>
            </section>
          )}

          {resolvedTab === 'deed' && (
            <section className="flex flex-col gap-gutter-md">
              <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                ARCHIVAL DEED · NO. {deed.archiveNumber}
              </p>
              <h2 className="font-display text-display-lg-mobile text-light-on-surface">
                Certificate of Stewardship
              </h2>
              <p className="font-headline editorial-prose text-light-on-surface-variant text-pretty">
                Preserved as Edition {manifest.relic_meta.edition} in private archival format with
                {` ${deed.dualArchivingLabel.toLowerCase()} `}
                for future generations.
              </p>

              <div className="border-t border-light-outline pt-gutter-md flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  ARCHIVE NO.: {deed.archiveNumber}
                </span>
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  KEEPER: {deed.keeperDisplay.toUpperCase()}
                </span>
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  EDITION: {String(manifest.relic_meta.edition).padStart(2, '0')} ·{' '}
                  {deed.statusLabel.toUpperCase()}
                </span>
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  REPLICATION: {deed.dualArchivingLabel.toUpperCase()}
                </span>
              </div>

              {familyPassUrl !== undefined && (
                <div className="border-t border-light-outline pt-gutter-md flex flex-col gap-gutter-xs">
                  <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                    SHARE WITH FAMILY
                  </p>
                  <ShareFamilyPassAction
                    fullName={manifest.core.full_name}
                    familyPassUrl={familyPassUrl}
                    variant="quiet"
                  />
                </div>
              )}

              {/* Collapsed-by-default technical verification section (explicitly permitted by policy) */}
              <div className="border-t border-light-outline pt-gutter-md mt-gutter-sm">
                <button
                  type="button"
                  aria-expanded={techOpen}
                  onClick={() => setTechOpen((prev) => !prev)}
                  className="font-label text-label-sm uppercase text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm cursor-pointer"
                >
                  {techOpen
                    ? 'Hide Technical Verification Details −'
                    : 'Technical Verification Details +'}
                </button>

                {techOpen && (
                  <dl className="mt-gutter-md p-gutter-md bg-cotton border border-archival-rule rounded-sm flex flex-col gap-gutter-sm">
                    <div>
                      <dt className="font-label text-label-sm text-light-on-surface-variant">
                        BASE REGISTRY ID
                      </dt>
                      <dd className="font-label text-label-lg text-light-on-surface break-all">
                        {deed.registryAddress !== undefined && deed.registryExplorerUrl !== undefined ? (
                          <>
                            #{deed.registryRelicId}{' '}
                            <span className="text-light-on-surface-variant">·</span>{' '}
                            <a
                              href={deed.registryExplorerUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline underline-offset-4 hover:text-light-primary transition-colors"
                            >
                              {getActiveNetworkConfig().chainName} · {deed.registryAddress.slice(0, 6)}…
                              {deed.registryAddress.slice(-4)} ↗
                            </a>
                          </>
                        ) : (
                          <>
                            #{deed.registryRelicId} ({deed.networkLabel})
                          </>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-label text-label-sm text-light-on-surface-variant">
                        CONTENT HASH (SHA-256)
                      </dt>
                      <dd className="font-label text-label-lg text-light-on-surface break-all">
                        {deed.contentHash}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-label text-label-sm text-light-on-surface-variant">
                        PRIMARY ARCHIVE
                      </dt>
                      <dd className="font-label text-label-lg text-light-on-surface break-all">
                        {(() => {
                          const gatewayUrl =
                            deed.primaryGatewayUrl ??
                            buildArweaveGatewayUrl(
                              deed.primaryUri,
                              getActiveNetworkConfig().arweaveGatewayUrl,
                            );
                          if (gatewayUrl !== null) {
                            return (
                              <a
                                href={gatewayUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline underline-offset-4 hover:text-light-primary transition-colors"
                              >
                                {deed.primaryUri} ↗
                              </a>
                            );
                          }
                          return deed.primaryUri;
                        })()}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-label text-label-sm text-light-on-surface-variant">
                        BACKUP MIRROR
                      </dt>
                      <dd className="font-label text-label-lg text-light-on-surface break-all">
                        {deed.mirrorUri || 'Not synced yet'}
                      </dd>
                    </div>
                    {deed.loadedFrom !== undefined && (
                      <div>
                        <dt className="font-label text-label-sm text-light-on-surface-variant">
                          SOURCE
                        </dt>
                        <dd className="font-label text-label-lg text-light-on-surface">
                          {deed.loadedFrom === 'mirror' ? '0G Backup Mirror' : 'Arweave'}
                        </dd>
                      </div>
                    )}
                    {onDownloadEncryptedArchive !== undefined && (
                      <div className="pt-gutter-sm border-t border-archival-rule">
                        <button
                          type="button"
                          onClick={onDownloadEncryptedArchive}
                          className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-2 font-label text-label-sm text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
                        >
                          Download Encrypted Archive (.relic.enc)
                        </button>
                      </div>
                    )}
                  </dl>
                )}
              </div>
            </section>
          )}
        </div>

        {/* Dedicated bottom footer — never clipped at viewport bottom */}
        {showCalendarButton && (
          <footer className="shrink-0 border-t border-archival-rule px-4 sm:px-8 py-4 sm:py-5 bg-archival-sheet flex items-center justify-between gap-gutter-md">
            <button
              type="button"
              onClick={handleSaveDates}
              className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-gutter-sm border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-2 text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
            >
              <span className="font-label text-label-lg">
                {icsSaved ? 'Remembrance dates ready' : 'Save Remembrance Dates (.ics)'}
              </span>
            </button>
          </footer>
        )}
      </aside>
    </div>
  );
}
