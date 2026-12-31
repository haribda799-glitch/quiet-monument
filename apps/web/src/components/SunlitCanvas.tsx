import type { ReactNode } from 'react';

export interface SunlitCanvasProps {
  children: ReactNode;
  /** Enforces strict single-viewport framing (`100dvh` with `100vh` fallback) for MonumentView. */
  lockedViewport?: boolean;
  /** Allows embedding cleanly inside a scrollable modal/bottom sheet without locking to 100dvh. */
  embedded?: boolean;
  className?: string;
}

/**
 * Tactile cotton-paper canvas with golden-afternoon sunlight wash and blurred top-right leaf shadow.
 */
export function SunlitCanvas({
  children,
  lockedViewport = false,
  embedded = false,
  className = '',
}: SunlitCanvasProps) {
  const layoutClass = embedded
    ? 'min-h-full overflow-x-clip'
    : lockedViewport
      ? 'qm-viewport-locked'
      : 'qm-viewport-min overflow-x-clip';

  return (
    <div
      className={`cotton-paper relative w-full flex flex-col justify-between items-center text-light-on-surface ${layoutClass} ${className}`}
    >
      {/* Organic golden-afternoon dappled leaf shadows in upper-right corner */}
      <svg
        className="dappled-leaf-shadow absolute -top-8 -right-8 w-80 h-80 sm:w-96 sm:h-96 pointer-events-none select-none"
        viewBox="0 0 400 400"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path d="M290 -10C250 45 215 95 160 135C185 80 220 25 290 -10Z" fill="#6B655D" />
        <path d="M370 20C315 70 275 130 215 170C245 110 295 55 370 20Z" fill="#6B655D" />
        <path d="M410 95C340 130 285 180 225 215C265 155 330 115 410 95Z" fill="#6B655D" />
        <path d="M340 165C285 190 245 235 195 265C225 215 275 175 340 165Z" fill="#6B655D" />
        <ellipse
          cx="320"
          cy="70"
          rx="52"
          ry="18"
          transform="rotate(-38 320 70)"
          fill="#6B655D"
        />
        <ellipse
          cx="255"
          cy="145"
          rx="44"
          ry="15"
          transform="rotate(-32 255 145)"
          fill="#6B655D"
        />
      </svg>

      {children}
    </div>
  );
}
