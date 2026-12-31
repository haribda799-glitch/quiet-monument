import { useState } from 'react';
import {
  getActiveNetworkConfig,
  type ArweaveMode,
  type NetworkConfig,
} from '../config/network.js';

export interface TestnetBannerProps {
  isSandbox: boolean;
  arweaveMode?: ArweaveMode;
}

export interface TestnetBannerCopy {
  compactLabel: string;
  fullMessage: string;
}

/**
 * Resolves compact mobile and full desktop copy for the environment strip.
 * Returns `null` when running on Base Mainnet with non-sandbox storage.
 */
export function getTestnetBannerCopy(
  isSandbox: boolean,
  networkConfig: Pick<NetworkConfig, 'isTestnet' | 'chainName' | 'arweaveMode'>,
  arweaveMode?: ArweaveMode,
): TestnetBannerCopy | null {
  const effectiveArweaveMode = arweaveMode ?? networkConfig.arweaveMode;

  if (!isSandbox && !networkConfig.isTestnet && effectiveArweaveMode !== 'turbo-sandbox') {
    return null;
  }

  if (effectiveArweaveMode === 'turbo-sandbox') {
    return {
      compactLabel: `Test mode · ${networkConfig.chainName} · ~3d expiry`,
      fullMessage: `Test mode (${networkConfig.chainName} + ar.io Sandbox) — test uploads expire after ~3 days and are not permanent.`,
    };
  }
  if (isSandbox) {
    return {
      compactLabel: 'Local sandbox · Browser only',
      fullMessage: 'Local sandbox mode — entries stay only in this browser.',
    };
  }
  return {
    compactLabel: `Test mode · ${networkConfig.chainName}`,
    fullMessage: `Test mode (${networkConfig.chainName}) — records are for testing and not permanent.`,
  };
}

/**
 * Slim high-contrast environment notice strip shown on Keeper Workspace and Sealing Desk.
 * - On `< md`, collapses into a single compact line with `Details` and dismiss controls.
 * - On `>= md`, renders the calm single-line full explanation.
 * - Hidden automatically when running on Base Mainnet with non-sandbox storage.
 */
export function TestnetBanner({ isSandbox, arweaveMode }: TestnetBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const networkConfig = getActiveNetworkConfig();
  const copy = getTestnetBannerCopy(isSandbox, networkConfig, arweaveMode);

  if (copy === null || dismissed) {
    return null;
  }

  return (
    <div
      role="note"
      className="relative z-30 w-full bg-[#FFF1C2] text-[#5C4400] border-b border-[#E5D395] font-medium"
    >
      {/* Mobile compact single-line notice (< md) */}
      <div className="md:hidden px-3 py-1 min-h-[34px] flex items-center justify-between gap-2">
        <span className="text-[0.8125rem] leading-tight truncate min-w-0">
          {copy.compactLabel}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="min-h-[32px] px-2 rounded-[8px] text-[0.75rem] font-semibold text-[#5C4400] underline underline-offset-2 hover:bg-[#F3DF9E] transition-colors cursor-pointer"
          >
            {expanded ? 'Hide' : 'Details'}
          </button>
          <button
            type="button"
            aria-label="Dismiss test mode notice"
            onClick={() => setDismissed(true)}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[#5C4400] hover:bg-[#F3DF9E] transition-colors cursor-pointer"
          >
            <span aria-hidden="true" className="text-base leading-none">
              ×
            </span>
          </button>
        </div>
      </div>

      {expanded && (
        <p className="md:hidden px-3 pb-2 pt-0.5 text-[0.8125rem] leading-snug text-[#5C4400] border-t border-[#E5D395]/70 text-pretty">
          {copy.fullMessage}
        </p>
      )}

      {/* Desktop calm single-line full banner (>= md) */}
      <p className="hidden md:block text-[0.875rem] leading-snug py-1.5 px-6 text-center text-pretty">
        {copy.fullMessage}
      </p>
    </div>
  );
}
