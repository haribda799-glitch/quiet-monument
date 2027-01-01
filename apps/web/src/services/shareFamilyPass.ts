import { buildFamilyPassUrl } from '@quiet-monument/crypto-core';
import { getAppBaseOriginUrl } from '../router.js';

export interface SharePayload {
  title: string;
  text: string;
  url: string;
}

export interface ShareNavigatorLike {
  share?: (data: SharePayload) => Promise<void>;
  clipboard?: {
    writeText?: (text: string) => Promise<void>;
  };
}

export interface FamilyPassShareUrls {
  fullUrl: string;
  linkWithoutKey: string;
}

/**
 * Strips any `#...` hash fragment from a Family Pass URL, leaving ONLY `<origin><basePath>/r/<relicId>`
 * so Keepers can share the memorial URL and Recovery Key over separate channels.
 */
export function stripKeyFragmentFromUrl(url: string): string {
  const hashIndex = url.indexOf('#');
  return hashIndex === -1 ? url : url.slice(0, hashIndex);
}

/**
 * Builds canonical full (`#k=...`) and key-stripped Family Pass URLs respecting `VITE_BASE_PATH`.
 */
export function buildFamilyPassShareUrls(params: {
  relicId: string | number;
  dekBase58: string;
  baseOriginUrl?: string;
}): FamilyPassShareUrls {
  const originBase = (params.baseOriginUrl ?? getAppBaseOriginUrl()).replace(/\/+$/, '');
  const fullUrl = buildFamilyPassUrl(originBase, params.relicId, params.dekBase58);
  return {
    fullUrl,
    linkWithoutKey: stripKeyFragmentFromUrl(fullUrl),
  };
}

export function canUseNativeShare(nav?: ShareNavigatorLike | null): boolean {
  const target = nav !== undefined ? nav : typeof navigator !== 'undefined' ? navigator : null;
  return target !== null && typeof target.share === 'function';
}

export async function copyTextToClipboard(
  text: string,
  deps?: {
    navigator?: ShareNavigatorLike | null;
    document?: Document | null;
  },
): Promise<boolean> {
  const nav =
    deps?.navigator !== undefined
      ? deps.navigator
      : typeof navigator !== 'undefined'
        ? navigator
        : null;

  if (nav?.clipboard !== undefined && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea fallback
    }
  }

  const doc =
    deps?.document !== undefined
      ? deps.document
      : typeof document !== 'undefined'
        ? document
        : null;

  if (doc === null || doc.body === null || typeof doc.execCommand !== 'function') {
    return false;
  }

  try {
    const textarea = doc.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    doc.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = doc.execCommand('copy');
    doc.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export type ShareFamilyPassOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

export interface ShareFamilyPassResult {
  outcome: ShareFamilyPassOutcome;
  sharedUrl: string;
}

function isAbortError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'name' in err) {
    return err.name === 'AbortError';
  }
  return false;
}

/**
 * Shares a Family Pass (full URL with `#k=`, or URL without `#k=` for split-channel privacy).
 * - Uses native Web Share API (`navigator.share`) when supported (iOS/Android WhatsApp, Telegram, SMS).
 * - Silently ignores `AbortError` if the user cancels the native share sheet.
 * - Falls back to clipboard copy on desktop or if native sharing is unavailable/errors.
 */
export async function shareFamilyPass(params: {
  fullName: string;
  fullUrl: string;
  includeKey: boolean;
  navigator?: ShareNavigatorLike | null;
  document?: Document | null;
}): Promise<ShareFamilyPassResult> {
  const sharedUrl = params.includeKey
    ? params.fullUrl
    : stripKeyFragmentFromUrl(params.fullUrl);

  const cleanName = params.fullName.trim() || 'Private Monument';
  const payload: SharePayload = {
    title: `${cleanName} — Quiet Monument`,
    text: params.includeKey
      ? `Private family memorial for ${cleanName}`
      : `Private family memorial for ${cleanName} (key sent separately)`,
    url: sharedUrl,
  };

  const nav =
    params.navigator !== undefined
      ? params.navigator
      : typeof navigator !== 'undefined'
        ? navigator
        : null;

  if (canUseNativeShare(nav)) {
    try {
      await nav!.share!(payload);
      return { outcome: 'shared', sharedUrl };
    } catch (err) {
      if (isAbortError(err)) {
        return { outcome: 'cancelled', sharedUrl };
      }
      // Non-abort share error -> fall back cleanly to clipboard copy
    }
  }

  const copied = await copyTextToClipboard(sharedUrl, {
    navigator: nav,
    ...(params.document !== undefined ? { document: params.document } : {}),
  });

  return {
    outcome: copied ? 'copied' : 'failed',
    sharedUrl,
  };
}
