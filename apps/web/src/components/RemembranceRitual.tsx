import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  clearWarmthState,
  readWarmthState,
  recordWarmthLit,
} from '../services/remembranceStorage.js';

export const RITUAL_HOLD_DURATION_MS = 2100;

export function isReducedMotionPreferred(
  win: Pick<Window, 'matchMedia'> | null = typeof window !== 'undefined' ? window : null,
): boolean {
  try {
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function preventRitualContextMenu(event: { preventDefault: () => void }): void {
  event.preventDefault();
}

export function triggerRitualHaptic(
  pattern: number | number[],
  nav: { vibrate?: (p: number | number[]) => boolean } | null =
    typeof navigator !== 'undefined' ? navigator : null,
): void {
  try {
    nav?.vibrate?.(pattern);
  } catch {
    // Silently ignore unsupported devices / iOS Safari.
  }
}

export function resolveRitualInteractionOnTrigger(params: {
  lit: boolean;
  reducedMotion: boolean;
}): 'noop' | 'complete-immediately' | 'start-hold' {
  if (params.lit) {
    return 'noop';
  }
  if (params.reducedMotion) {
    return 'complete-immediately';
  }
  return 'start-hold';
}

export interface BotanicalBloomState {
  /** Normalized progress clamped to [0, 1]. */
  progress: number;
  /** Back/outer petal opening angle in degrees (0 -> 24, applied ± around base 32,50). */
  outerAngleDeg: number;
  /** Subtle outer petal scale ease (0.96 -> 1.0). */
  outerScale: number;
  /** 3D perspective foreshortening as outer petals turn outward (1.0 -> 0.92). */
  outerScaleX: number;
  /** Mid petal parting angle in degrees (0 -> 12, applied ± around base 32,50). */
  midAngleDeg: number;
  /** 3D perspective widening as mid petals open into 3/4 view (0.88 -> 1.0). */
  midScaleX: number;
  /** Center petal gentle upward lift in SVG units (0 -> -1.5). */
  centerLiftY: number;
  /** Sunlit watercolor fill rise from bottom calyx upward (0 -> 1). */
  sunlitFill: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeInOutSine(t: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

/**
 * Maps hold progress (`0 -> 1`) to 3D side-profile bud unfurling from basal cup `(32, 50)`
 * and sunlit watercolor illumination rising from the calyx upward.
 */
export function computeBotanicalBloomState(rawProgress: number): BotanicalBloomState {
  const progress = clamp01(rawProgress);
  const unfurl = easeInOutSine(progress);
  const fill = easeOutCubic(progress);

  return {
    progress,
    outerAngleDeg: 24 * unfurl,
    outerScale: 0.96 + 0.04 * unfurl,
    outerScaleX: 1 - 0.08 * unfurl,
    midAngleDeg: 12 * unfurl,
    midScaleX: 0.88 + 0.12 * unfurl,
    centerLiftY: -1.5 * unfurl || 0,
    sunlitFill: fill,
  };
}

export interface RemembranceRitualProps {
  /** Isolated identifier for 24-hour local remembrance persistence. */
  relicKey: string;
  /** Optional override for reduced-motion behavior (used by tests). */
  reducedMotionOverride?: boolean;
}

const OUTER_LEFT_PATH =
  'M 32 50 C 21.8 45.8, 17.8 33.4, 22.8 19.6 C 27.6 26.8, 30.8 39.0, 32 50 Z';
const OUTER_RIGHT_PATH =
  'M 32 50 C 42.2 45.8, 46.2 33.4, 41.2 19.6 C 36.4 26.8, 33.2 39.0, 32 50 Z';

const MID_LEFT_PATH =
  'M 32 50 C 23.8 45.2, 20.8 30.0, 26.2 14.8 C 29.8 22.8, 31.6 37.5, 32 50 Z';
const MID_RIGHT_PATH =
  'M 32 50 C 40.2 45.2, 43.2 30.0, 37.8 14.8 C 34.2 22.8, 32.4 37.5, 32 50 Z';

const CENTER_PETAL_PATH =
  'M 32 50 C 24.5 40.5, 24.2 24.5, 32 11.5 C 39.8 24.5, 39.5 40.5, 32 50 Z';

/**
 * Isolated `Hold to Remember` signature ritual (`2100ms`).
 * Sculptural 3D side-profile blooming lotus/magnolia bud centered above the hold pill
 * so a thumb resting on the button below never obscures the blooming petals.
 */
export function RemembranceRitual({
  relicKey,
  reducedMotionOverride,
}: RemembranceRitualProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const groundShadowGradId = `bud-ground-shadow-${uid}`;
  const groundBlurId = `bud-ground-blur-${uid}`;
  const backRestGradId = `bud-back-rest-${uid}`;
  const midRestGradId = `bud-mid-rest-${uid}`;
  const frontRestGradId = `bud-front-rest-${uid}`;
  const outerGradId = `bud-outer-sunlit-${uid}`;
  const outerShadeLeftId = `bud-outer-shade-l-${uid}`;
  const outerShadeRightId = `bud-outer-shade-r-${uid}`;
  const cupOrbGradId = `bud-cup-orb-${uid}`;
  const cupOrbBlurId = `bud-cup-orb-blur-${uid}`;
  const midGradId = `bud-mid-sunlit-${uid}`;
  const midDepthFilterId = `bud-mid-depth-${uid}`;
  const centerVerticalGradId = `bud-center-vert-${uid}`;
  const centerRidgeGradId = `bud-center-ridge-${uid}`;
  const frontDepthFilterId = `bud-front-depth-${uid}`;
  const moteBlurId = `bud-mote-blur-${uid}`;
  const riseMaskGradId = `bud-rise-grad-${uid}`;
  const riseMaskId = `bud-rise-mask-${uid}`;

  const [lit, setLit] = useState<boolean>(() => readWarmthState(relicKey));
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState<number>(() => (readWarmthState(relicKey) ? 1 : 0));
  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(() =>
    isReducedMotionPreferred(),
  );

  const reducedMotion = reducedMotionOverride ?? systemReducedMotion;

  const rafRef = useRef<number | null>(null);
  const holdingRef = useRef(false);
  const litRef = useRef(lit);
  const progressRef = useRef(progress);
  const holdStartRef = useRef<number | null>(null);
  const releaseStartRef = useRef<number | null>(null);
  const releaseFromRef = useRef(0);

  useEffect(() => {
    if (
      reducedMotionOverride !== undefined ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = () => {
      setSystemReducedMotion(mediaQuery.matches);
    };
    setSystemReducedMotion(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
    return undefined;
  }, [reducedMotionOverride]);

  useEffect(() => {
    const restored = readWarmthState(relicKey);
    litRef.current = restored;
    holdingRef.current = false;
    setLit(restored);
    const nextProgress = restored ? 1 : 0;
    progressRef.current = nextProgress;
    setProgress(nextProgress);
  }, [relicKey]);

  const cancelAnimation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => () => cancelAnimation(), [cancelAnimation]);

  const completeRitual = useCallback(() => {
    cancelAnimation();
    holdingRef.current = false;
    litRef.current = true;
    progressRef.current = 1;
    setHolding(false);
    setLit(true);
    setProgress(1);
    recordWarmthLit(relicKey);
    triggerRitualHaptic([12, 40, 18]);
  }, [cancelAnimation, relicKey]);

  const handleRepeat = useCallback(() => {
    cancelAnimation();
    clearWarmthState(relicKey);
    holdingRef.current = false;
    litRef.current = false;
    progressRef.current = 0;
    holdStartRef.current = null;
    releaseStartRef.current = null;
    releaseFromRef.current = 0;
    setHolding(false);
    setLit(false);
    setProgress(0);
  }, [cancelAnimation, relicKey]);

  const stepHold = useCallback(
    (timestamp: number) => {
      if (!holdingRef.current || litRef.current) {
        return;
      }
      if (holdStartRef.current === null) {
        holdStartRef.current = timestamp - progressRef.current * RITUAL_HOLD_DURATION_MS;
      }
      const elapsed = timestamp - holdStartRef.current;
      const next = clamp01(elapsed / RITUAL_HOLD_DURATION_MS);
      progressRef.current = next;
      setProgress(next);

      if (next >= 1) {
        completeRitual();
        return;
      }
      rafRef.current = requestAnimationFrame(stepHold);
    },
    [completeRitual],
  );

  const stepRelease = useCallback(
    (timestamp: number) => {
      if (holdingRef.current || litRef.current) {
        return;
      }
      if (releaseStartRef.current === null) {
        releaseStartRef.current = timestamp;
      }
      const elapsed = timestamp - releaseStartRef.current;
      const fadeDuration = 380;
      const ratio = clamp01(elapsed / fadeDuration);
      const next = releaseFromRef.current * (1 - ratio);
      progressRef.current = next;
      setProgress(next);

      if (ratio >= 1 || next <= 0.002) {
        progressRef.current = 0;
        setProgress(0);
        cancelAnimation();
        return;
      }
      rafRef.current = requestAnimationFrame(stepRelease);
    },
    [cancelAnimation],
  );

  const startHold = useCallback(() => {
    if (litRef.current || holdingRef.current) {
      return;
    }
    cancelAnimation();
    holdingRef.current = true;
    setHolding(true);
    holdStartRef.current = null;
    triggerRitualHaptic(10);
    rafRef.current = requestAnimationFrame(stepHold);
  }, [cancelAnimation, stepHold]);

  const endHold = useCallback(() => {
    if (!holdingRef.current) {
      return;
    }
    holdingRef.current = false;
    setHolding(false);
    cancelAnimation();
    if (!litRef.current && progressRef.current > 0) {
      releaseFromRef.current = progressRef.current;
      releaseStartRef.current = null;
      rafRef.current = requestAnimationFrame(stepRelease);
    }
  }, [cancelAnimation, stepRelease]);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events in tests may not have an active pointerId.
    }
    const action = resolveRitualInteractionOnTrigger({
      lit: litRef.current,
      reducedMotion,
    });
    if (action === 'complete-immediately') {
      completeRitual();
      return;
    }
    if (action === 'start-hold') {
      startHold();
    }
  };

  const handlePointerUpOrCancel = (event: PointerEvent<HTMLButtonElement>) => {
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic events without pointer capture.
    }
    endHold();
  };

  const handlePointerLeave = (event: PointerEvent<HTMLButtonElement>) => {
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        return;
      }
    } catch {
      // Proceed to endHold when capture state cannot be inspected.
    }
    endHold();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) {
        const action = resolveRitualInteractionOnTrigger({
          lit: litRef.current,
          reducedMotion,
        });
        if (action === 'complete-immediately') {
          completeRitual();
        } else if (action === 'start-hold') {
          startHold();
        }
      }
    }
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      endHold();
    }
  };

  const handleReducedMotionClick = () => {
    if (reducedMotion && !litRef.current) {
      completeRitual();
    }
  };

  // Continuous, zero-pop glow level (0 -> 1) shared across aura layers, internal cup orb, and contours.
  const glowLevel = lit ? 1 : progress;
  const glowCurve = Math.pow(glowLevel, 1.35);
  const bloom = computeBotanicalBloomState(glowLevel);

  // At glowLevel === 0: opacity 0, scale 0.72. At glowLevel === 1: opacity 0.88 / 0.86, scale 1.00 (matches keyframe 0%).
  const outerWashOpacity = 0.88 * glowCurve;
  const innerRadianceOpacity = 0.86 * glowCurve;
  const continuousHaloScale = 0.72 + 0.28 * glowCurve;

  // Mask rises from bottom calyx (y=53) up above petal tips (y=4) as sunlitFill increases.
  const riseStopPercent = Math.round(bloom.sunlitFill * 100);
  const featherEndPercent = Math.min(100, riseStopPercent + 20);

  // 3D perspective transforms anchored strictly at basal cup (32, 50)
  const outerEffScaleX = bloom.outerScale * bloom.outerScaleX;
  const outerEffScaleY = bloom.outerScale;
  const outerLeftTransform = `translate(32 50) rotate(${(-bloom.outerAngleDeg).toFixed(2)}) scale(${outerEffScaleX.toFixed(4)} ${outerEffScaleY.toFixed(4)}) translate(-32 -50)`;
  const outerRightTransform = `translate(32 50) rotate(${bloom.outerAngleDeg.toFixed(2)}) scale(${outerEffScaleX.toFixed(4)} ${outerEffScaleY.toFixed(4)}) translate(-32 -50)`;
  const midLeftTransform = `translate(32 50) rotate(${(-bloom.midAngleDeg).toFixed(2)}) scale(${bloom.midScaleX.toFixed(4)} 1) translate(-32 -50)`;
  const midRightTransform = `translate(32 50) rotate(${bloom.midAngleDeg.toFixed(2)}) scale(${bloom.midScaleX.toFixed(4)} 1) translate(-32 -50)`;
  const centerTransform = `translate(0 ${bloom.centerLiftY.toFixed(2)})`;

  // Soften warm umber contour opacity (0.65 -> 0.45) as sculptural lighting takes over
  const contourColor = '#7A634C';
  const backContourOpacity = 0.62 - 0.17 * glowCurve;
  const midContourOpacity = 0.65 - 0.18 * glowCurve;
  const frontContourOpacity = 0.65 - 0.2 * glowCurve;

  const moteGroupOpacity = clamp01((glowLevel - 0.58) / 0.42);
  const continuousBlossomShadow =
    !lit && glowCurve > 0.005
      ? { filter: `drop-shadow(0 1px 6px rgba(214, 150, 80, ${(0.28 * glowCurve).toFixed(3)}))` }
      : undefined;

  return (
    <div
      data-ritual-root="true"
      className="w-full max-w-[260px] mx-auto md:mx-0 flex flex-col items-center text-center gap-3.5 select-none"
    >
      {/* Upper Zone: Unobstructed Lotus Artwork Stage (separate from press target below) */}
      <div
        data-ritual-zone="lotus-stage"
        className="relative w-[68px] h-[68px] flex items-center justify-center shrink-0 pointer-events-none"
      >
        {/* Permanently mounted Layer 1: Wide blurred sunlit wash (dissolves smoothly into cotton paper) */}
        <div
          className={`herbarium-sunlit-wash absolute -inset-10 rounded-full pointer-events-none ${
            lit ? 'ritual-wash-lit' : ''
          }`}
          style={
            lit
              ? undefined
              : {
                  opacity: outerWashOpacity,
                  transform: `scale(${continuousHaloScale.toFixed(4)})`,
                }
          }
          aria-hidden="true"
        />

        {/* Permanently mounted Layer 2: Warm golden-ivory inner radiance behind open blossom core */}
        <div
          className={`herbarium-inner-radiance absolute -inset-7 rounded-full pointer-events-none ${
            lit ? 'ritual-radiance-lit' : ''
          }`}
          style={
            lit
              ? undefined
              : {
                  opacity: innerRadianceOpacity,
                  transform: `scale(${continuousHaloScale.toFixed(4)})`,
                }
          }
          aria-hidden="true"
        />

        {/* Sculptural 3D side-profile blooming lotus/magnolia bud (68x68px, zero finger occlusion) */}
        <svg
          width="68"
          height="68"
          viewBox="0 0 64 64"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={`relative z-10 ${lit ? 'ritual-blossom-lit' : ''}`}
          style={continuousBlossomShadow}
          aria-hidden="true"
        >
            <defs>
              {/* Soft elliptical paper ground shadow beneath calyx */}
              <radialGradient id={groundShadowGradId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#5C4D3C" stopOpacity="0.24" />
                <stop offset="62%" stopColor="#6B655D" stopOpacity="0.1" />
                <stop offset="100%" stopColor="#6B655D" stopOpacity="0" />
              </radialGradient>
              <filter id={groundBlurId} x="-40%" y="-80%" width="180%" height="260%">
                <feGaussianBlur stdDeviation="1.2" />
              </filter>

              {/* Resting 3-plane sculptural paper relief gradients */}
              <linearGradient id={backRestGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#DFD5C3" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#F3EDE1" stopOpacity="0.62" />
              </linearGradient>
              <linearGradient id={midRestGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#EAE1D0" stopOpacity="0.82" />
                <stop offset="100%" stopColor="#FAF7F0" stopOpacity="0.76" />
              </linearGradient>
              <linearGradient id={frontRestGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#EFE8DA" stopOpacity="0.9" />
                <stop offset="55%" stopColor="#FAF8F3" stopOpacity="0.92" />
                <stop offset="100%" stopColor="#FFFDF9" stopOpacity="0.95" />
              </linearGradient>

              {/* Plane 1 (Back/outer petals): deeper recessed warm amber-ochre gradient */}
              <linearGradient id={outerGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#A8622B" stopOpacity="0.86" />
                <stop offset="52%" stopColor="#C47E3D" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#D99B52" stopOpacity="0.76" />
              </linearGradient>
              <linearGradient id={outerShadeLeftId} x1="0" y1="0.5" x2="1" y2="0.5">
                <stop offset="0%" stopColor="#F3C77E" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#7C4419" stopOpacity="0.28" />
              </linearGradient>
              <linearGradient id={outerShadeRightId} x1="1" y1="0.5" x2="0" y2="0.5">
                <stop offset="0%" stopColor="#F3C77E" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#7C4419" stopOpacity="0.28" />
              </linearGradient>

              {/* Internal 3D Cup Light Orb (sandwiched between back petals and mid/front petals) */}
              <radialGradient id={cupOrbGradId} cx="50%" cy="55%" r="50%">
                <stop offset="0%" stopColor="#FFF7E2" stopOpacity="0.95" />
                <stop offset="46%" stopColor="#F0BA66" stopOpacity="0.58" />
                <stop offset="100%" stopColor="#D69650" stopOpacity="0" />
              </radialGradient>
              <filter id={cupOrbBlurId} x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="2.1" />
              </filter>

              {/* Plane 2 (Mid petals): lighter translucent warm peach-gold + plane occlusion shadow */}
              <linearGradient id={midGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#C67F3B" stopOpacity="0.84" />
                <stop offset="48%" stopColor="#E6AC60" stopOpacity="0.84" />
                <stop offset="100%" stopColor="#FCE4B0" stopOpacity="0.88" />
              </linearGradient>
              <filter id={midDepthFilterId} x="-25%" y="-20%" width="150%" height="145%">
                <feDropShadow
                  dx="0"
                  dy="0.65"
                  stdDeviation="0.8"
                  floodColor="#5E3C1E"
                  floodOpacity={0.1 + 0.14 * glowCurve}
                />
              </filter>

              {/* Plane 3 (Front center petal): brightest forward-curving cupped dome highlight */}
              <linearGradient id={centerVerticalGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="#D68E43" stopOpacity="0.88" />
                <stop offset="44%" stopColor="#EFBA6E" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#FFF8E8" stopOpacity="0.95" />
              </linearGradient>
              <linearGradient id={centerRidgeGradId} x1="0" y1="0.5" x2="1" y2="0.5">
                <stop offset="0%" stopColor="#E5A657" stopOpacity="0.62" />
                <stop offset="50%" stopColor="#FFF8E8" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#E5A657" stopOpacity="0.62" />
              </linearGradient>
              <filter id={frontDepthFilterId} x="-30%" y="-20%" width="160%" height="145%">
                <feDropShadow
                  dx="0"
                  dy="0.85"
                  stdDeviation="0.95"
                  floodColor="#5A391B"
                  floodOpacity={0.12 + 0.16 * glowCurve}
                />
              </filter>

              <filter id={moteBlurId} x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="0.38" />
              </filter>

              <linearGradient id={riseMaskGradId} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0%" stopColor="white" stopOpacity="1" />
                <stop offset={`${riseStopPercent}%`} stopColor="white" stopOpacity="1" />
                <stop offset={`${featherEndPercent}%`} stopColor="white" stopOpacity="0" />
                <stop offset="100%" stopColor="white" stopOpacity="0" />
              </linearGradient>

              <mask id={riseMaskId}>
                <rect x="0" y="6" width="64" height="48" fill={`url(#${riseMaskGradId})`} />
              </mask>
            </defs>

            {/* 0. SOFT PAPER GROUND CONTACT SHADOW beneath calyx/stem */}
            <ellipse
              cx="32"
              cy="54.4"
              rx={7.4 + bloom.progress * 2.4}
              ry="2.2"
              fill={`url(#${groundShadowGradId})`}
              filter={`url(#${groundBlurId})`}
            />

            {/* 1. PLANE 1 — BACK / OUTER PETALS (recessed warm amber-ochre, foreshortened scaleX) */}
            <g transform={outerLeftTransform}>
              <g className={lit ? 'ritual-petal-sway-outer-left' : undefined}>
                <path
                  d={OUTER_LEFT_PATH}
                  fill={`url(#${backRestGradId})`}
                  stroke={contourColor}
                  strokeOpacity={backContourOpacity}
                  strokeWidth="0.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <g mask={`url(#${riseMaskId})`} opacity={bloom.sunlitFill}>
                  <path d={OUTER_LEFT_PATH} fill={`url(#${outerGradId})`} />
                  <path d={OUTER_LEFT_PATH} fill={`url(#${outerShadeLeftId})`} />
                </g>
                <path
                  d="M 31.4 48.2 Q 25.8 36.4 23.6 23.4"
                  stroke={contourColor}
                  strokeOpacity={0.28 - 0.08 * glowCurve}
                  strokeWidth="0.6"
                  strokeLinecap="round"
                />
              </g>
            </g>

            <g transform={outerRightTransform}>
              <g className={lit ? 'ritual-petal-sway-outer-right' : undefined}>
                <path
                  d={OUTER_RIGHT_PATH}
                  fill={`url(#${backRestGradId})`}
                  stroke={contourColor}
                  strokeOpacity={backContourOpacity}
                  strokeWidth="0.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <g mask={`url(#${riseMaskId})`} opacity={bloom.sunlitFill}>
                  <path d={OUTER_RIGHT_PATH} fill={`url(#${outerGradId})`} />
                  <path d={OUTER_RIGHT_PATH} fill={`url(#${outerShadeRightId})`} />
                </g>
                <path
                  d="M 32.6 48.2 Q 38.2 36.4 40.4 23.4"
                  stroke={contourColor}
                  strokeOpacity={0.28 - 0.08 * glowCurve}
                  strokeWidth="0.6"
                  strokeLinecap="round"
                />
              </g>
            </g>

            {/* 1.5. INTERNAL CUP LIGHT ORB (strictly in front of back petals and behind mid/front petals) */}
            <ellipse
              cx="32"
              cy="34.5"
              rx={7.5 + 8 * glowCurve}
              ry={9.5 + 7.5 * glowCurve}
              fill={`url(#${cupOrbGradId})`}
              filter={`url(#${cupOrbBlurId})`}
              opacity={0.94 * glowCurve}
            />

            {/* 2. PLANE 2 — MID PETALS (translucent peach-gold + depth shadow over back petals) */}
            <g transform={midLeftTransform} filter={`url(#${midDepthFilterId})`}>
              <g className={lit ? 'ritual-petal-sway-mid-left' : undefined}>
                <path
                  d={MID_LEFT_PATH}
                  fill={`url(#${midRestGradId})`}
                  stroke={contourColor}
                  strokeOpacity={midContourOpacity}
                  strokeWidth="0.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={MID_LEFT_PATH}
                  mask={`url(#${riseMaskId})`}
                  fill={`url(#${midGradId})`}
                  opacity={bloom.sunlitFill}
                />
                <path
                  d={MID_LEFT_PATH}
                  fill="none"
                  stroke="#FFF3D1"
                  strokeOpacity={0.48 * glowCurve}
                  strokeWidth="0.55"
                />
                <path
                  d="M 31.6 48.4 Q 27.6 34.2 26.8 19.2"
                  stroke={glowCurve > 0.4 ? '#FFF5DC' : contourColor}
                  strokeOpacity={0.26 + 0.22 * glowCurve}
                  strokeWidth="0.6"
                  strokeLinecap="round"
                />
              </g>
            </g>

            <g transform={midRightTransform} filter={`url(#${midDepthFilterId})`}>
              <g className={lit ? 'ritual-petal-sway-mid-right' : undefined}>
                <path
                  d={MID_RIGHT_PATH}
                  fill={`url(#${midRestGradId})`}
                  stroke={contourColor}
                  strokeOpacity={midContourOpacity}
                  strokeWidth="0.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={MID_RIGHT_PATH}
                  mask={`url(#${riseMaskId})`}
                  fill={`url(#${midGradId})`}
                  opacity={bloom.sunlitFill}
                />
                <path
                  d={MID_RIGHT_PATH}
                  fill="none"
                  stroke="#FFF3D1"
                  strokeOpacity={0.48 * glowCurve}
                  strokeWidth="0.55"
                />
                <path
                  d="M 32.4 48.4 Q 36.4 34.2 37.2 19.2"
                  stroke={glowCurve > 0.4 ? '#FFF5DC' : contourColor}
                  strokeOpacity={0.26 + 0.22 * glowCurve}
                  strokeWidth="0.6"
                  strokeLinecap="round"
                />
              </g>
            </g>

            {/* 3. PLANE 3 — FRONT CENTER PETAL (brightest cupped dome curving toward viewer) */}
            <g transform={centerTransform} filter={`url(#${frontDepthFilterId})`}>
              <path
                d={CENTER_PETAL_PATH}
                fill={`url(#${frontRestGradId})`}
                stroke={contourColor}
                strokeOpacity={frontContourOpacity}
                strokeWidth="0.95"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <g mask={`url(#${riseMaskId})`} opacity={bloom.sunlitFill}>
                <path d={CENTER_PETAL_PATH} fill={`url(#${centerVerticalGradId})`} />
                <path d={CENTER_PETAL_PATH} fill={`url(#${centerRidgeGradId})`} opacity="0.72" />
              </g>
              <path
                d={CENTER_PETAL_PATH}
                fill="none"
                stroke="#FFF8E8"
                strokeOpacity={0.58 * glowCurve}
                strokeWidth="0.55"
              />
              {/* Soft specular central ridge highlight curving forward */}
              <path
                d="M 32 47.4 Q 32 30.2 32 14.2"
                stroke="#FFFDF7"
                strokeOpacity={0.62 * glowCurve}
                strokeWidth="0.85"
                strokeLinecap="round"
              />
              <path
                d="M 32 48.0 Q 32 31.0 32 15.6"
                stroke={contourColor}
                strokeOpacity={0.3 - 0.14 * glowCurve}
                strokeWidth="0.55"
                strokeLinecap="round"
              />
            </g>

            {/* DRIFTING SUNLIT POLLEN / LIGHT MOTES (permanently mounted, continuous opacity ramp) */}
            <g opacity={moteGroupOpacity} filter={`url(#${moteBlurId})`}>
              <circle
                cx="29.4"
                cy="31.5"
                r="1.45"
                fill="#E9B467"
                className={lit ? 'ritual-mote ritual-mote--1' : 'ritual-mote'}
              />
              <circle
                cx="35.2"
                cy="33.2"
                r="1.15"
                fill="#D69650"
                className={lit ? 'ritual-mote ritual-mote--2' : 'ritual-mote'}
              />
              <circle
                cx="26.6"
                cy="34.8"
                r="1.75"
                fill="#E9B467"
                className={lit ? 'ritual-mote ritual-mote--3' : 'ritual-mote'}
              />
              <circle
                cx="37.6"
                cy="30.8"
                r="1.05"
                fill="#D69650"
                className={lit ? 'ritual-mote ritual-mote--4' : 'ritual-mote'}
              />
            </g>

            {/* 4. DELICATE BASAL CUP & CALYX SEPALS (sage-stone #6E7462 whisper stroke) */}
            <g
              stroke="#6E7462"
              strokeOpacity={0.85 - 0.12 * glowCurve}
              strokeWidth="1.0"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M 32 50.5 C 27.2 50.2, 23.0 47.4, 20.6 43.8" />
              <path d="M 32 50.5 C 36.8 50.2, 41.0 47.4, 43.4 43.8" />
              <path d="M 32 50.5 Q 32 53.6 32 56.0" strokeOpacity="0.78" />
            </g>
          </svg>
      </div>

      {/* Lower Zone: Fixed-height Tactile Hold Control / Completed Confirmation (zero vertical shift) */}
      <div
        data-ritual-zone="hold-control"
        className="w-full h-[76px] min-h-[76px] shrink-0 flex flex-col items-center justify-center"
      >
        {!lit ? (
          <div
            key="idle"
            className="qm-ritual-slot-fade w-full flex flex-col items-center justify-center gap-1.5"
          >
            <button
              type="button"
              aria-label={
                reducedMotion ? 'Tap to Remember' : 'Hold to Remember for 2 seconds'
              }
              aria-pressed={false}
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUpOrCancel}
              onPointerCancel={handlePointerUpOrCancel}
              onPointerLeave={handlePointerLeave}
              onContextMenu={preventRitualContextMenu}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              onClick={handleReducedMotionClick}
              style={{
                touchAction: 'none',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                WebkitTouchCallout: 'none',
              }}
              className={`qm-ritual-trigger relative overflow-hidden min-h-[44px] min-w-[208px] px-6 py-2.5 rounded-full border bg-[#FAF8F3]/95 text-[#1E1D1B] shadow-[0_2px_10px_rgba(30,29,27,0.05)] outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F4F1E8] transition-colors cursor-pointer flex items-center justify-center ${
                holding ? 'border-[#7A4E2D]' : 'border-[#8C8272] hover:border-[#6B655D]'
              }`}
            >
              {/* Translucent warm sunlit fill */}
              <span
                aria-hidden="true"
                className="absolute inset-0 bg-[#E6A95C]/24 origin-left pointer-events-none"
                style={{ transform: `scaleX(${progress.toFixed(4)})` }}
              />
              {/* Subtle 2px bottom progress bar */}
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[2px] bg-[#C47A3B]/85 origin-left pointer-events-none"
                style={{ transform: `scaleX(${progress.toFixed(4)})` }}
              />
              <span className="relative z-10 font-body text-[0.9375rem] font-medium text-[#1E1D1B]">
                Hold to Remember
              </span>
            </button>
            <span className="font-label text-[0.75rem] leading-[1.125rem] text-light-on-surface-variant">
              {reducedMotion ? 'Tap gently to remember' : 'Hold gently · 2 sec'}
            </span>
          </div>
        ) : (
          <div
            key="lit"
            className="qm-ritual-slot-fade w-full flex flex-col items-center justify-center gap-1"
          >
            <span className="font-body text-[0.9375rem] leading-[1.375rem] font-medium text-light-on-surface">
              Moment remembered
            </span>
            <div className="flex items-center justify-center gap-2 whitespace-nowrap font-label text-[0.75rem] text-light-on-surface-variant">
              <span>A quiet moment held</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={handleRepeat}
                className="min-h-[32px] px-1.5 rounded-[8px] font-body text-[0.75rem] font-medium text-[#7A4E2D] hover:underline underline-offset-4 outline-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7A4E2D] cursor-pointer"
              >
                Hold again
              </button>
            </div>
          </div>
        )}
      </div>

      <span role="status" aria-live="polite" className="sr-only">
        {lit ? 'Moment remembered. A quiet moment held.' : ''}
      </span>
    </div>
  );
}
