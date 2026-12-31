import { useState, type FormEvent } from 'react';
import { formatShortAddress } from '../config/network.js';
import {
  RELIC_STATUS_REVOKED,
  ZERO_ADDRESS,
  formatRelicStatusLabel,
  validateOptionalSuccessorAddress,
  validateProposedKeeperAddress,
  type InheritanceClaimRecord,
  type KeeperSigner,
  type RelicRecord,
  type RelicRegistryAdapter,
} from '../services/chain.js';
import {
  extractKeeperTechnicalDetail,
  formatKeeperProviderError,
} from '../services/keeperAccount.js';

export interface StewardshipActionContext {
  registry: RelicRegistryAdapter;
  activeAddress: `0x${string}`;
  chainName: string;
  getSigner: () => Promise<KeeperSigner>;
  onRefresh: () => Promise<void>;
}

function formatUnlockDate(unixSec: number): string {
  const date = new Date(unixSec * 1000);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown date';
  }
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function formatRemainingDays(unlockAtSec: number): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = unlockAtSec - nowSec;
  if (diffSec <= 0) {
    return 'Waiting period complete — ready to finalize';
  }
  const days = Math.ceil(diffSec / 86_400);
  return days === 1 ? '1 day remaining' : `${days} days remaining`;
}

function ErrorNotice({
  message,
  technicalDetail,
}: {
  message: string;
  technicalDetail: string | null;
}) {
  return (
    <div
      role="alert"
      className="px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex flex-col gap-1.5 font-body text-[14px] text-[#8A2C17]"
    >
      <span>{message}</span>
      {technicalDetail !== null && technicalDetail.trim().length > 0 && (
        <details className="text-[#5A5247]">
          <summary className="cursor-pointer font-body text-[12px] font-medium text-[#8A2C17] hover:underline underline-offset-4 select-none">
            Technical details
          </summary>
          <div className="mt-1.5 px-3 py-2 bg-[#FBF9F4] border border-[#E5C9BE] rounded font-label text-xs text-[#1C1A17] break-all whitespace-pre-wrap">
            {technicalDetail}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * Prominent banner shown to the current Keeper whenever a successor has started
 * a 30-day inheritance handover claim on a monument.
 */
export function PendingInheritanceClaimBanner({
  relicId,
  claim,
  chainName,
  onCancelClaim,
  isCancelling = false,
  error = null,
  technicalDetail = null,
}: {
  relicId: number;
  claim: InheritanceClaimRecord;
  chainName: string;
  onCancelClaim?: () => void;
  isCancelling?: boolean;
  error?: string | null;
  technicalDetail?: string | null;
}) {
  if (!claim.active) {
    return null;
  }

  const padded = String(relicId).padStart(3, '0');

  return (
    <div
      role="alert"
      className="bg-[#FFF1C2] border border-[#D4B45A] rounded-xl px-4 sm:px-5 py-4 flex flex-col gap-3 text-[#5C4400] min-w-0"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 min-w-0">
        <div className="flex flex-col gap-1 min-w-0">
          <span className="font-body text-[14px] font-semibold text-[#4A3600] break-words">
            Pending handover claim on Archive #{padded}
          </span>
          <p className="font-body text-[14px] leading-relaxed text-[#5C4400] text-pretty break-words">
            Successor{' '}
            <span className="font-label text-[13px] tabular-nums break-all">
              {formatShortAddress(claim.claimant)}
            </span>{' '}
            started a 30-day handover on {chainName}. If you are still caring for this monument,
            cancel the claim below or publish any update to stop it automatically.
          </p>
          <p className="font-body text-[13px] text-[#5C4400]/90 break-words">
            Earliest handover date: <strong>{formatUnlockDate(claim.unlockAt)}</strong> (
            {formatRemainingDays(claim.unlockAt)})
          </p>
        </div>

        {onCancelClaim !== undefined && (
          <button
            type="button"
            disabled={isCancelling}
            onClick={onCancelClaim}
            className="w-full sm:w-auto shrink-0 min-h-[44px] rounded-full px-4 py-2 bg-[#4A3600] text-[#FFF9E8] font-body text-[14px] font-medium hover:bg-[#3A2A00] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {isCancelling ? 'Cancelling...' : 'Cancel Inheritance Claim'}
          </button>
        )}
      </div>

      {error !== null && (
        <ErrorNotice message={error} technicalDetail={technicalDetail} />
      )}
    </div>
  );
}

/**
 * Collapsible Keeper Stewardship & Succession controls for any owned, non-revoked monument:
 * - Trusted Successor (Co-Guardian)
 * - Two-step Keepership Transfer (Offer / Cancel Offer)
 * - Two-step Honest Revoke Registry Record
 */
export function StewardshipSuccessionPanel({
  record,
  claim,
  pendingKeeper,
  context,
  defaultOpen = false,
}: {
  record: RelicRecord;
  claim: InheritanceClaimRecord | null;
  pendingKeeper: `0x${string}`;
  context: StewardshipActionContext;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [guardianInput, setGuardianInput] = useState(
    record.coGuardian !== ZERO_ADDRESS ? record.coGuardian : '',
  );
  const [proposedKeeperInput, setProposedKeeperInput] = useState('');
  const [revokeConfirmText, setRevokeConfirmText] = useState('');
  const [revokeOpen, setRevokeOpen] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [technicalDetail, setTechnicalDetail] = useState<string | null>(null);

  if (record.status === RELIC_STATUS_REVOKED) {
    return null;
  }

  const padded = String(record.relicId).padStart(3, '0');
  const expectedConfirmToken = String(record.relicId);
  const revokeReady =
    revokeConfirmText.trim() === expectedConfirmToken ||
    revokeConfirmText.trim() === `#${padded}` ||
    revokeConfirmText.trim() === padded;

  const clearFeedback = () => {
    setErrorMsg(null);
    setTechnicalDetail(null);
    setStatusMessage(null);
  };

  const handleFailure = (err: unknown) => {
    setErrorMsg(formatKeeperProviderError(err, context.chainName));
    setTechnicalDetail(extractKeeperTechnicalDetail(err));
  };

  const handleUpdateGuardian = async (event: FormEvent) => {
    event.preventDefault();
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('guardian');
    try {
      const normalized = validateOptionalSuccessorAddress(
        guardianInput,
        context.activeAddress,
        context.registry.registryAddress,
      );
      const signer = await context.getSigner();
      await context.registry.setCoGuardian(record.relicId, normalized, signer);
      setGuardianInput(normalized === ZERO_ADDRESS ? '' : normalized);
      setStatusMessage(
        normalized === ZERO_ADDRESS
          ? 'Trusted successor cleared.'
          : 'Trusted successor updated.',
      );
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearGuardian = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('guardian-clear');
    try {
      const signer = await context.getSigner();
      await context.registry.setCoGuardian(record.relicId, ZERO_ADDRESS, signer);
      setGuardianInput('');
      setStatusMessage('Trusted successor cleared.');
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOfferKeepership = async (event: FormEvent) => {
    event.preventDefault();
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('offer');
    try {
      const normalized = validateProposedKeeperAddress(
        proposedKeeperInput,
        context.activeAddress,
        context.registry.registryAddress,
      );
      const signer = await context.getSigner();
      await context.registry.offerKeepership(record.relicId, normalized, signer);
      setProposedKeeperInput('');
      setStatusMessage(
        'Keepership offer recorded. The recipient must accept from their own Keeper account.',
      );
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelOffer = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('cancel-offer');
    try {
      const signer = await context.getSigner();
      await context.registry.cancelKeepershipOffer(record.relicId, signer);
      setStatusMessage('Pending keepership offer cancelled.');
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelClaim = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('cancel-claim');
    try {
      const signer = await context.getSigner();
      await context.registry.cancelInheritance(record.relicId, signer);
      setStatusMessage('Active handover claim cancelled.');
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevoke = async () => {
    if (busyAction !== null || !revokeReady) return;
    clearFeedback();
    setBusyAction('revoke');
    try {
      const signer = await context.getSigner();
      await context.registry.revokeRelic(record.relicId, signer);
      setRevokeConfirmText('');
      setRevokeOpen(false);
      setStatusMessage(`Archive #${padded} has been marked as revoked in the registry.`);
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      aria-label="Stewardship and succession"
      className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] overflow-hidden"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-[56px] px-4 sm:px-5 py-3.5 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-[#EFEAE0]/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#7A4E2D]"
      >
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="font-body text-[0.9375rem] font-semibold text-[#1C1A17]">
            Stewardship &amp; Succession
          </span>
          <span className="sm:hidden font-body text-[0.8125rem] leading-snug text-[#5A5247]">
            Trusted successor, transfer, or revoke
          </span>
          <span className="hidden sm:block font-body text-[0.8125rem] text-[#5A5247]">
            Manage the trusted successor, offer keepership to another person, or revoke this record
          </span>
        </div>
        {/* Mobile right chevron indicator (clean tappable card) */}
        <span
          aria-hidden="true"
          className="sm:hidden w-9 h-9 rounded-[10px] bg-[#EFEAE0]/80 border border-[#D9D0BE] flex items-center justify-center text-[#7A4E2D] shrink-0"
        >
          <svg
            className={`w-4 h-4 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
            viewBox="0 0 16 16"
            fill="none"
          >
            <path
              d="M6 3.5L10.5 8L6 12.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        {/* Desktop secondary Manage toggle */}
        <span className="hidden sm:inline-flex items-center justify-center min-h-[36px] px-3 rounded-[10px] border border-[#D9D0BE] bg-[#F5F0E6]/70 font-body text-[0.8125rem] font-medium text-[#7A4E2D] shrink-0">
          {open ? 'Hide' : 'Manage'}
        </span>
      </button>

      {open && (
        <div className="border-t border-[#D9D0BE] px-4 sm:px-5 py-5 flex flex-col gap-6 min-w-0">
          {claim?.active && (
            <PendingInheritanceClaimBanner
              relicId={record.relicId}
              claim={claim}
              chainName={context.chainName}
              isCancelling={busyAction === 'cancel-claim'}
              onCancelClaim={() => void handleCancelClaim()}
            />
          )}

          {statusMessage !== null && (
            <p
              role="status"
              className="px-4 py-2.5 bg-[#EDF2EA] border border-[#B8C4AF] rounded-lg font-body text-[14px] text-[#35442D]"
            >
              {statusMessage}
            </p>
          )}

          {errorMsg !== null && (
            <ErrorNotice message={errorMsg} technicalDetail={technicalDetail} />
          )}

          {/* 1. Trusted Successor (Co-Guardian) */}
          <form onSubmit={(e) => void handleUpdateGuardian(e)} className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 className="font-body text-[14px] font-semibold text-[#1C1A17]">
                Trusted Successor
              </h3>
              <p className="font-body text-[13px] text-[#5A5247] text-pretty">
                Current:{' '}
                <span className="font-label text-[12px] text-[#1C1A17]">
                  {record.coGuardian !== ZERO_ADDRESS
                    ? formatShortAddress(record.coGuardian)
                    : 'None designated'}
                </span>
                . A successor can request keepership after a 30-day waiting period if you lose
                access.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                aria-label="Trusted successor address"
                value={guardianInput}
                onChange={(e) => setGuardianInput(e.target.value)}
                placeholder="0x... (optional)"
                spellCheck={false}
                autoComplete="off"
                className="qm-input flex-1 font-label text-base sm:text-[13px] text-[#1C1A17]"
              />
              <button
                type="submit"
                disabled={busyAction !== null}
                className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-5 cursor-pointer disabled:opacity-60"
              >
                {busyAction === 'guardian' ? 'Saving...' : 'Update Successor'}
              </button>
              {record.coGuardian !== ZERO_ADDRESS && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleClearGuardian()}
                  className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-4 text-[#5A5247] cursor-pointer disabled:opacity-60"
                >
                  Clear
                </button>
              )}
            </div>
          </form>

          <div className="border-t border-[#D9D0BE]" aria-hidden="true" />

          {/* 2. Two-Step Keepership Transfer */}
          <div className="flex flex-col gap-3 min-w-0">
            <div className="flex flex-col gap-0.5">
              <h3 className="font-body text-[14px] font-semibold text-[#1C1A17]">
                Transfer Keepership (Two-Step)
              </h3>
              <p className="font-body text-[13px] text-[#5A5247] text-pretty">
                Propose handing this monument to another family member. Keepership only moves after
                the recipient accepts from their own account.
              </p>
            </div>

            {pendingKeeper !== ZERO_ADDRESS ? (
              <div className="px-4 py-3 bg-[#F5F0E6] border border-[#D9D0BE] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                <div className="flex flex-col gap-0.5 min-w-0">
                  <span className="font-body text-[13px] font-medium text-[#1C1A17]">
                    Pending offer waiting for acceptance
                  </span>
                  <span className="font-label text-[12px] text-[#5A5247] break-all [overflow-wrap:anywhere]">
                    Recipient: {pendingKeeper}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancelOffer()}
                  className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-4 cursor-pointer disabled:opacity-60"
                >
                  {busyAction === 'cancel-offer' ? 'Cancelling...' : 'Cancel Offer'}
                </button>
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleOfferKeepership(e)}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="text"
                  aria-label="Proposed keeper address"
                  value={proposedKeeperInput}
                  onChange={(e) => setProposedKeeperInput(e.target.value)}
                  placeholder="0x... recipient account address"
                  spellCheck={false}
                  autoComplete="off"
                  className="qm-input flex-1 font-label text-base sm:text-[13px] text-[#1C1A17]"
                />
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-5 cursor-pointer disabled:opacity-60"
                >
                  {busyAction === 'offer' ? 'Offering...' : 'Offer Keepership'}
                </button>
              </form>
            )}
          </div>

          <div className="border-t border-[#D9D0BE]" aria-hidden="true" />

          {/* 3. Two-Step Honest Revoke */}
          <div className="flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5 min-w-0">
                <h3 className="font-body text-[14px] font-semibold text-[#8A2C17]">
                  Revoke Registry Record
                </h3>
                <p className="font-body text-[13px] text-[#5A5247] text-pretty">
                  Permanently marks Archive #{padded} as revoked and removes it from both your shelf
                  and any successor&apos;s shelf.
                </p>
              </div>
              <button
                type="button"
                aria-expanded={revokeOpen}
                onClick={() => {
                  setRevokeOpen((v) => !v);
                  setRevokeConfirmText('');
                }}
                className="inline-flex items-center min-h-[44px] font-body text-[13px] font-medium text-[#8A2C17] underline underline-offset-4 cursor-pointer shrink-0"
              >
                {revokeOpen ? 'Close' : 'Revoke record...'}
              </button>
            </div>

            {revokeOpen && (
              <div className="px-4 py-4 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex flex-col gap-3">
                <p className="font-body text-[13px] leading-relaxed text-[#6E2312] text-pretty">
                  <strong>Important:</strong> Revoking is permanent and stops future editions or
                  handovers on {context.chainName}. Because encrypted archive files are stored on
                  decentralized networks (or downloaded locally), anyone who already holds both the
                  encrypted file and its Family Pass key can still read their existing copy.
                </p>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    aria-label={`Type ${record.relicId} to confirm revoking Archive #${padded}`}
                    value={revokeConfirmText}
                    onChange={(e) => setRevokeConfirmText(e.target.value)}
                    placeholder={`Type ${record.relicId} to confirm`}
                    autoComplete="off"
                    className="qm-input flex-1 text-base sm:text-[14px] text-[#1C1A17]"
                  />
                  <button
                    type="button"
                    disabled={!revokeReady || busyAction !== null}
                    onClick={() => void handleRevoke()}
                    className="w-full sm:w-auto shrink-0 min-h-[44px] rounded-full px-5 bg-[#8A2C17] text-[#FBF9F4] font-body text-[14px] font-medium hover:bg-[#6E2312] disabled:opacity-45 transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    {busyAction === 'revoke' ? 'Revoking...' : 'Confirm Revoke'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Detail view shown when the signed-in account selects an item under
 * "Entrusted as Successor" in the Family Shelf sidebar.
 */
export function EntrustedSuccessorCard({
  record,
  claim,
  context,
}: {
  record: RelicRecord;
  claim: InheritanceClaimRecord | null;
  context: StewardshipActionContext;
}) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [renounceConfirmOpen, setRenounceConfirmOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [technicalDetail, setTechnicalDetail] = useState<string | null>(null);

  const padded = String(record.relicId).padStart(3, '0');
  const nowSec = Math.floor(Date.now() / 1000);
  const hasActiveClaim = claim?.active === true;
  const isClaimant =
    hasActiveClaim && claim.claimant.toLowerCase() === context.activeAddress.toLowerCase();
  const canFinalize = isClaimant && nowSec >= claim.unlockAt;

  const clearFeedback = () => {
    setErrorMsg(null);
    setTechnicalDetail(null);
    setStatusMessage(null);
  };

  const handleFailure = (err: unknown) => {
    setErrorMsg(formatKeeperProviderError(err, context.chainName));
    setTechnicalDetail(extractKeeperTechnicalDetail(err));
  };

  const handleInitiate = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('initiate');
    try {
      const signer = await context.getSigner();
      await context.registry.initiateInheritance(record.relicId, signer);
      setStatusMessage(
        '30-day handover period started. If the current Keeper does not cancel, you can finalize after the waiting period.',
      );
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleFinalize = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('finalize');
    try {
      const signer = await context.getSigner();
      await context.registry.finalizeInheritance(record.relicId, signer);
      setStatusMessage(`Keepership of Archive #${padded} has been transferred to your account.`);
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenounce = async () => {
    if (busyAction !== null) return;
    clearFeedback();
    setBusyAction('renounce');
    try {
      const signer = await context.getSigner();
      await context.registry.renounceCoGuardian(record.relicId, signer);
      setRenounceConfirmOpen(false);
      setStatusMessage(`You have stepped down as successor for Archive #${padded}.`);
      await context.onRefresh();
    } catch (err) {
      handleFailure(err);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      aria-label="Entrusted monument record"
      className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-6 flex flex-col gap-5 min-w-0"
    >
      <div className="flex flex-col gap-1.5 min-w-0">
        <span className="font-body text-[0.8125rem] font-semibold text-[#7A4E2D]">
          Entrusted as Successor · {formatRelicStatusLabel(record.status)}
        </span>
        <h1 className="font-display qm-heading-sub text-[#1C1A17] break-words">
          Archive #{padded} · Edition {record.edition}
        </h1>
        <p className="font-body text-[15px] text-[#5A5247] text-pretty">
          The current Keeper (
          <span className="font-label text-[13px] text-[#1C1A17]">
            {formatShortAddress(record.keeper)}
          </span>
          ) designated your account as trusted successor on {context.chainName}.
        </p>
      </div>

      {statusMessage !== null && (
        <p
          role="status"
          className="px-4 py-3 bg-[#EDF2EA] border border-[#B8C4AF] rounded-lg font-body text-[14px] text-[#35442D]"
        >
          {statusMessage}
        </p>
      )}

      {errorMsg !== null && (
        <ErrorNotice message={errorMsg} technicalDetail={technicalDetail} />
      )}

      <div className="bg-[#F5F0E6]/70 border border-[#D9D0BE] rounded-xl p-4 sm:p-5 flex flex-col gap-3">
        <h2 className="font-body text-[14px] font-semibold text-[#1C1A17]">
          Handover Status
        </h2>
        {hasActiveClaim ? (
          <div className="flex flex-col gap-3">
            <p className="font-body text-[14px] text-[#1C1A17] text-pretty">
              A 30-day handover claim is active. Earliest completion date:{' '}
              <strong>{formatUnlockDate(claim.unlockAt)}</strong> (
              {formatRemainingDays(claim.unlockAt)}).
            </p>
            {canFinalize && (
              <div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleFinalize()}
                  className="qm-btn-primary w-full sm:w-auto rounded-full px-5 cursor-pointer disabled:opacity-60"
                >
                  {busyAction === 'finalize' ? 'Completing...' : 'Complete Inheritance'}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="font-body text-[14px] text-[#5A5247] text-pretty">
              If the current Keeper has lost access, you can start a 30-day handover waiting
              period. The Keeper can cancel at any time during those 30 days.
            </p>
            <button
              type="button"
              disabled={busyAction !== null || record.status === RELIC_STATUS_REVOKED}
              onClick={() => void handleInitiate()}
              className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-5 cursor-pointer disabled:opacity-60"
            >
              {busyAction === 'initiate' ? 'Starting...' : 'Initiate Inheritance'}
            </button>
          </div>
        )}
      </div>

      {record.status !== RELIC_STATUS_REVOKED && (
        <div className="border-t border-[#D9D0BE] pt-4 flex flex-col gap-3">
          {!renounceConfirmOpen ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-body text-[13px] text-[#5A5247]">
                If you prefer not to hold successor responsibility, you may step down at any time.
              </p>
              <button
                type="button"
                onClick={() => setRenounceConfirmOpen(true)}
                className="inline-flex items-center min-h-[44px] font-body text-[13px] font-medium text-[#8A2C17] underline underline-offset-4 cursor-pointer"
              >
                Step Down as Successor
              </button>
            </div>
          ) : (
            <div className="px-4 py-3 bg-[#FDF2EE] border border-[#C97A63] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span className="font-body text-[14px] text-[#6E2312]">
                Confirm stepping down as successor for Archive #{padded}?
              </span>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setRenounceConfirmOpen(false)}
                  className="qm-btn-secondary w-full sm:w-auto rounded-full px-4 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRenounce()}
                  className="w-full sm:w-auto min-h-[44px] rounded-full px-4 bg-[#8A2C17] text-[#FBF9F4] font-body text-[14px] font-medium hover:bg-[#6E2312] disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'renounce' ? 'Updating...' : 'Confirm Step Down'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Calm drawer/card allowing an invited family member to look up a pending
 * keepership transfer offer by Archive number and accept it.
 */
export function AcceptKeepershipOfferCard({
  context,
  onClose,
}: {
  context: StewardshipActionContext;
  onClose?: () => void;
}) {
  const [archiveIdInput, setArchiveIdInput] = useState('');
  const [checkedId, setCheckedId] = useState<number | null>(null);
  const [pendingAddress, setPendingAddress] = useState<`0x${string}` | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [technicalDetail, setTechnicalDetail] = useState<string | null>(null);

  const isEligible =
    pendingAddress !== null &&
    pendingAddress !== ZERO_ADDRESS &&
    pendingAddress.toLowerCase() === context.activeAddress.toLowerCase();

  const handleCheck = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = archiveIdInput.trim().replace(/^#/, '');
    if (!/^\d+$/.test(cleaned)) {
      setErrorMsg('Please enter a numeric Archive number (for example, 3).');
      return;
    }
    const relicId = Number.parseInt(cleaned, 10);
    setErrorMsg(null);
    setTechnicalDetail(null);
    setStatusMessage(null);
    setIsChecking(true);
    try {
      const pending = await context.registry.getPendingKeeper(relicId);
      setCheckedId(relicId);
      setPendingAddress(pending);
      if (pending === ZERO_ADDRESS) {
        setStatusMessage(`There is no active keepership offer for Archive #${String(relicId).padStart(3, '0')}.`);
      } else if (pending.toLowerCase() !== context.activeAddress.toLowerCase()) {
        setStatusMessage(
          `Archive #${String(relicId).padStart(3, '0')} is offered to ${formatShortAddress(pending)}, not your currently signed-in account.`,
        );
      }
    } catch (err) {
      setErrorMsg(formatKeeperProviderError(err, context.chainName));
      setTechnicalDetail(extractKeeperTechnicalDetail(err));
    } finally {
      setIsChecking(false);
    }
  };

  const handleAccept = async () => {
    if (checkedId === null || !isEligible || isAccepting) return;
    setErrorMsg(null);
    setTechnicalDetail(null);
    setStatusMessage(null);
    setIsAccepting(true);
    try {
      const signer = await context.getSigner();
      await context.registry.acceptKeepership(checkedId, signer);
      setStatusMessage(
        `You are now the Keeper of Archive #${String(checkedId).padStart(3, '0')}.`,
      );
      setPendingAddress(null);
      setArchiveIdInput('');
      await context.onRefresh();
    } catch (err) {
      setErrorMsg(formatKeeperProviderError(err, context.chainName));
      setTechnicalDetail(extractKeeperTechnicalDetail(err));
    } finally {
      setIsAccepting(false);
    }
  };

  return (
    <section
      aria-label="Accept keepership offer"
      className="bg-[#FBF9F4] border border-[#D9D0BE] rounded-[14px] shadow-[var(--shadow-card)] p-4 sm:p-5 flex flex-col gap-3 min-w-0"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <h2 className="font-body text-[15px] font-semibold text-[#1C1A17]">
            Accept Incoming Keepership Offer
          </h2>
          <p className="font-body text-[13px] text-[#5A5247] text-pretty">
            If another Keeper offered you a monument, enter its Archive number to review and accept.
          </p>
        </div>
        {onClose !== undefined && (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center min-h-[44px] px-2 font-body text-[13px] text-[#5A5247] hover:text-[#1C1A17] cursor-pointer shrink-0"
          >
            Close
          </button>
        )}
      </div>

      <form onSubmit={(e) => void handleCheck(e)} className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          aria-label="Archive number"
          value={archiveIdInput}
          onChange={(e) => {
            setArchiveIdInput(e.target.value);
            setPendingAddress(null);
            setCheckedId(null);
          }}
          placeholder="Archive number (e.g. 3)"
          inputMode="numeric"
          className="qm-input flex-1 text-base sm:text-[14px] text-[#1C1A17]"
        />
        <button
          type="submit"
          disabled={isChecking}
          className="qm-btn-secondary w-full sm:w-auto shrink-0 rounded-[10px] px-5 cursor-pointer disabled:opacity-60"
        >
          {isChecking ? 'Checking...' : 'Check Offer'}
        </button>
      </form>

      {isEligible && checkedId !== null && (
        <div className="px-4 py-3 bg-[#EDF2EA] border border-[#B8C4AF] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="font-body text-[14px] text-[#35442D]">
            Archive #{String(checkedId).padStart(3, '0')} is ready for your account to accept.
          </span>
          <button
            type="button"
            disabled={isAccepting}
            onClick={() => void handleAccept()}
            className="qm-btn-primary w-full sm:w-auto shrink-0 rounded-full px-5 cursor-pointer disabled:opacity-60"
          >
            {isAccepting ? 'Accepting...' : 'Accept Keepership'}
          </button>
        </div>
      )}

      {statusMessage !== null && (
        <p role="status" className="font-body text-[14px] text-[#5A5247]">
          {statusMessage}
        </p>
      )}

      {errorMsg !== null && (
        <ErrorNotice message={errorMsg} technicalDetail={technicalDetail} />
      )}
    </section>
  );
}
