import { getActiveNetworkConfig, type ArweaveMode } from '../config/network.js';

export interface TestnetBannerProps {
  isSandbox: boolean;
  arweaveMode?: ArweaveMode;
}

/**
 * Slim high-contrast environment notice strip shown on Keeper Workspace and Sealing Desk.
 */
export function TestnetBanner({ isSandbox, arweaveMode }: TestnetBannerProps) {
  const effectiveArweaveMode = arweaveMode ?? getActiveNetworkConfig().arweaveMode;

  let message: string;
  if (effectiveArweaveMode === 'turbo-sandbox') {
    message =
      'Test mode (Base Sepolia + ar.io Sandbox) — test uploads expire after ~3 days and are not permanent.';
  } else if (isSandbox) {
    message = 'Local sandbox mode — entries stay only in this browser.';
  } else {
    message = 'Test mode (Base Sepolia) — records are for testing and not permanent.';
  }

  return (
    <div
      role="note"
      className="relative z-30 w-full bg-[#FFF1C2] text-[#5C4400] border-b border-[#E5D395] text-sm font-medium py-1.5 px-6 text-center"
    >
      {message}
    </div>
  );
}
