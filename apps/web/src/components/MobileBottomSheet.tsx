import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent,
} from 'react';

export interface MobileBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  ariaLabel?: string;
  /** Optional header element rendered beside the close button. */
  headerAction?: ReactNode;
  /** Optional extra class names for the scrollable sheet body. */
  bodyClassName?: string;
  /** Hides the sheet on >= md viewports when true (default true). */
  mobileOnly?: boolean;
  /** Renders as a mobile bottom sheet on < md and a centered archival modal on >= md. */
  responsiveModal?: boolean;
  children: ReactNode;
}

const SHEET_CLOSE_ANIMATION_MS = 220;
export const SHEET_SWIPE_DISMISS_THRESHOLD_PX = 72;
export const SHEET_SWIPE_VELOCITY_THRESHOLD = 0.55;

/**
 * Pure swipe-to-dismiss helper for drag-handle touch interactions.
 * Dismisses on a deliberate downward pull (>= 72px) or quick downward flick (>= 32px & >= 0.55 px/ms).
 */
export function shouldDismissSheetOnSwipe(
  deltaY: number,
  velocityPxPerMs = 0,
): boolean {
  if (deltaY >= SHEET_SWIPE_DISMISS_THRESHOLD_PX) {
    return true;
  }
  return deltaY >= 32 && velocityPxPerMs >= SHEET_SWIPE_VELOCITY_THRESHOLD;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Lightweight, zero-dependency mobile Bottom Sheet with drag-handle swipe-to-dismiss,
 * background scroll lock, Escape/backdrop close, and focus restoration.
 */
export function MobileBottomSheet({
  open,
  onClose,
  title,
  subtitle,
  ariaLabel,
  headerAction,
  bodyClassName = 'px-4 py-4',
  mobileOnly = true,
  responsiveModal = false,
  children,
}: MobileBottomSheetProps) {
  const titleId = useId();
  const [rendered, setRendered] = useState(open);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const closedViaKeyboardRef = useRef(false);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartTimeRef = useRef<number>(0);

  // Manage enter/exit mounting so close animation runs smoothly before unmounting
  useEffect(() => {
    if (open) {
      setRendered(true);
      setDragOffsetY(0);
      setIsDragging(false);
      return;
    }
    if (!rendered) {
      return;
    }
    if (prefersReducedMotion()) {
      setRendered(false);
      setDragOffsetY(0);
      setIsDragging(false);
      return;
    }
    const timer = setTimeout(() => {
      setRendered(false);
      setDragOffsetY(0);
      setIsDragging(false);
    }, SHEET_CLOSE_ANIMATION_MS);
    return () => clearTimeout(timer);
  }, [open, rendered]);

  // Lock background page scroll, handle Escape, and avoid sticky touch focus rings on open/close
  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return;
    }

    closedViaKeyboardRef.current = false;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = setTimeout(() => {
      panelRef.current?.focus({ preventScroll: true });
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closedViaKeyboardRef.current = true;
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      const prev = previousFocusRef.current;
      if (closedViaKeyboardRef.current && prev !== null && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open, onClose]);

  if (!rendered) {
    return null;
  }

  const sheetState: 'open' | 'closing' = open ? 'open' : 'closing';

  const handleHeaderTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (touch === undefined) return;
    touchStartYRef.current = touch.clientY;
    touchStartTimeRef.current = Date.now();
    setIsDragging(true);
  };

  const handleHeaderTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null || event.touches.length !== 1) return;
    const touch = event.touches[0];
    if (touch === undefined) return;
    const deltaY = Math.max(0, touch.clientY - touchStartYRef.current);
    setDragOffsetY(deltaY);
  };

  const handleHeaderTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    const elapsedMs = Math.max(1, Date.now() - touchStartTimeRef.current);
    const velocity = dragOffsetY / elapsedMs;
    const shouldClose = shouldDismissSheetOnSwipe(dragOffsetY, velocity);

    touchStartYRef.current = null;
    setIsDragging(false);

    if (shouldClose) {
      setDragOffsetY(0);
      onClose();
    } else {
      setDragOffsetY(0);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col justify-end ${mobileOnly ? 'md:hidden' : ''} ${
        responsiveModal ? 'md:items-center md:justify-center md:p-6' : ''
      }`}
      data-sheet-state={sheetState}
    >
      {/* Backdrop */}
      <div
        data-state={sheetState}
        onClick={onClose}
        aria-hidden="true"
        className="qm-sheet-backdrop fixed inset-0 bg-[#1C1A17]/32 backdrop-blur-[2px]"
      />

      {/* Sheet panel */}
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-label={ariaLabel}
        data-state={sheetState}
        data-dragging={isDragging ? 'true' : 'false'}
        style={
          dragOffsetY > 0
            ? { transform: `translateY(${Math.round(dragOffsetY)}px)` }
            : undefined
        }
        className={`qm-sheet-panel relative z-10 w-full rounded-t-[18px] bg-[#FBF9F4] border-t border-[#D9D0BE] shadow-[0_-12px_36px_rgba(28,26,23,0.14)] flex flex-col overflow-hidden outline-none focus:outline-none ${
          responsiveModal
            ? 'md:max-w-[460px] md:rounded-[18px] md:border md:border-[#D9D0BE] md:shadow-[0_18px_48px_rgba(28,26,23,0.16)]'
            : ''
        }`}
      >
        {/* Top drag-handle & header area: ONLY this zone handles swipe-to-dismiss */}
        <div
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
          onTouchCancel={handleHeaderTouchEnd}
          className="shrink-0 touch-none select-none bg-[#FBF9F4] border-b border-[#D9D0BE]"
        >
          <div
            className={`pt-2.5 pb-1 flex justify-center ${responsiveModal ? 'md:hidden' : ''}`}
            aria-hidden="true"
          >
            <span className="w-10 h-1 rounded-full bg-[#8C8272]/60" />
          </div>

          <div className="px-4 pb-2.5 pt-0.5 flex items-center justify-between gap-2 min-w-0">
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                className="font-display text-[1.25rem] leading-snug text-[#1C1A17] truncate"
              >
                {title}
              </h2>
              {subtitle !== undefined && subtitle.trim().length > 0 && (
                <p className="font-body text-[0.8125rem] text-[#5A5247] truncate">{subtitle}</p>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {headerAction}
              <button
                type="button"
                aria-label={`Close ${title}`}
                onClick={onClose}
                className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-[10px] flex items-center justify-center text-[#5A5247] hover:text-[#1C1A17] hover:bg-[#EFEAE0] transition-colors cursor-pointer outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D]"
              >
                <span aria-hidden="true" className="text-[1.375rem] leading-none">
                  ×
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Independently scrollable content body (never intercepted by swipe-to-dismiss) */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto overscroll-contain pb-[calc(1.25rem+env(safe-area-inset-bottom))] ${bodyClassName}`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
