import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  extractRecoveryKeyInput,
  type ExtractedRecoveryKeyResult,
} from '../services/fragmentKey.js';
import { MobileBottomSheet } from './MobileBottomSheet.js';

export interface StoppableMediaStream {
  getTracks: () => Array<{ stop: () => void }>;
}

/**
 * Stops all media tracks on a camera stream deterministically.
 * Safe to invoke multiple times on close, match, or unmount.
 */
export function stopMediaStreamTracks(stream: StoppableMediaStream | null | undefined): void {
  if (stream === null || stream === undefined) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

export function describeCameraError(err: unknown): string {
  const name =
    typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
      ? err.name
      : '';
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err ?? '').toLowerCase();

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    message.includes('permission') ||
    message.includes('denied')
  ) {
    return 'Camera permission was declined. Choose a QR photo or screenshot below, or paste your Family Pass link.';
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'No camera was detected on this device. Choose a QR photo or screenshot below, or paste your Family Pass link.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is currently in use by another app. You can still choose a QR photo or screenshot below.';
  }
  return 'Live camera access is unavailable right now. Choose a QR photo or screenshot below, or paste your Family Pass link.';
}

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    inversionAttempts?: 'dontInvert' | 'onlyInvert' | 'attemptBoth' | 'invertFirst';
  },
) => { data: string } | null;

let lazyJsQrPromise: Promise<JsQrFn> | null = null;

/**
 * Dynamically loads `jsqr` ONLY when QR scanning or QR photo decoding is invoked,
 * preserving strict Guest Bundle Isolation on the static entry chunk (`index-*.js`).
 */
export async function loadLazyJsQr(): Promise<JsQrFn> {
  if (lazyJsQrPromise === null) {
    lazyJsQrPromise = import('jsqr').then((mod) => {
      const candidate =
        typeof mod === 'function'
          ? (mod as unknown as JsQrFn)
          : (mod.default as unknown as JsQrFn);
      return candidate;
    });
  }
  return lazyJsQrPromise;
}

/**
 * Decodes a QR code from raw RGBA pixel data in memory using lazily loaded `jsqr`.
 */
export async function decodeQrFromImageData(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<string | null> {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return null;
  }
  const jsQR = await loadLazyJsQr();
  const result = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
  return result !== null && typeof result.data === 'string' && result.data.trim().length > 0
    ? result.data
    : null;
}

interface NativeBarcodeResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<NativeBarcodeResult[]>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

async function tryCreateNativeQrDetector(): Promise<NativeBarcodeDetector | null> {
  const Ctor = (globalThis as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
  if (typeof Ctor !== 'function') {
    return null;
  }
  try {
    if (typeof Ctor.getSupportedFormats === 'function') {
      const supported = await Ctor.getSupportedFormats();
      if (!Array.isArray(supported) || !supported.includes('qr_code')) {
        return null;
      }
    }
    return new Ctor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

async function decodeSourceOnCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  canvas: HTMLCanvasElement,
  maxDimension: number,
): Promise<string | null> {
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    return null;
  }
  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) {
    return null;
  }
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  return decodeQrFromImageData(imageData.data, width, height);
}

async function loadUploadedImageSource(
  file: File,
): Promise<{ source: CanvasImageSource & ImageBitmapSource; width: number; height: number; dispose: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => {
          try {
            bitmap.close();
          } catch {
            // Ignore close errors
          }
        },
      };
    } catch {
      // Fall back to HTMLImageElement below
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image file.'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      dispose: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export interface ScanQrButtonProps {
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export function ScanQrButton({
  onClick,
  disabled = false,
  ariaLabel = 'Scan Recovery Key QR code',
}: ScanQrButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className="qm-btn-secondary shrink-0 min-h-[44px] rounded-[10px] px-3.5 inline-flex items-center justify-center gap-2 font-body text-[0.875rem] font-medium text-[#1C1A17] disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="2" width="4.5" height="4.5" rx="0.8" />
        <rect x="9.5" y="2" width="4.5" height="4.5" rx="0.8" />
        <rect x="2" y="9.5" width="4.5" height="4.5" rx="0.8" />
        <path d="M9.5 9.5h2v2h-2zM13.5 9.5v2M9.5 13.5h4" />
      </svg>
      <span>Scan QR</span>
    </button>
  );
}

export interface RecoveryKeyQrScannerProps {
  open: boolean;
  onClose: () => void;
  onDetected: (result: ExtractedRecoveryKeyResult) => void;
}

type CameraStatus = 'idle' | 'starting' | 'active' | 'unavailable';

/**
 * Local-only Recovery Key QR Scanner (mobile bottom sheet on `< md`, centered modal on `>= md`).
 * Uses native `BarcodeDetector` when supported and lazily loads `jsqr` otherwise.
 * Zero camera frames or keys ever leave the browser.
 */
export function RecoveryKeyQrScanner({
  open,
  onClose,
  onDetected,
}: RecoveryKeyQrScannerProps) {
  const fileInputId = useId();
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('idle');
  const [cameraNotice, setCameraNotice] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [isDecodingPhoto, setIsDecodingPhoto] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resolvedRef = useRef(false);

  const getOffscreenCanvas = useCallback((): HTMLCanvasElement | null => {
    if (typeof document === 'undefined') {
      return null;
    }
    if (canvasRef.current === null) {
      canvasRef.current = document.createElement('canvas');
    }
    return canvasRef.current;
  }, []);

  const cleanupCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    stopMediaStreamTracks(streamRef.current);
    streamRef.current = null;
    if (videoRef.current !== null) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // Ignore DOM video teardown errors in non-browser test environments
      }
    }
  }, []);

  const handleClose = useCallback(() => {
    cleanupCamera();
    onClose();
  }, [cleanupCamera, onClose]);

  const handleDecodedValue = useCallback(
    (rawText: string): boolean => {
      if (resolvedRef.current) {
        return true;
      }
      const parsed = extractRecoveryKeyInput(rawText);
      if (parsed.key.trim().length === 0) {
        return false;
      }
      resolvedRef.current = true;
      cleanupCamera();
      onDetected(parsed);
      onClose();
      return true;
    },
    [cleanupCamera, onClose, onDetected],
  );

  useEffect(() => {
    if (!open) {
      cleanupCamera();
      setCameraStatus('idle');
      setCameraNotice(null);
      setPhotoError(null);
      setIsDecodingPhoto(false);
      resolvedRef.current = false;
      return;
    }

    resolvedRef.current = false;
    setPhotoError(null);

    if (
      typeof navigator === 'undefined' ||
      navigator.mediaDevices === undefined ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraStatus('unavailable');
      setCameraNotice(
        'Live camera access is unavailable in this browser view. Choose a QR photo or screenshot below, or paste your Family Pass link.',
      );
      return;
    }

    let cancelled = false;
    let nativeDetector: NativeBarcodeDetector | null = null;
    let nativeDetectorFailed = false;

    setCameraStatus('starting');
    setCameraNotice(null);

    (async () => {
      nativeDetector = await tryCreateNativeQrDetector();
      if (nativeDetector === null) {
        // Warm up lazy jsqr chunk in parallel with camera prompt
        void loadLazyJsQr().catch(() => {});
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (err) {
        if (!cancelled) {
          setCameraStatus('unavailable');
          setCameraNotice(describeCameraError(err));
        }
        return;
      }

      if (cancelled || resolvedRef.current) {
        stopMediaStreamTracks(stream);
        return;
      }

      streamRef.current = stream;
      const videoEl = videoRef.current;
      if (videoEl !== null) {
        try {
          videoEl.srcObject = stream;
          await videoEl.play();
        } catch {
          // Video autoplay block is non-fatal if frames still arrive or user taps photo upload
        }
      }

      if (cancelled || resolvedRef.current) {
        cleanupCamera();
        return;
      }

      setCameraStatus('active');

      const scanNextFrame = async () => {
        if (cancelled || resolvedRef.current) {
          return;
        }
        const vid = videoRef.current;
        if (vid !== null && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          let decoded: string | null = null;

          if (nativeDetector !== null && !nativeDetectorFailed) {
            try {
              const hits = await nativeDetector.detect(vid);
              const first = hits.find(
                (h) => typeof h.rawValue === 'string' && h.rawValue.trim().length > 0,
              );
              if (first?.rawValue !== undefined) {
                decoded = first.rawValue;
              }
            } catch {
              nativeDetectorFailed = true;
            }
          }

          if (decoded === null) {
            const canvas = getOffscreenCanvas();
            if (canvas !== null) {
              try {
                decoded = await decodeSourceOnCanvas(
                  vid,
                  vid.videoWidth,
                  vid.videoHeight,
                  canvas,
                  640,
                );
              } catch {
                // Ignore transient frame read errors
              }
            }
          }

          if (decoded !== null && !cancelled) {
            if (handleDecodedValue(decoded)) {
              return;
            }
          }
        }

        if (!cancelled && !resolvedRef.current) {
          scanTimerRef.current = setTimeout(() => {
            void scanNextFrame();
          }, 150);
        }
      };

      scanTimerRef.current = setTimeout(() => {
        void scanNextFrame();
      }, 150);
    })();

    return () => {
      cancelled = true;
      cleanupCamera();
    };
  }, [cleanupCamera, getOffscreenCanvas, handleDecodedValue, open]);

  const handlePhotoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) {
      return;
    }

    setIsDecodingPhoto(true);
    setPhotoError(null);

    let loaded:
      | {
          source: CanvasImageSource & ImageBitmapSource;
          width: number;
          height: number;
          dispose: () => void;
        }
      | null = null;

    try {
      loaded = await loadUploadedImageSource(file);
      let decoded: string | null = null;

      const nativeDetector = await tryCreateNativeQrDetector();
      if (nativeDetector !== null) {
        try {
          const hits = await nativeDetector.detect(loaded.source);
          const first = hits.find(
            (h) => typeof h.rawValue === 'string' && h.rawValue.trim().length > 0,
          );
          if (first?.rawValue !== undefined) {
            decoded = first.rawValue;
          }
        } catch {
          // Fall back to canvas + jsqr below
        }
      }

      if (decoded === null) {
        const canvas = getOffscreenCanvas();
        if (canvas !== null) {
          // Try high-res pass (full-page A4 passport photo) then medium pass (tight QR crop)
          for (const maxDim of [1600, 900]) {
            decoded = await decodeSourceOnCanvas(
              loaded.source,
              loaded.width,
              loaded.height,
              canvas,
              maxDim,
            );
            if (decoded !== null) {
              break;
            }
          }
        }
      }

      if (decoded === null || !handleDecodedValue(decoded)) {
        setPhotoError(
          'No QR code was found in that image. Try cropping closer to the passport QR square, or paste your Family Pass link.',
        );
      }
    } catch {
      setPhotoError(
        'Could not read that image file. Please try a clearer PNG or JPEG photo, or paste your Family Pass link.',
      );
    } finally {
      loaded?.dispose();
      setIsDecodingPhoto(false);
    }
  };

  return (
    <MobileBottomSheet
      open={open}
      onClose={handleClose}
      mobileOnly={false}
      responsiveModal={true}
      title="Scan Passport QR Code"
      subtitle="Decoded privately on this device — never sent over the network"
      bodyClassName="px-4 sm:px-5 py-4"
    >
      <div className="flex flex-col gap-3.5">
        {cameraStatus !== 'unavailable' ? (
          <div className="relative w-full aspect-[4/3] max-h-[260px] rounded-[12px] overflow-hidden bg-[#1C1A17] border border-[#8C8272]/50 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="w-full h-full object-cover"
            />
            {/* Subtle archival corner framing reticle */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-6 sm:inset-8 border border-[#FAF8F3]/55 rounded-[12px] shadow-[0_0_0_9999px_rgba(28,26,23,0.26)]"
            />
            {cameraStatus === 'starting' && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#1C1A17]/75 px-4 text-center font-body text-[0.875rem] text-[#FAF8F3]">
                Starting camera…
              </div>
            )}
          </div>
        ) : (
          cameraNotice !== null && (
            <div
              role="status"
              className="px-3.5 py-3 rounded-[10px] bg-[#F5F0E6] border border-[#D9D0BE] font-body text-[0.875rem] leading-relaxed text-[#5A5247]"
            >
              {cameraNotice}
            </div>
          )
        )}

        <p className="font-body text-[0.8125rem] leading-relaxed text-[#5A5247]">
          Point your camera at the QR square on your printed A4 Relic Passport, or choose a saved
          photo or screenshot from this device.
        </p>

        {/* Gallery / screenshot fallback (always available) */}
        <div className="pt-2 border-t border-[#D9D0BE] flex flex-col gap-2">
          <input
            id={fileInputId}
            type="file"
            accept="image/*"
            onChange={(e) => void handlePhotoChange(e)}
            disabled={isDecodingPhoto}
            className="sr-only"
          />
          <label
            htmlFor={fileInputId}
            className={`qm-btn-secondary w-full min-h-[44px] rounded-[10px] px-4 inline-flex items-center justify-center gap-2 font-body text-[0.875rem] font-medium text-[#1C1A17] select-none ${
              isDecodingPhoto ? 'opacity-60 cursor-wait' : 'cursor-pointer'
            }`}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
              <circle cx="5.5" cy="6.25" r="1.1" />
              <path d="M2.5 11.5l3.25-3 2.5 2.25 2.25-2 3 2.75" />
            </svg>
            <span>
              {isDecodingPhoto ? 'Reading QR photo…' : 'Choose QR photo or screenshot'}
            </span>
          </label>

          {photoError !== null && (
            <p
              role="alert"
              className="px-3 py-2 rounded-[8px] bg-[#FDF2EE] border border-[#C97A63] font-body text-[0.8125rem] text-[#8A2C17]"
            >
              {photoError}
            </p>
          )}
        </div>
      </div>
    </MobileBottomSheet>
  );
}
