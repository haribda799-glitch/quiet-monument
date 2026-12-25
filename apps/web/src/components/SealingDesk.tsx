import { useEffect, useMemo, useRef, useState } from 'react';
import { toArrayBuffer } from '@quiet-monument/crypto-core';
import {
  buildTxExplorerUrl,
  formatShortAddress,
  getActiveNetworkConfig,
} from '../config/network.js';
import { AppLink, useLocationSearch } from '../router.js';
import {
  getActiveRegistryAdapter,
  validateOptionalSuccessorAddress,
} from '../services/chain.js';
import { downloadBytes } from '../services/download.js';
import { getDraft, listDrafts, type KeeperDraft } from '../services/draftStore.js';
import {
  formatKeeperProviderError,
  useKeeperSession,
} from '../services/keeperAccount.js';
import {
  buildQrMatrix,
  formatRecoveryKeyGroups,
  maskRecoveryKey,
} from '../services/passportFormat.js';
import {
  sealDraftToRegistry,
  type SealDraftResult,
  type SealingProgressStep,
} from '../services/sealingService.js';
import { defaultZeroGMirror } from '../services/storage0g.js';
import { defaultArweaveStorage } from '../services/storageArweave.js';
import { SunlitCanvas } from './SunlitCanvas.js';

/**
 * Sealing & Ownership Deed desk (`/seal`) matching
 * `sunlit_archival_herbarium_sealing_ownership_deed/code.html` with strict zero-PII
 * Trusted Successor override, Local Sandbox dual-replication pipeline, and A4 PDF Passport.
 */
export function SealingDesk() {
  const search = useLocationSearch();
  const requestedDraftId = useMemo(() => {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return params.get('draft');
  }, [search]);

  const registry = useMemo(() => getActiveRegistryAdapter(), []);
  const networkConfig = useMemo(() => getActiveNetworkConfig(), []);
  const session = useKeeperSession();

  const [draft, setDraft] = useState<KeeperDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [successorInput, setSuccessorInput] = useState('');
  const [sealingError, setSealingError] = useState<string | null>(null);
  const [isSealing, setIsSealing] = useState(false);
  const [sealingStep, setSealingStep] = useState<SealingProgressStep | null>(null);
  const [isSwitchingChain, setIsSwitchingChain] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [sealedResult, setSealedResult] = useState<SealDraftResult | null>(null);
  const [revealKey, setRevealKey] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [isDownloadingSavedEnc, setIsDownloadingSavedEnc] = useState(false);
  const resultRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (sealedResult !== null && typeof resultRef.current?.scrollIntoView === 'function') {
      resultRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [sealedResult]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      let loaded: KeeperDraft | null = null;
      if (requestedDraftId !== null) {
        loaded = await getDraft(requestedDraftId);
      }
      if (loaded === null) {
        const all = await listDrafts();
        loaded = all[0] ?? null;
      }
      if (!cancelled) {
        setDraft(loaded);
        if (
          loaded?.sealedMeta?.coGuardian !== undefined &&
          loaded.sealedMeta.coGuardian !== '0x0000000000000000000000000000000000000000'
        ) {
          setSuccessorInput(loaded.sealedMeta.coGuardian);
        }
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [requestedDraftId]);

  const portraitUrl = useMemo(() => {
    if (draft?.portrait === null || draft?.portrait === undefined) return null;
    return URL.createObjectURL(
      new Blob([toArrayBuffer(draft.portrait.bytes)], { type: draft.portrait.mime }),
    );
  }, [draft?.portrait]);

  useEffect(() => {
    return () => {
      if (portraitUrl !== null) URL.revokeObjectURL(portraitUrl);
    };
  }, [portraitUrl]);

  const qrMatrix = useMemo(() => {
    if (sealedResult === null) return null;
    return buildQrMatrix(sealedResult.familyPassUrl);
  }, [sealedResult]);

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
    setSealingError(null);
    setIsSwitchingChain(true);
    try {
      await session.switchToBaseSepolia();
    } catch (err) {
      setSealingError(formatKeeperProviderError(err));
    } finally {
      setIsSwitchingChain(false);
    }
  };

  const handleIssueDeed = async () => {
    if (draft === null || isSealing) return;
    if (!registry.isSandbox) {
      if (session.authProvider === 'missing-config') {
        setSealingError(
          'Set VITE_PRIVY_APP_ID in apps/web/.env to sign in and issue an Ownership Deed.',
        );
        return;
      }
      if (!session.ready || !session.authenticated || session.activeAddress === null) {
        setSealingError('Please sign in as Keeper before issuing an Ownership Deed.');
        return;
      }
    }

    setSealingError(null);
    setIsSealing(true);
    setSealingStep('encrypting');
    try {
      let signer:
        | {
            account: `0x${string}`;
            provider: Awaited<ReturnType<typeof session.getEip1193Provider>>;
          }
        | undefined;

      if (!registry.isSandbox && session.activeAddress !== null) {
        if (!session.isOnTargetChain) {
          setSealingStep('awaiting-signature');
          await session.switchToBaseSepolia();
        }
        const provider = await session.getEip1193Provider();
        signer = { account: session.activeAddress, provider };
        validateOptionalSuccessorAddress(successorInput, session.activeAddress);
      } else {
        validateOptionalSuccessorAddress(successorInput, await registry.getKeeperAddress());
      }

      setSealingStep('encrypting');
      const origin =
        typeof window !== 'undefined' ? window.location.origin : 'https://quietmonument.app';
      const result = await sealDraftToRegistry({
        draft,
        coGuardianInput: successorInput,
        origin,
        adapters: { chain: registry },
        ...(signer !== undefined ? { signer } : {}),
        onProgress: (step) => setSealingStep(step),
      });
      setSealedResult(result);
      setDraft(result.updatedDraft);
      setRevealKey(false);
    } catch (err) {
      setSealingError(formatKeeperProviderError(err));
    } finally {
      setIsSealing(false);
      setSealingStep(null);
    }
  };

  const handleDownloadPassportPdf = async () => {
    if (sealedResult === null || isGeneratingPdf) return;
    setIsGeneratingPdf(true);
    setSealingError(null);
    try {
      const { generatePassportPdf } = await import('../services/passportPdf.js');
      const archiveNum = String(sealedResult.relicId).padStart(3, '0');
      const datesDisplay = `${sealedResult.manifest.core.birth_date_display} — ${sealedResult.manifest.core.death_date_display}`;
      const pdfBytes = await generatePassportPdf({
        fullName: sealedResult.manifest.core.full_name,
        datesDisplay,
        archiveNumber: archiveNum,
        edition: sealedResult.edition,
        sealedAtIso: sealedResult.updatedDraft.sealedMeta?.sealedAtIso ?? new Date().toISOString(),
        familyPassUrl: sealedResult.familyPassUrl,
        dekBase58: sealedResult.dekBase58,
        contentHash: sealedResult.contentHash,
        primaryUri: sealedResult.primaryUri,
        mirrorUri: sealedResult.mirrorUri,
        networkLabel: registry.networkLabel,
      });
      downloadBytes(
        pdfBytes,
        `quiet-monument-passport-${archiveNum}-edition-${sealedResult.edition}.pdf`,
        'application/pdf',
      );
    } catch (err) {
      setSealingError(
        err instanceof Error ? err.message : 'Could not prepare the A4 Passport PDF.',
      );
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleDownloadSavedArchive = async () => {
    if (draft?.sealedMeta === undefined || isDownloadingSavedEnc) return;
    setIsDownloadingSavedEnc(true);
    setSealingError(null);
    try {
      let bytes: Uint8Array;
      try {
        bytes = await defaultArweaveStorage.fetchEncryptedRelic(draft.sealedMeta.primaryUri);
      } catch (primaryErr) {
        if (draft.sealedMeta.mirrorUri.trim().length === 0) {
          throw primaryErr;
        }
        bytes = await defaultZeroGMirror.fetchEncryptedRelic(draft.sealedMeta.mirrorUri);
      }
      const archiveNum = String(draft.sealedMeta.relicId).padStart(3, '0');
      downloadBytes(
        bytes,
        `monument-${archiveNum}-edition-${draft.sealedMeta.edition}.relic.enc`,
        'application/octet-stream',
      );
    } catch (err) {
      setSealingError(
        err instanceof Error
          ? err.message
          : 'Could not retrieve the previously sealed archive.',
      );
    } finally {
      setIsDownloadingSavedEnc(false);
    }
  };

  const handleCopyFamilyPassLink = async () => {
    if (sealedResult === null) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
        await navigator.clipboard.writeText(sealedResult.familyPassUrl);
      }
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    }
  };

  const backHref = draft !== null ? `/workspace?draft=${encodeURIComponent(draft.id)}` : '/workspace';
  const nextEdition =
    sealedResult !== null
      ? sealedResult.edition
      : draft?.sealedMeta !== undefined
        ? draft.sealedMeta.edition + 1
        : 1;
  const headerArchiveLabel =
    sealedResult !== null
      ? `ARCHIVE NO. ${String(sealedResult.relicId).padStart(3, '0')} · EDITION ${sealedResult.edition}`
      : draft?.sealedMeta !== undefined
        ? `ARCHIVE NO. ${String(draft.sealedMeta.relicId).padStart(3, '0')} · EDITION ${nextEdition}`
        : `NEW MONUMENT · EDITION ${nextEdition}`;

  const canIssueDeed =
    !isSealing &&
    (registry.isSandbox ||
      (session.ready &&
        session.authProvider === 'privy' &&
        session.authenticated &&
        session.activeAddress !== null));

  const sealingButtonLabel = (() => {
    if (!isSealing) {
      return 'Issue Ownership Deed';
    }
    if (sealingStep === 'encrypting') {
      return 'Encrypting on your device...';
    }
    if (sealingStep === 'confirming-deed') {
      return 'Confirming Deed on Base Sepolia...';
    }
    return registry.isSandbox ? 'Sealing Monument...' : 'Waiting for Keeper confirmation...';
  })();

  const summaryParts: string[] = ['COVER'];
  if (draft?.voice !== null && draft?.voice !== undefined) summaryParts.push('VOICE');
  if (draft !== null && draft.stories.length > 0) {
    summaryParts.push(`${draft.stories.length} ${draft.stories.length === 1 ? 'STORY' : 'STORIES'}`);
  }
  if (draft !== null && draft.photos.length > 0) {
    summaryParts.push(`${draft.photos.length} ${draft.photos.length === 1 ? 'PHOTO' : 'PHOTOS'}`);
  }
  summaryParts.push(`EDITION ${nextEdition}`);

  return (
    <SunlitCanvas className="px-gutter-lg sm:px-gutter-2xl py-gutter-lg">
      {/* Calm Top Bar */}
      <header className="relative z-10 w-full max-w-[680px] mx-auto flex items-center justify-between gap-gutter-md border-b border-archival-rule pb-gutter-md mb-gutter-xl">
        <AppLink
          to={backHref}
          className="inline-flex items-center gap-gutter-xs text-light-on-surface-variant hover:text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm"
        >
          <svg className="w-4 h-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M10 3.5L5.5 8L10 12.5"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="font-label text-label-sm">Back to Workspace</span>
        </AppLink>

        <div className="flex items-center gap-gutter-sm">
          <span className="px-1.5 py-0.5 border border-archival-rule bg-archival-sheet rounded-sm font-label text-[10px] tracking-[0.12em] uppercase text-light-on-surface-variant">
            {registry.isSandbox ? 'LOCAL SANDBOX' : 'BASE SEPOLIA · LOCAL STORAGE'}
          </span>
          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
            {headerArchiveLabel}
          </span>
        </div>
      </header>

      <main className="relative z-10 w-full max-w-[680px] mx-auto flex-1 flex flex-col gap-gutter-xl pb-gutter-2xl">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-display text-display-lg text-light-on-surface text-balance">
            Sealing &amp; Ownership Deed
          </h1>
        </div>

        {loading ? (
          <p className="font-body text-body-md text-light-on-surface-variant">
            Preparing monument details...
          </p>
        ) : draft === null ? (
          <section className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md">
            <p className="font-body text-body-md text-light-on-surface">
              No monument draft was found on your Family Shelf.
            </p>
            <AppLink
              to="/workspace"
              className="self-start inline-flex items-center justify-center bg-light-on-surface text-light-on-primary rounded-full px-gutter-lg py-gutter-sm font-label text-label-lg"
            >
              Open Keeper Workspace
            </AppLink>
          </section>
        ) : (
          <>
            {/* 1. Calm Reassurance Banner */}
            <section
              aria-label="Sealing reassurance"
              className="bg-archival-sheet border border-archival-rule rounded-sm px-gutter-lg py-gutter-md"
            >
              <p className="font-body text-body-md text-light-on-surface text-pretty">
                You are sealing Edition {nextEdition}. Don&apos;t worry about perfection — you can
                quietly add stories or publish Edition {nextEdition + 1} at any time.
              </p>
            </section>

            {/* 2. Monument Summary Card */}
            <section
              aria-label="Monument summary"
              className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex items-center gap-gutter-lg"
            >
              <div className="bg-archival-sheet border border-archival-rule p-gutter-xs shrink-0 shadow-[0_2px_10px_rgba(30,29,27,0.06)]">
                <div className="w-16 h-20 overflow-hidden bg-light-surface-container">
                  {portraitUrl !== null && (
                    <img
                      src={portraitUrl}
                      alt={`Portrait of ${draft.fullName || 'Monument'}`}
                      className="w-full h-full object-cover object-top"
                    />
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <p className="font-display text-body-lg text-light-on-surface truncate">
                  {draft.fullName || 'Untitled Monument'}
                  {draft.birthDateDisplay || draft.deathDateDisplay
                    ? ` · ${draft.birthDateDisplay} — ${draft.deathDateDisplay}`
                    : ''}
                </p>
                <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                  {summaryParts.join(' + ').replace(` + EDITION ${nextEdition}`, ` · EDITION ${nextEdition}`)}
                </p>
              </div>
            </section>

            {/* 3. Privacy & Succession Block */}
            <section aria-label="Privacy and succession" className="flex flex-col gap-gutter-lg">
              <div className="flex flex-col gap-gutter-sm">
                <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                  PRIVACY &amp; ACCESS
                </p>

                <div className="flex flex-col gap-gutter-sm" role="radiogroup" aria-label="Monument privacy setting">
                  {/* Active V0.1 mode: Private Family Pass */}
                  <div className="bg-archival-sheet border border-ink/40 rounded-sm p-gutter-md flex items-start gap-gutter-md">
                    <span
                      className="mt-0.5 w-4 h-4 rounded-full border border-ink flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    >
                      <span className="w-2 h-2 rounded-full bg-amber-glow" />
                    </span>
                    <span className="flex flex-col gap-gutter-xs">
                      <span className="font-body text-body-md text-light-on-surface">
                        Private Family Pass
                      </span>
                      <span className="font-body text-body-md text-light-on-surface-variant text-pretty">
                        Encrypted on your device. Accessible only with the private family link.
                      </span>
                    </span>
                  </div>

                  {/* Disabled V0.2 mode */}
                  <div
                    aria-disabled="true"
                    className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-md flex items-start gap-gutter-md opacity-60 cursor-not-allowed select-none"
                  >
                    <span
                      className="mt-0.5 w-4 h-4 rounded-full border border-light-on-surface-variant flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    />
                    <span className="flex flex-col gap-gutter-xs flex-1">
                      <span className="flex items-center justify-between gap-gutter-sm">
                        <span className="font-body text-body-md text-light-on-surface">
                          Open Cover, Private Drawers
                        </span>
                        <span className="font-label text-label-sm text-light-on-surface-variant">
                          Coming in V0.2
                        </span>
                      </span>
                      <span className="font-body text-body-md text-light-on-surface-variant text-pretty">
                        Portrait and dates visible; stories and photos locked behind the Family Pass.
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Trusted Successor Account (ZERO PII OVERRIDE) */}
              <div className="flex flex-col gap-gutter-xs">
                <label
                  htmlFor="trusted-successor"
                  className="font-label text-label-sm uppercase text-light-on-surface-variant"
                >
                  Trusted Successor Account (optional)
                </label>
                <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                  Optional address authorized to inherit Keepership after a 30-day safety period.
                  Leave blank to decide later.
                </p>
                <input
                  id="trusted-successor"
                  type="text"
                  value={successorInput}
                  onChange={(e) => setSuccessorInput(e.target.value)}
                  placeholder="0x... (optional recovery address)"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full bg-archival-sheet border border-archival-rule rounded-sm px-gutter-md py-gutter-sm font-label text-label-lg text-light-on-surface placeholder:text-light-on-surface-variant focus:outline-none focus-visible:ring-2 focus-visible:ring-sage focus:border-light-on-surface"
                />
              </div>
            </section>

            {sealingError !== null && (
              <div
                role="alert"
                className="px-gutter-md py-gutter-sm bg-[#FBF5EC] border border-amber-stroke rounded-sm font-body text-[14px] text-[#6B3B12]"
              >
                {sealingError}
              </div>
            )}

            {/* Keeper Account Strip (live Base Sepolia registry mode) */}
            {!registry.isSandbox && (
              <section
                aria-label="Keeper account status"
                className="bg-archival-sheet border border-archival-rule rounded-sm px-gutter-lg py-gutter-md flex flex-col gap-gutter-sm"
              >
                {session.authProvider === 'missing-config' ? (
                  <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                    Keeper sign-in requires <code className="font-label">VITE_PRIVY_APP_ID</code>{' '}
                    to be set in <code className="font-label">apps/web/.env</code> before issuing an
                    Ownership Deed on Base Sepolia.
                  </p>
                ) : !session.ready ? (
                  <p className="font-body text-body-md text-light-on-surface-variant">
                    Checking Keeper session...
                  </p>
                ) : !session.authenticated || session.activeAddress === null ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
                    <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                      Sign in as Keeper to record this Ownership Deed under your family account on
                      Base Sepolia.
                    </p>
                    <button
                      type="button"
                      onClick={() => session.signIn()}
                      className="shrink-0 inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors cursor-pointer"
                    >
                      Sign in as Keeper
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm">
                      <div className="flex flex-wrap items-center gap-gutter-xs">
                        <span className="font-label text-label-sm uppercase text-light-on-surface tabular-nums">
                          Keeper · {formatShortAddress(session.activeAddress)}
                        </span>
                        <span className="text-light-on-surface-variant" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-label text-[10px] uppercase tracking-[0.1em] text-light-on-surface-variant">
                          {session.activeWalletType === 'embedded'
                            ? 'Embedded Account'
                            : 'External Account'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyKeeperAddress()}
                          className="ml-1 font-label text-[10px] uppercase tracking-[0.1em] text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-2 cursor-pointer"
                        >
                          {copiedAddress ? 'Copied' : 'Copy Address'}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-gutter-md">
                        <button
                          type="button"
                          onClick={() => session.connectExternalWallet()}
                          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 cursor-pointer"
                        >
                          Use External Account
                        </button>
                        <button
                          type="button"
                          onClick={() => void session.signOut()}
                          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 cursor-pointer"
                        >
                          Sign Out
                        </button>
                      </div>
                    </div>

                    {session.wallets.length > 1 && (
                      <div className="border-t border-archival-rule pt-gutter-sm flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm">
                        <label
                          htmlFor="signing-account-select"
                          className="font-label text-label-sm uppercase text-light-on-surface-variant"
                        >
                          Signing Account
                        </label>
                        <select
                          id="signing-account-select"
                          value={session.activeAddress}
                          onChange={(e) => session.selectWallet(e.target.value as `0x${string}`)}
                          className="bg-light-surface border border-archival-rule rounded-sm px-gutter-sm py-1.5 font-label text-label-sm text-light-on-surface focus:outline-none focus:ring-1 focus:ring-sage"
                        >
                          {session.wallets.map((w) => (
                            <option key={w.address} value={w.address}>
                              {formatShortAddress(w.address)} ·{' '}
                              {w.walletType === 'embedded'
                                ? 'Embedded Account'
                                : 'External Account'}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {!session.isOnTargetChain && (
                      <div className="border-t border-archival-rule pt-gutter-sm flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
                        <p className="font-body text-[14px] text-light-on-surface-variant text-pretty">
                          Your active account is on a different network. Switch to Base Sepolia now,
                          or continue and we will prompt you automatically.
                        </p>
                        <button
                          type="button"
                          disabled={isSwitchingChain}
                          onClick={() => void handleSwitchToBaseSepolia()}
                          className="shrink-0 inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant disabled:opacity-55 rounded-full px-gutter-md py-gutter-xs font-label text-label-sm text-light-on-surface transition-colors cursor-pointer"
                        >
                          {isSwitchingChain ? 'Switching...' : 'Switch to Base Sepolia'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {/* 4. Ownership Action Block */}
            <section
              aria-label="Issue ownership deed"
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md pt-gutter-xs"
            >
              <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                One-time sealing for permanent ownership and dual independent archiving
              </p>
              <button
                type="button"
                disabled={!canIssueDeed}
                onClick={() => void handleIssueDeed()}
                className="shrink-0 inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 disabled:opacity-45 disabled:cursor-not-allowed enabled:cursor-pointer rounded-full px-gutter-lg py-gutter-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
              >
                <span className="font-label text-label-lg">{sealingButtonLabel}</span>
              </button>
            </section>

            {/* 5. Post-Sealing Result ("Monument Sealed · Deed #XXX") */}
            {sealedResult !== null && (
              <>
                <div className="flex items-center gap-gutter-md" aria-hidden="true">
                  <div className="flex-1 border-t border-archival-rule" />
                  <span className="font-label text-label-sm uppercase text-amber-text tracking-[0.14em]">
                    OWNERSHIP DEED ISSUED
                  </span>
                  <div className="flex-1 border-t border-archival-rule" />
                </div>

                <section
                  ref={resultRef}
                  aria-label="Monument sealed result"
                  className="scroll-mt-6 flex flex-col gap-gutter-lg"
                >
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex items-center gap-gutter-sm">
                      <span className="w-2 h-2 rounded-full bg-amber-glow shrink-0" aria-hidden="true" />
                      <h2 className="font-display text-body-lg text-light-on-surface">
                        Monument Sealed · Deed #{String(sealedResult.relicId).padStart(3, '0')}
                      </h2>
                    </div>
                    <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                      Ownership Deed #{String(sealedResult.relicId).padStart(3, '0')} issued ·{' '}
                      {sealedResult.mirrorStatus === 'mirrored'
                        ? 'Encrypted archive stored across two independent permanent networks.'
                        : 'Primary permanent archive stored. Secondary mirror pending asynchronous completion.'}
                    </p>
                    {sealedResult.txHash !== undefined && (
                      <a
                        href={buildTxExplorerUrl(sealedResult.txHash, networkConfig.explorerBaseUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="self-start font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 transition-colors"
                      >
                        View Registry Transaction ↗
                      </a>
                    )}
                  </div>

                  {/* Printable A4 Family Relic Passport Preview Card */}
                  <div className="bg-archival-sheet border border-archival-rule passport-card-shadow rounded-sm p-gutter-lg flex flex-col gap-gutter-lg">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-gutter-lg">
                      <div className="flex flex-col gap-gutter-md flex-1 min-w-0">
                        <div className="flex flex-col gap-gutter-xs">
                          <span className="font-label text-label-sm uppercase text-amber-text">
                            FAMILY RELIC PASSPORT · A4 PRINT EDITION
                          </span>
                          <h3 className="font-display text-body-lg text-light-on-surface">
                            {sealedResult.manifest.core.full_name} (
                            {sealedResult.manifest.core.birth_date_display} —{' '}
                            {sealedResult.manifest.core.death_date_display})
                          </h3>
                          <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                            ARCHIVE NO. {String(sealedResult.relicId).padStart(3, '0')} · EDITION{' '}
                            {sealedResult.edition}
                          </span>
                        </div>

                        <div className="border-t border-archival-rule pt-gutter-sm flex flex-col gap-gutter-xs">
                          <div className="flex items-center justify-between gap-gutter-sm">
                            <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                              RECOVERY KEY
                            </span>
                            <button
                              type="button"
                              onClick={() => setRevealKey((prev) => !prev)}
                              className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 cursor-pointer"
                            >
                              {revealKey ? 'Hide' : 'Reveal'}
                            </button>
                          </div>
                          <p className="font-label text-label-lg text-light-on-surface tabular-nums break-all">
                            {revealKey
                              ? formatRecoveryKeyGroups(sealedResult.dekBase58)
                              : maskRecoveryKey(sealedResult.dekBase58)}
                          </p>
                        </div>

                        <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                          Offline opening note: Print and keep with family papers. Opens in any
                          modern browser without an account.
                        </p>
                      </div>

                      {/* Real Vector QR Code rendered via qrcode matrix */}
                      {qrMatrix !== null && (
                        <div className="flex flex-col items-center gap-gutter-xs shrink-0">
                          <div className="border border-archival-rule bg-light-surface p-gutter-sm rounded-sm">
                            <svg
                              width="96"
                              height="96"
                              viewBox={`0 0 ${qrMatrix.size} ${qrMatrix.size}`}
                              shapeRendering="crispEdges"
                              role="img"
                              aria-label="Archival Passport QR code"
                            >
                              <rect width={qrMatrix.size} height={qrMatrix.size} fill="#FFFFFF" />
                              {qrMatrix.rows.map((row, r) =>
                                row.map((dark, c) =>
                                  dark ? (
                                    <rect
                                      key={`${r}-${c}`}
                                      x={c}
                                      y={r}
                                      width={1}
                                      height={1}
                                      fill="#1E1D1B"
                                    />
                                  ) : null,
                                ),
                              )}
                            </svg>
                          </div>
                          <span className="font-label text-label-sm text-light-on-surface-variant">
                            DEED #{String(sealedResult.relicId).padStart(3, '0')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="border-t border-archival-rule pt-gutter-md flex flex-col gap-gutter-sm">
                      <p className="font-body text-[14px] text-light-on-surface-variant text-pretty">
                        Save your PDF Passport before leaving this screen — the Recovery Key is
                        never stored on a server.
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                        <button
                          type="button"
                          onClick={() =>
                            downloadBytes(
                              sealedResult.encrypted,
                              `monument-${String(sealedResult.relicId).padStart(3, '0')}-edition-${sealedResult.edition}.relic.enc`,
                              'application/octet-stream',
                            )
                          }
                          className="font-body text-body-md text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 cursor-pointer"
                        >
                          Download Encrypted Archive (.relic.enc)
                        </button>

                        <button
                          type="button"
                          disabled={isGeneratingPdf}
                          onClick={() => void handleDownloadPassportPdf()}
                          className="inline-flex items-center justify-center bg-light-on-surface text-light-on-primary hover:bg-light-on-surface/90 disabled:opacity-55 rounded-full px-gutter-lg py-gutter-sm transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
                        >
                          <span className="font-label text-label-lg">
                            {isGeneratingPdf
                              ? 'Preparing Passport PDF...'
                              : 'Download Printable Passport (PDF)'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Family Pass Link Box */}
                  <div className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-sm">
                    <p className="font-label text-label-sm uppercase text-light-on-surface-variant">
                      FAMILY PASS LINK
                    </p>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
                      <input
                        type="text"
                        readOnly
                        value={sealedResult.familyPassUrl}
                        aria-label="Private Family Pass link"
                        className="flex-1 bg-light-surface border border-archival-rule rounded-sm px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyFamilyPassLink()}
                        className="shrink-0 inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
                      >
                        <span className="font-label text-label-lg">
                          {copiedLink ? 'Copied for Family Chat' : 'Copy Link for Family Chat'}
                        </span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-gutter-md pt-gutter-xs">
                      <p className="font-body text-body-md text-light-on-surface-variant">
                        Keep this link like a key to your home.
                      </p>
                      <a
                        href={sealedResult.familyPassUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                      >
                        Open Monument
                      </a>
                    </div>
                  </div>
                </section>
              </>
            )}

            {sealedResult === null && draft.sealedMeta !== undefined && (
              <>
                <div className="w-full border-t border-archival-rule" aria-hidden="true" />
                <section
                  aria-label="Previously sealed monument"
                  className="bg-archival-sheet border border-archival-rule rounded-sm p-gutter-lg flex flex-col gap-gutter-md"
                >
                  <div className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm uppercase text-light-on-surface-variant">
                      PREVIOUSLY SEALED · DEED #{String(draft.sealedMeta.relicId).padStart(3, '0')} ·
                      EDITION {draft.sealedMeta.edition}
                    </span>
                    <p className="font-body text-body-md text-light-on-surface-variant text-pretty">
                      For privacy, the Recovery Key from Edition {draft.sealedMeta.edition} is not
                      stored on disk or server. If you need a fresh Passport or Recovery Key,
                      publish Edition {draft.sealedMeta.edition + 1} above.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-gutter-md pt-gutter-xs border-t border-archival-rule">
                    <button
                      type="button"
                      disabled={isDownloadingSavedEnc}
                      onClick={() => void handleDownloadSavedArchive()}
                      className="inline-flex items-center justify-center border border-light-outline hover:border-light-on-surface-variant disabled:opacity-55 rounded-full px-gutter-md py-gutter-xs font-label text-label-lg text-light-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage cursor-pointer"
                    >
                      {isDownloadingSavedEnc
                        ? 'Preparing Archive...'
                        : 'Download Encrypted Archive (.relic.enc)'}
                    </button>
                    {draft.sealedMeta.txHash !== undefined && (
                      <a
                        href={buildTxExplorerUrl(
                          draft.sealedMeta.txHash,
                          networkConfig.explorerBaseUrl,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface underline underline-offset-4 transition-colors"
                      >
                        View Registry Transaction ↗
                      </a>
                    )}
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </main>
    </SunlitCanvas>
  );
}
