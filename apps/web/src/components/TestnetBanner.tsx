import { getActiveNetworkConfig, type ArweaveMode } from '../config/network.js';

export interface TestnetBannerProps {
  isSandbox: boolean;
  arweaveMode?: ArweaveMode;
}

/**
 * Slim high-contrast environment notice strip shown on Keeper Workspace and Sealing Desk.
 * Hidden automatically when running on Base Mainnet with non-sandbox storage.
 */
export function TestnetBanner({ isSandbox, arweaveMode }: TestnetBannerProps) {
  const networkConfig = getActiveNetworkConfig();
  const effectiveArweaveMode = arweaveMode ?? networkConfig.arweaveMode;

  if (!isSandbox && !networkConfig.isTestnet && effectiveArweaveMode !== 'turbo-sandbox') {
    return null;
  }

  let message: string;
  if (effectiveArweaveMode === 'turbo-sandbox') {
    message = `Test mode (${networkConfig.chainName} + ar.io Sandbox) — test uploads expire after ~3 days and are not permanent.`;
  } else if (isSandbox) {
    message = 'Local sandbox mode — entries stay only in this browser.';
  } else {
    message = `Test mode (${networkConfig.chainName}) — records are for testing and not permanent.`;
  }

  return (
    <div
      role="note"
      className="relative z-30 w-full bg-[#FFF1C2] text-[#5C4400] border-b border-[#E5D395] text-[13px] sm:text-sm font-medium leading-snug py-1.5 px-4 sm:px-6 text-center text-pretty"
    >
      {message}
    </div>
  );
}
