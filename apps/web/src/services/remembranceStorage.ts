export const WARMTH_TTL_MS = 24 * 60 * 60 * 1000;
export const WARMTH_KEY_PREFIX = 'qm_warmth_';

export function getWarmthStorageKey(relicKey: string): string {
  return `${WARMTH_KEY_PREFIX}${relicKey}`;
}

function resolveDefaultStorage(): Storage | null {
  if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
    return null;
  }
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * Reads whether `Hold to Remember` warmth was lit within the last 24 hours.
 * Expired or malformed entries are evicted automatically.
 */
export function readWarmthState(
  relicKey: string,
  nowMs: number = Date.now(),
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null = resolveDefaultStorage(),
): boolean {
  if (storage === null || relicKey.trim().length === 0) {
    return false;
  }

  const key = getWarmthStorageKey(relicKey);
  try {
    const raw = storage.getItem(key);
    if (raw === null) {
      return false;
    }
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || nowMs - timestamp >= WARMTH_TTL_MS) {
      storage.removeItem(key);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Persists a lit remembrance timestamp in `localStorage` for 24 hours.
 */
export function recordWarmthLit(
  relicKey: string,
  nowMs: number = Date.now(),
  storage: Pick<Storage, 'setItem'> | null = resolveDefaultStorage(),
): void {
  if (storage === null || relicKey.trim().length === 0) {
    return;
  }
  try {
    storage.setItem(getWarmthStorageKey(relicKey), String(nowMs));
  } catch {
    // Ignore storage quota or private browsing errors cleanly.
  }
}

/**
 * Clears any persisted remembrance timestamp so the visitor can repeat the ritual.
 */
export function clearWarmthState(
  relicKey: string,
  storage: Pick<Storage, 'removeItem'> | null = resolveDefaultStorage(),
): void {
  if (storage === null || relicKey.trim().length === 0) {
    return;
  }
  try {
    storage.removeItem(getWarmthStorageKey(relicKey));
  } catch {
    // Ignore storage access errors cleanly.
  }
}
