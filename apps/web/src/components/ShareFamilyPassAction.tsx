import { useEffect, useRef, useState } from 'react';
import {
  shareFamilyPass,
  type ShareNavigatorLike,
} from '../services/shareFamilyPass.js';

export interface ShareFamilyPassActionProps {
  fullName: string;
  familyPassUrl: string;
  /** 'card' for prominent post-sealing sharing; 'quiet' for live Ownership Deed sheet. */
  variant?: 'card' | 'quiet';
  /** Fired when the full Family Pass URL (with key) was shared or copied. */
  onFullPassShared?: () => void;
  /** Optional test override for navigator.share / clipboard. */
  navigatorOverride?: ShareNavigatorLike | null;
}

/**
 * Reusable native Web Share + clipboard Family Pass sharing control with an optional
 * split-channel "Share link without key" secondary action.
 */
export function ShareFamilyPassAction({
  fullName,
  familyPassUrl,
  variant = 'card',
  onFullPassShared,
  navigatorOverride,
}: ShareFamilyPassActionProps) {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<'full' | 'without-key' | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  const flashStatus = (message: string) => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
    }
    setStatusMessage(message);
    clearTimerRef.current = setTimeout(() => {
      setStatusMessage(null);
      clearTimerRef.current = null;
    }, 3200);
  };

  const handleShare = async (includeKey: boolean) => {
    if (busyMode !== null) {
      return;
    }
    setBusyMode(includeKey ? 'full' : 'without-key');
    try {
      const result = await shareFamilyPass({
        fullName,
        fullUrl: familyPassUrl,
        includeKey,
        ...(navigatorOverride !== undefined ? { navigator: navigatorOverride } : {}),
      });

      if (result.outcome === 'shared') {
        if (includeKey) {
          onFullPassShared?.();
          flashStatus('Family Pass shared');
        } else {
          flashStatus('Link without key shared');
        }
      } else if (result.outcome === 'copied') {
        if (includeKey) {
          onFullPassShared?.();
          flashStatus('Family Pass link copied');
        } else {
          flashStatus('Link without key copied');
        }
      } else if (result.outcome === 'failed') {
        flashStatus('Unable to copy automatically — please copy the link manually.');
      }
    } finally {
      setBusyMode(null);
    }
  };

  const isQuiet = variant === 'quiet';

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          disabled={busyMode !== null}
          onClick={() => void handleShare(true)}
          className={
            isQuiet
              ? 'w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-2 text-light-on-surface transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 cursor-pointer'
              : 'qm-btn-primary w-full sm:w-auto rounded-full px-5 inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer'
          }
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 10.5V2.5" />
            <path d="M4.75 5.5L8 2.25L11.25 5.5" />
            <path d="M3 9.5v3a1.25 1.25 0 0 0 1.25 1.25h7.5A1.25 1.25 0 0 0 13 12.5v-3" />
          </svg>
          <span className={isQuiet ? 'font-label text-label-lg' : ''}>
            Share Family Pass
          </span>
        </button>

        <button
          type="button"
          disabled={busyMode !== null}
          onClick={() => void handleShare(false)}
          className={
            isQuiet
              ? 'inline-flex items-center justify-center sm:justify-start min-h-[40px] px-1 font-body text-[0.875rem] text-light-on-surface-variant hover:text-light-on-surface hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-sm disabled:opacity-60 cursor-pointer'
              : 'inline-flex items-center justify-center sm:justify-start min-h-[40px] px-1 font-body text-[0.875rem] font-medium text-[#5A5247] hover:text-[#1C1A17] hover:underline underline-offset-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] rounded-sm disabled:opacity-60 cursor-pointer'
          }
        >
          Share link without key
        </button>
      </div>

      <p
        className={
          isQuiet
            ? 'font-body text-[0.8125rem] text-light-on-surface-variant'
            : 'font-body text-[0.8125rem] text-[#5A5247]'
        }
      >
        Send the key separately for extra privacy
      </p>

      {statusMessage !== null && (
        <span
          role="status"
          aria-live="polite"
          className="font-body text-[0.8125rem] font-medium text-[#4E5947]"
        >
          {statusMessage}
        </span>
      )}
    </div>
  );
}
