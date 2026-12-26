export interface TestnetBannerProps {
  isSandbox: boolean;
}

/**
 * Slim high-contrast environment notice strip shown on Keeper Workspace and Sealing Desk.
 */
export function TestnetBanner({ isSandbox }: TestnetBannerProps) {
  return (
    <div
      role="note"
      className="relative z-30 w-full bg-[#FFF1C2] text-[#5C4400] border-b border-[#E5D395] text-sm font-medium py-1.5 px-6 text-center"
    >
      {isSandbox
        ? 'Local sandbox mode — entries stay only in this browser.'
        : 'Test mode (Base Sepolia) — records are for testing and not permanent.'}
    </div>
  );
}
