import { useEffect, useMemo, useRef, useState } from 'react';
import { toArrayBuffer } from '@quiet-monument/crypto-core';
import { formatEther } from 'viem';
import {
  buildArweaveGatewayUrl,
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
import {
  InsufficientStorageCreditsError,
  getActiveArweaveStorage,
  type UploadRequirementEstimate,
} from '../services/storageArweave.js';
import { SunlitCanvas } from './SunlitCanvas.js';
import { TestnetBanner } from './TestnetBanner.js';

function estimateDraftEncryptedByteLength(draft: KeeperDraft): number {
  let total = 2048; // manifest JSON + ZIP header + GCM tag overhead estimate
  if (draft.portrait !== null) total += draft.portrait.bytes.byteLength;
  if (draft.voice !== null) total += draft.voice.bytes.byteLength;
  for (const photo of draft.photos) {
    total += photo.bytes.byteLength;
  }
  return total;
}

function formatArchiveKilobytes(byteLength: number): string {
  if (byteLength >= 1024 * 1024) {
    return `${(byteLength / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(byteLength / 1024))} KB`;
}

function formatApproxEthAmount(weiStr: string): string {
  const num = Number(formatEther(BigInt(weiStr)));
  if (!Number.isFinite(num) || num <= 0) {
    return '0.0001';
  }
  if (num < 0.0001) {
    return num.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  }
  return num.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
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

/**
 * Sealing & Ownership Deed desk (`/seal`) with high-contrast archival tokens,
 * 3-step progress indicator, review confirmation checkbox, Privy signing bridge,
 * and printable A4 Relic Passport.
 */
export function SealingDesk() {
  const search = useLocationSearch();
  const requestedDraftId = useMemo(() => {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return params.get('draft');
  }, [search]);

  const registry = useMemo(() => getActiveRegistryAdapter(), []);
  const networkConfig = useMemo(() => getActiveNetworkConfig(), []);
  const arweaveStorage = useMemo(() => getActiveArweaveStorage(networkConfig), [networkConfig]);
  const session = useKeeperSession();

  const [draft, setDraft] = useState<KeeperDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [successorInput, setSuccessorInput] = useState('');
  const [successorError, setSuccessorError] = useState<string | null>(null);
  const [confirmedReview, setConfirmedReview] = useState(false);
  const [accountDetailsOpen, setAccountDetailsOpen] = useState(false);
  const [storageInfoOpen, setStorageInfoOpen] = useState(false);
  const [sealingError, setSealingError] = useState<string | null>(null);
  const [isSealing, setIsSealing] = useState(false);
  const [sealingStep, setSealingStep] = useState<SealingProgressStep | null>(null);
  const [uploadProgressPct, setUploadProgressPct] = useState(0);
  const [storageEstimate, setStorageEstimate] = useState<UploadRequirementEstimate | null>(null);
  const [isCheckingStorage, setIsCheckingStorage] = useState(false);
  const [isFundingStorage, setIsFundingStorage] = useState(false);
  const [storageEstimateNonce, setStorageEstimateNonce] = useState(0);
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

  // Quietly check Arweave upload cost & credit readiness without prompting signatures
  useEffect(() => {
    if (
      arweaveStorage.isSandbox ||
      draft === null ||
      !session.ready ||
      !session.authenticated ||
      session.activeAddress === null ||
      arweaveStorage.estimateUploadRequirement === undefined
    ) {
      setStorageEstimate(null);
      setIsCheckingStorage(false);
      return;
    }

    let cancelled = false;
    setIsCheckingStorage(true);

    (async () => {
      try {
        const provider = await session.getEip1193Provider();
        const approxBytes = estimateDraftEncryptedByteLength(draft);
        const estimate = await arweaveStorage.estimateUploadRequirement!(approxBytes, {
          account: session.activeAddress!,
          provider,
        });
        if (!cancelled) {
          setStorageEstimate(estimate);
        }
      } catch {
        if (!cancelled) {
          setStorageEstimate(null);
        }
      } finally {
        if (!cancelled) {
          setIsCheckingStorage(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    arweaveStorage,
    draft,
    session.activeAddress,
    session.authenticated,
    session.getEip1193Provider,
    session.ready,
    storageEstimateNonce,
  ]);

  const handleAddStorageCredit = async () => {
    if (
      isFundingStorage ||
      storageEstimate?.estimatedEthWei === undefined ||
      arweaveStorage.topUpTurboWithBaseEth === undefined ||
      session.activeAddress === null
    ) {
      return;
    }
    setSealingError(null);
    setIsFundingStorage(true);
    try {
      if (!session.isOnTargetChain) {
        await session.switchToBaseSepolia();
      }
      const provider = await session.getEip1193Provider();
      await arweaveStorage.topUpTurboWithBaseEth(
        { account: session.activeAddress, provider },
        BigInt(storageEstimate.estimatedEthWei),
      );
      setStorageEstimateNonce((n) => n + 1);
    } catch (err) {
      setSealingError(formatKeeperProviderError(err));
    } finally {
      setIsFundingStorage(false);
    }
  };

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
    if (!confirmedReview) {
      setSealingError('Please confirm that you have reviewed the monument details first.');
      return;
    }
    if (!registry.isSandbox) {
      if (session.authProvider === 'missing-config') {
        setSealingError(
          'Set VITE_PRIVY_APP_ID in apps/web/.env to sign in and issue an Ownership Deed.',
        );
        return;
      }
      if (!session.ready || !session.authenticated || session.activeAddress === null) {
        setSealingError('Please sign in as Keeper before sealing this monument.');
        return;
      }
    }

    setSealingError(null);
    setSuccessorError(null);
    setIsSealing(true);
    setUploadProgressPct(0);
    setSealingStep('encrypting');
    try {
      let signer:
        | {
            account: `0x${string}`;
            provider: Awaited<ReturnType<typeof session.getEip1193Provider>>;
          }
        | undefined;

      if ((!registry.isSandbox || !arweaveStorage.isSandbox) && session.activeAddress !== null) {
        if (!session.isOnTargetChain) {
          setSealingStep('awaiting-signature');
          await session.switchToBaseSepolia();
        }
        const provider = await session.getEip1193Provider();
        signer = { account: session.activeAddress, provider };
        try {
          validateOptionalSuccessorAddress(successorInput, session.activeAddress);
        } catch (valErr) {
          const msg =
            valErr instanceof Error ? valErr.message : 'Invalid Trusted Successor address.';
          setSuccessorError(msg);
          throw valErr;
        }
      } else {
        try {
          validateOptionalSuccessorAddress(successorInput, await registry.getKeeperAddress());
        } catch (valErr) {
          const msg =
            valErr instanceof Error ? valErr.message : 'Invalid Trusted Successor address.';
          setSuccessorError(msg);
          throw valErr;
        }
      }

      setSealingStep('encrypting');
      const origin =
        typeof window !== 'undefined' ? window.location.origin : 'https://quietmonument.app';
      const result = await sealDraftToRegistry({
        draft,
        coGuardianInput: successorInput,
        origin,
        adapters: { chain: registry, arweave: arweaveStorage },
        ...(signer !== undefined ? { signer } : {}),
        onProgress: (step) => setSealingStep(step),
        onUploadProgress: (pct) => setUploadProgressPct(pct),
      });
      setSealedResult(result);
      setDraft(result.updatedDraft);
      setRevealKey(false);
    } catch (err) {
      if (err instanceof InsufficientStorageCreditsError) {
        setStorageEstimateNonce((n) => n + 1);
      }
      setSealingError(formatKeeperProviderError(err));
    } finally {
      setIsSealing(false);
      setSealingStep(null);
      setUploadProgressPct(0);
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
        bytes = await arweaveStorage.fetchEncryptedRelic(draft.sealedMeta.primaryUri);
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
        : `EDITION ${nextEdition}`;

  const canIssueDeed =
    !isSealing &&
    confirmedReview &&
    ((registry.isSandbox && arweaveStorage.isSandbox) ||
      (session.ready &&
        session.authProvider === 'privy' &&
        session.authenticated &&
        session.activeAddress !== null));

  const sealingButtonLabel = (() => {
    if (!isSealing) {
      return `Seal Edition ${nextEdition}`;
    }
    if (sealingStep === 'encrypting') {
      return 'Encrypting on your device...';
    }
    if (sealingStep === 'uploading') {
      return arweaveStorage.isSandbox
        ? 'Saving encrypted archive...'
        : `Uploading encrypted archive to Arweave (${uploadProgressPct}%)...`;
    }
    if (sealingStep === 'confirming-deed') {
      return 'Confirming Deed on Base Sepolia...';
    }
    return registry.isSandbox ? 'Sealing Monument...' : 'Waiting for Keeper confirmation...';
  })();

  const summaryParts: string[] = ['Cover'];
  if (draft?.voice !== null && draft?.voice !== undefined) summaryParts.push('Voice');
  if (draft !== null && draft.stories.length > 0) {
    summaryParts.push(`${draft.stories.length} ${draft.stories.length === 1 ? 'story' : 'stories'}`);
  }
  if (draft !== null && draft.photos.length > 0) {
    summaryParts.push(`${draft.photos.length} ${draft.photos.length === 1 ? 'photo' : 'photos'}`);
  }
  if (draft !== null && draft.links.length > 0) {
    summaryParts.push(`${draft.links.length} ${draft.links.length === 1 ? 'link' : 'links'}`);
  }

  const isSealedStep = sealedResult !== null;

  return (
    <SunlitCanvas className="!justify-start !items-stretch bg-[#F5F0E6] text-[#1C1A17]">
      {/* Slim high-contrast environment strip */}
      <TestnetBanner isSandbox={registry.isSandbox} arweaveMode={networkConfig.arweaveMode} />

      {/* Clean single-row header with 3-step progress indicator */}
      <header className="relative z-20 w-full min-h-[64px] bg-[#FBF9F4] border-b border-[#D9D0BE] px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <AppLink
            to="/"
            className="font-display wordmark-serif text-[#1C1A17] hover:text-[#7A4E2D] transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
          >
            Quiet Monument
          </AppLink>

          <nav aria-label="Sealing progress" className="flex items-center gap-2 font-body text-[14px]">
            <AppLink
              to={backHref}
              className="text-[#5A5247] hover:text-[#1C1A17] transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
            >
              1. Compose
            </AppLink>
            <span aria-hidden="true" className="text-[#8C8272]">
              →
            </span>
            <span
              aria-current={!isSealedStep ? 'step' : undefined}
              className={!isSealedStep ? 'font-semibold text-[#1C1A17]' : 'text-[#5A5247]'}
            >
              2. Review
            </span>
            <span aria-hidden="true" className="text-[#8C8272]">
              →
            </span>
            <span
              aria-current={isSealedStep ? 'step' : undefined}
              className={isSealedStep ? 'font-semibold text-[#7A4E2D]' : 'text-[#5A5247]'}
            >
              3. Sealed
            </span>
          </nav>
        </div>

        <span className="font-label text-[12px] tracking-[0.12em] uppercase text-[#5A5247] tabular-nums">
          {headerArchiveLabel}
        </span>
      </header>

      <main className="relative z-10 w-full max-w-[700px] mx-auto flex-1 flex flex-col gap-6 px-5 sm:px-6 py-10 pb-20">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-display text-[36px] sm:text-[42px] leading-tight tracking-[-0.015em] text-[#1C1A17] text-balance">
            Review &amp; Seal
          </h1>
          <p className="font-body text-[15px] text-[#5A5247] text-pretty">
            Prepare Edition {nextEdition} and issue its private Ownership Deed. You can still add
            stories or publish a new edition later.
          </p>
        </div>

        {loading ? (
          <p className="font-body text-[15px] text-[#5A5247]">Preparing monument details...</p>
        ) : draft === null ? (
          <section className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-6 flex flex-col gap-4">
            <p className="font-body text-[15px] text-[#1C1A17]">
              No monument draft was found on your Family Shelf.
            </p>
            <AppLink
              to="/workspace"
              className="qm-btn-primary self-start rounded-full px-6"
            >
              Open Keeper Workspace
            </AppLink>
          </section>
        ) : (
          <>
            {/* 1. Monument Summary Card */}
            <section
              aria-label="Monument summary"
              className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-5 flex items-center gap-5"
            >
              <div className="bg-[#F5F0E6] border border-[#D9D0BE] p-1.5 rounded-md shrink-0 shadow-[0_2px_10px_rgba(28,26,23,0.06)]">
                <div className="w-[72px] h-[88px] overflow-hidden rounded-[2px] bg-[#EFEAE0]">
                  {portraitUrl !== null && (
                    <img
                      src={portraitUrl}
                      alt={`Portrait of ${draft.fullName || 'Monument'}`}
                      className="w-full h-full object-cover object-top"
                    />
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-1 min-w-0">
                <p className="font-display text-[22px] leading-snug text-[#1C1A17] break-words">
                  {draft.fullName || 'Untitled Monument'}
                </p>
                {(draft.birthDateDisplay || draft.deathDateDisplay) && (
                  <p className="font-body text-[14px] text-[#5A5247]">
                    {draft.birthDateDisplay}
                    {draft.birthDateDisplay && draft.deathDateDisplay ? ' — ' : ''}
                    {draft.deathDateDisplay}
                  </p>
                )}
                <p className="font-body text-[13px] text-[#5A5247]">
                  {summaryParts.join(' · ')} · Edition {nextEdition}
                </p>
              </div>
            </section>

            {/* 2. Privacy & Access */}
            <section aria-label="Privacy and succession" className="flex flex-col gap-5">
              <div className="flex flex-col gap-2.5">
                <h2 className="font-body text-[14px] font-semibold text-[#1C1A17]">
                  Privacy &amp; access
                </h2>

                <div
                  className="flex flex-col gap-2.5"
                  role="radiogroup"
                  aria-label="Monument privacy setting"
                >
                  <div className="bg-[#FBF9F4] border border-[#8C8272] rounded-xl p-4 flex items-start gap-3">
                    <span
                      className="mt-1 w-4 h-4 rounded-full border border-[#1C1A17] flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    >
                      <span className="w-2 h-2 rounded-full bg-[#7A4E2D]" />
                    </span>
                    <span className="flex flex-col gap-0.5">
                      <span className="font-body text-[15px] font-medium text-[#1C1A17]">
                        Private Family Pass
                      </span>
                      <span className="font-body text-[14px] text-[#5A5247] text-pretty">
                        Encrypted on your device. Accessible only with the private family link.
                      </span>
                    </span>
                  </div>

                  <div
                    aria-disabled="true"
                    className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-4 flex items-start gap-3 opacity-65 cursor-not-allowed select-none"
                  >
                    <span
                      className="mt-1 w-4 h-4 rounded-full border border-[#8C8272] flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    />
                    <span className="flex flex-col gap-0.5 flex-1">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-body text-[15px] font-medium text-[#1C1A17]">
                          Open Cover, Private Drawers
                        </span>
                        <span className="font-body text-[12px] font-medium text-[#5A5247] px-2 py-0.5 rounded-full bg-[#EFEAE0]">
                          Coming in V0.2
                        </span>
                      </span>
                      <span className="font-body text-[14px] text-[#5A5247] text-pretty">
                        Portrait and dates visible; stories and photos locked behind the Family Pass.
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Trusted Successor Account (ZERO PII OVERRIDE) */}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="trusted-successor"
                  className="font-body text-[14px] font-medium text-[#1C1A17]"
                >
                  Trusted successor account{' '}
                  <span className="font-normal text-[#5A5247]">(optional)</span>
                </label>
                <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                  Optional address authorized to inherit Keepership after a 30-day safety period.
                  Leave blank to decide later.
                </p>
                <input
                  id="trusted-successor"
                  type="text"
                  value={successorInput}
                  aria-invalid={successorError !== null}
                  onChange={(e) => {
                    setSuccessorError(null);
                    setSuccessorInput(e.target.value);
                  }}
                  placeholder="0x... (optional recovery address)"
                  autoComplete="off"
                  spellCheck={false}
                  className="qm-input font-label text-[14px]"
                />
                {successorError !== null && (
                  <p role="alert" className="flex items-start gap-1.5 text-[13px] text-[#8A2C17]">
                    <WarningIcon />
                    <span>{successorError}</span>
                  </p>
                )}
              </div>

              {/* Discreet expandable disclosure: How permanent storage works */}
              <div className="border border-[#D9D0BE] rounded-xl bg-[#FBF9F4] overflow-hidden">
                <button
                  type="button"
                  aria-expanded={storageInfoOpen}
                  onClick={() => setStorageInfoOpen((open) => !open)}
                  className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between gap-2 text-left font-body text-[14px] font-medium text-[#1C1A17] hover:bg-[#EFEAE0]/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
                >
                  <span>How permanent storage works</span>
                  <span className="font-body text-[16px] text-[#5A5247]" aria-hidden="true">
                    {storageInfoOpen ? '−' : '+'}
                  </span>
                </button>
                {storageInfoOpen && (
                  <div className="px-4 pb-4 pt-1 border-t border-[#D9D0BE] font-body text-[14px] leading-relaxed text-[#5A5247] flex flex-col gap-2">
                    <p>
                      Before leaving your device, your portrait, voice recording, stories, and
                      photos are packed untouched and encrypted with a unique Recovery Key generated
                      only in your browser.
                    </p>
                    <p>
                      When you seal an edition, the encrypted archive is uploaded to{' '}
                      {networkConfig.arweaveMode === 'turbo-sandbox'
                        ? 'Arweave (ar.io Sandbox — test uploads expire after ~3 days)'
                        : networkConfig.arweaveMode === 'turbo-mainnet'
                          ? 'Arweave permanent storage'
                          : 'local sandbox storage inside this browser'}{' '}
                      and its verification record is registered under your Keeper account. An
                      optional 0G backup mirror is kept separate so it never delays sealing.
                    </p>
                    <p>
                      Keeping your downloaded <code className="font-label text-[13px]">.relic.enc</code>{' '}
                      file and printed A4 Passport ensures your family can open the monument decades
                      from now without needing our website or any account.
                    </p>
                  </div>
                )}
              </div>
            </section>

            {/* Compact human-friendly Keeper account block (live Base Sepolia mode) */}
            {(!registry.isSandbox || !arweaveStorage.isSandbox) && (
              <section
                aria-label="Keeper account status"
                className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl px-5 py-4 flex flex-col gap-3"
              >
                {session.authProvider === 'missing-config' ? (
                  <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                    Keeper sign-in requires <code className="font-label">VITE_PRIVY_APP_ID</code>{' '}
                    to be set in <code className="font-label">apps/web/.env</code> before sealing on
                    Base Sepolia.
                  </p>
                ) : !session.ready ? (
                  <p className="font-body text-[14px] text-[#5A5247]">
                    Checking Keeper session...
                  </p>
                ) : !session.authenticated || session.activeAddress === null ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                      Sign in as Keeper to record this Ownership Deed under your family account.
                    </p>
                    <button
                      type="button"
                      onClick={() => session.signIn()}
                      className="qm-btn-secondary shrink-0 rounded-full px-5 cursor-pointer"
                    >
                      Sign in as Keeper
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="font-body text-[14px] text-[#1C1A17]">
                        Keeper signed in ·{' '}
                        <span className="text-[#5A5247]">
                          {session.activeWalletType === 'embedded'
                            ? 'Embedded Account'
                            : 'External Account'}{' '}
                          <span className="font-label text-[13px] text-[#1C1A17] tabular-nums">
                            ({formatShortAddress(session.activeAddress)})
                          </span>
                        </span>
                      </span>
                      <div className="flex items-center gap-3">
                        {!session.isOnTargetChain && (
                          <button
                            type="button"
                            disabled={isSwitchingChain}
                            onClick={() => void handleSwitchToBaseSepolia()}
                            className="font-body text-[13px] font-medium px-3 py-1 rounded-full bg-[#FFF1C2] text-[#5C4400] border border-[#E5D395] hover:bg-[#F7E5A8] transition-colors cursor-pointer"
                          >
                            {isSwitchingChain ? 'Switching...' : 'Switch to Base Sepolia'}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-expanded={accountDetailsOpen}
                          onClick={() => setAccountDetailsOpen((open) => !open)}
                          className="font-body text-[14px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                        >
                          {accountDetailsOpen ? 'Hide details' : 'Account details'}
                        </button>
                      </div>
                    </div>

                    {accountDetailsOpen && (
                      <div className="border-t border-[#D9D0BE] pt-3 flex flex-col gap-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="font-label text-[13px] text-[#1C1A17] tabular-nums">
                            {formatShortAddress(session.activeAddress)}
                          </span>
                          <div className="flex flex-wrap items-center gap-4 font-body text-[14px]">
                            <button
                              type="button"
                              onClick={() => void handleCopyKeeperAddress()}
                              className="text-[#7A4E2D] font-medium hover:underline underline-offset-4 cursor-pointer"
                            >
                              {copiedAddress ? 'Copied' : 'Copy address'}
                            </button>
                            <button
                              type="button"
                              onClick={() => session.connectExternalWallet()}
                              className="text-[#5A5247] hover:text-[#1C1A17] underline underline-offset-4 cursor-pointer"
                            >
                              Connect External Account
                            </button>
                            <button
                              type="button"
                              onClick={() => void session.signOut()}
                              className="text-[#5A5247] hover:text-[#1C1A17] underline underline-offset-4 cursor-pointer"
                            >
                              Sign Out
                            </button>
                          </div>
                        </div>

                        {session.wallets.length > 1 && (
                          <label className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[#D9D0BE]">
                            <span className="font-body text-[13px] font-medium text-[#5A5247]">
                              Signing account
                            </span>
                            <select
                              value={session.activeAddress}
                              onChange={(e) =>
                                session.selectWallet(e.target.value as `0x${string}`)
                              }
                              className="qm-select sm:w-auto font-label text-[13px] py-2 min-h-[40px]"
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
                          </label>
                        )}
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {/* Transparent Arweave storage readiness / funding step (live Turbo modes only) */}
            {!arweaveStorage.isSandbox &&
              session.ready &&
              session.authenticated &&
              session.activeAddress !== null && (
                <section
                  aria-label="Archive storage readiness"
                  className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl px-5 py-4 flex flex-col gap-3"
                >
                  {isCheckingStorage ? (
                    <p className="font-body text-[14px] text-[#5A5247]">
                      Checking archive storage availability...
                    </p>
                  ) : storageEstimate === null ? (
                    <p className="font-body text-[14px] text-[#5A5247]">
                      Archive storage estimate is temporarily unavailable. You can still proceed to
                      seal.
                    </p>
                  ) : storageEstimate.needsTopUp ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex flex-col gap-0.5">
                        <p className="font-body text-[14px] font-medium text-[#1C1A17]">
                          Archive size: {formatArchiveKilobytes(storageEstimate.byteLength)}.
                          One-time storage credit needed (
                          {storageEstimate.estimatedEthWei !== undefined
                            ? `~${formatApproxEthAmount(storageEstimate.estimatedEthWei)} ${
                                networkConfig.arweaveMode === 'turbo-sandbox' ||
                                networkConfig.mode === 'base-sepolia'
                                  ? 'Base Sepolia ETH'
                                  : 'Base ETH'
                              }`
                            : 'deposit required'}
                          ).
                        </p>
                        <p className="font-body text-[13px] text-[#5A5247]">
                          Funds are sent directly from your Keeper account to cover this upload.
                        </p>
                      </div>
                      {storageEstimate.estimatedEthWei !== undefined && (
                        <button
                          type="button"
                          disabled={isFundingStorage}
                          onClick={() => void handleAddStorageCredit()}
                          className="qm-btn-secondary shrink-0 rounded-full px-5 disabled:opacity-55 cursor-pointer"
                        >
                          {isFundingStorage ? 'Adding Credit...' : 'Add Storage Credit'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 font-body text-[14px] text-[#4E5947]">
                      <span
                        className="w-2 h-2 rounded-full bg-[#6E7462] shrink-0"
                        aria-hidden="true"
                      />
                      <span>Archive storage ready (no extra storage deposit needed).</span>
                    </div>
                  )}
                </section>
              )}

            {sealingError !== null && (
              <div
                role="alert"
                className="px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex items-start gap-2.5 font-body text-[14px] text-[#8A2C17]"
              >
                <WarningIcon />
                <span>{sealingError}</span>
              </div>
            )}

            {/* Confirmation Checkbox & Primary Seal Action */}
            <section
              aria-label="Seal monument edition"
              className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-5 flex flex-col gap-4"
            >
              <label className="flex items-start gap-3 min-h-[44px] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmedReview}
                  onChange={(e) => {
                    setConfirmedReview(e.target.checked);
                    if (e.target.checked && sealingError?.includes('reviewed')) {
                      setSealingError(null);
                    }
                  }}
                  className="qm-checkbox mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-body text-[15px] font-medium text-[#1C1A17]">
                    I have reviewed the name, dates, and portrait for Edition {nextEdition}
                  </span>
                  <span className="font-body text-[13px] text-[#5A5247]">
                    You can still add stories or publish a new edition later.
                  </span>
                </span>
              </label>

              <div className="border-t border-[#D9D0BE] pt-4 flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                    {isSealing
                      ? sealingButtonLabel
                      : `Issues the private Ownership Deed for Edition ${nextEdition}`}
                  </p>
                  <button
                    type="button"
                    disabled={!canIssueDeed}
                    onClick={() => void handleIssueDeed()}
                    className="qm-btn-primary shrink-0 rounded-full px-6 disabled:opacity-45 disabled:cursor-not-allowed enabled:cursor-pointer"
                  >
                    {sealingButtonLabel}
                  </button>
                </div>

                {isSealing && sealingStep === 'uploading' && !arweaveStorage.isSandbox && (
                  <div className="flex flex-col gap-1.5">
                    <div
                      role="progressbar"
                      aria-label="Arweave archive upload progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={uploadProgressPct}
                      className="w-full h-2 rounded-full bg-[#EFEAE0] overflow-hidden"
                    >
                      <div
                        className="h-full bg-[#7A4E2D] transition-[width] duration-200 ease-out"
                        style={{ width: `${uploadProgressPct}%` }}
                      />
                    </div>
                    <span className="font-label text-[12px] text-[#5A5247] tabular-nums">
                      {uploadProgressPct}% uploaded
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* Post-Sealing Result ("Monument Sealed · Deed #XXX") */}
            {sealedResult !== null && (
              <>
                <div className="flex items-center gap-4 pt-2" aria-hidden="true">
                  <div className="flex-1 border-t border-[#D9D0BE]" />
                  <span className="font-body text-[13px] font-semibold text-[#7A4E2D]">
                    Ownership Deed Issued
                  </span>
                  <div className="flex-1 border-t border-[#D9D0BE]" />
                </div>

                <section
                  ref={resultRef}
                  aria-label="Monument sealed result"
                  className="scroll-mt-6 flex flex-col gap-5"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#C47A3B] shrink-0" aria-hidden="true" />
                      <h2 className="font-display text-[26px] text-[#1C1A17]">
                        Monument Sealed · Deed #{String(sealedResult.relicId).padStart(3, '0')}
                      </h2>
                    </div>

                    <div className="flex flex-col gap-1 font-body text-[15px] text-[#5A5247] text-pretty">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>
                          Primary archive:{' '}
                          <span className="text-[#1C1A17] font-medium">
                            {arweaveStorage.isSandbox
                              ? 'Stored in Local Browser Sandbox'
                              : networkConfig.arweaveMode === 'turbo-sandbox'
                                ? 'Stored on Arweave (ar.io Sandbox)'
                                : 'Stored on Arweave'}
                          </span>
                        </span>
                        {(() => {
                          const verifyUrl =
                            sealedResult.primaryGatewayUrl ??
                            buildArweaveGatewayUrl(
                              sealedResult.primaryUri,
                              networkConfig.arweaveGatewayUrl,
                            );
                          if (verifyUrl === null) return null;
                          return (
                            <a
                              href={verifyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-body text-[14px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 transition-colors"
                            >
                              Verify Archive File ↗
                            </a>
                          );
                        })()}
                      </div>
                      <p>
                        {sealedResult.mirrorUri.trim().length > 0 &&
                        sealedResult.mirrorStatus === 'mirrored'
                          ? 'Backup mirror (0G Storage): Synced independently.'
                          : 'Backup mirror (0G Storage): Not synced yet — optional independent mirror can be added separately without affecting your monument.'}
                      </p>
                    </div>

                    {sealedResult.txHash !== undefined && (
                      <a
                        href={buildTxExplorerUrl(sealedResult.txHash, networkConfig.explorerBaseUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="self-start font-body text-[14px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 transition-colors mt-0.5"
                      >
                        View Registry Transaction ↗
                      </a>
                    )}
                  </div>

                  {/* Printable A4 Family Relic Passport Preview Card */}
                  <div className="bg-[#FBF9F4] border border-[#D9D0BE] passport-card-shadow rounded-xl p-6 flex flex-col gap-5">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-6">
                      <div className="flex flex-col gap-4 flex-1 min-w-0">
                        <div className="flex flex-col gap-1">
                          <span className="font-body text-[12px] font-semibold text-[#7A4E2D]">
                            Family Relic Passport · A4 Print Edition
                          </span>
                          <h3 className="font-display text-[24px] leading-snug text-[#1C1A17] break-words">
                            {sealedResult.manifest.core.full_name}
                          </h3>
                          <span className="font-body text-[14px] text-[#5A5247]">
                            {sealedResult.manifest.core.birth_date_display} —{' '}
                            {sealedResult.manifest.core.death_date_display}
                          </span>
                          <span className="font-label text-[12px] uppercase text-[#5A5247] tabular-nums mt-0.5">
                            ARCHIVE NO. {String(sealedResult.relicId).padStart(3, '0')} · EDITION{' '}
                            {sealedResult.edition}
                          </span>
                        </div>

                        <div className="border-t border-[#D9D0BE] pt-3 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="font-body text-[13px] font-medium text-[#5A5247]">
                              Recovery key
                            </span>
                            <button
                              type="button"
                              onClick={() => setRevealKey((prev) => !prev)}
                              className="font-body text-[13px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 cursor-pointer"
                            >
                              {revealKey ? 'Hide' : 'Reveal'}
                            </button>
                          </div>
                          <p className="font-label text-[13px] text-[#1C1A17] tabular-nums break-all">
                            {revealKey
                              ? formatRecoveryKeyGroups(sealedResult.dekBase58)
                              : maskRecoveryKey(sealedResult.dekBase58)}
                          </p>
                        </div>

                        <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                          Print and keep with family papers. Opens in any modern browser without an
                          account.
                        </p>
                      </div>

                      {qrMatrix !== null && (
                        <div className="flex flex-col items-center gap-1.5 shrink-0">
                          <div className="border border-[#D9D0BE] bg-white p-2 rounded-lg">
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
                                      fill="#1C1A17"
                                    />
                                  ) : null,
                                ),
                              )}
                            </svg>
                          </div>
                          <span className="font-label text-[11px] text-[#5A5247] tabular-nums">
                            DEED #{String(sealedResult.relicId).padStart(3, '0')}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="border-t border-[#D9D0BE] pt-4 flex flex-col gap-3">
                      <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                        Save your PDF Passport before leaving this screen — the Recovery Key is
                        never stored on a server.
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            downloadBytes(
                              sealedResult.encrypted,
                              `monument-${String(sealedResult.relicId).padStart(3, '0')}-edition-${sealedResult.edition}.relic.enc`,
                              'application/octet-stream',
                            )
                          }
                          className="qm-btn-secondary rounded-full px-5 cursor-pointer"
                        >
                          Download Encrypted Archive (.relic.enc)
                        </button>

                        <button
                          type="button"
                          disabled={isGeneratingPdf}
                          onClick={() => void handleDownloadPassportPdf()}
                          className="qm-btn-primary rounded-full px-6 disabled:opacity-55 cursor-pointer"
                        >
                          {isGeneratingPdf
                            ? 'Preparing Passport PDF...'
                            : 'Download Printable Passport (PDF)'}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Family Pass Link Box */}
                  <div className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-6 flex flex-col gap-3">
                    <span className="font-body text-[14px] font-medium text-[#1C1A17]">
                      Family Pass link
                    </span>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                      <input
                        type="text"
                        readOnly
                        value={sealedResult.familyPassUrl}
                        aria-label="Private Family Pass link"
                        className="qm-input flex-1 font-label text-[13px]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyFamilyPassLink()}
                        className="qm-btn-secondary shrink-0 rounded-full px-5 cursor-pointer"
                      >
                        {copiedLink ? 'Copied for Family Chat' : 'Copy Link for Family Chat'}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <p className="font-body text-[14px] text-[#5A5247]">
                        Keep this link like a key to your home.
                      </p>
                      <a
                        href={sealedResult.familyPassUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="qm-btn-secondary rounded-full px-5"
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
                <div className="w-full border-t border-[#D9D0BE]" aria-hidden="true" />
                <section
                  aria-label="Previously sealed monument"
                  className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-xl p-6 flex flex-col gap-4"
                >
                  <div className="flex flex-col gap-1">
                    <span className="font-body text-[14px] font-semibold text-[#5A5247] tabular-nums">
                      Previously sealed · Deed #{String(draft.sealedMeta.relicId).padStart(3, '0')}{' '}
                      · Edition {draft.sealedMeta.edition}
                    </span>
                    <p className="font-body text-[14px] text-[#5A5247] text-pretty">
                      For privacy, the Recovery Key from Edition {draft.sealedMeta.edition} is not
                      stored on disk or server. If you need a fresh Passport or Recovery Key, seal
                      Edition {draft.sealedMeta.edition + 1} above.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#D9D0BE]">
                    <button
                      type="button"
                      disabled={isDownloadingSavedEnc}
                      onClick={() => void handleDownloadSavedArchive()}
                      className="qm-btn-secondary rounded-full px-5 disabled:opacity-55 cursor-pointer"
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
                        className="font-body text-[14px] font-medium text-[#7A4E2D] hover:underline underline-offset-4 transition-colors"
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
