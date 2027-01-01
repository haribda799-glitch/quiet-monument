import { parseDekFromFragment } from '@quiet-monument/crypto-core';

const INVISIBLE_KEY_CHARS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * Strips invisible zero-width and bidi control characters often inserted when copying
 * links or keys from Telegram, WhatsApp, PDF viewers, or mobile share sheets.
 */
export function stripInvisibleKeyChars(raw: string): string {
  return typeof raw === 'string' ? raw.replace(INVISIBLE_KEY_CHARS_REGEX, '') : '';
}

export interface ExtractedRecoveryKeyResult {
  key: string;
  extractedFromUrl: boolean;
  relicId?: string;
}

function extractRelicIdFromUrlPrefix(beforeHash: string): string | undefined {
  const trimmed = beforeHash.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  let pathname = trimmed;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      pathname = trimmed.split('?')[0] ?? trimmed;
    }
  } else {
    pathname = trimmed.split('?')[0] ?? trimmed;
  }

  const match = /(?:^|\/)r\/([^/?#\s]+)\/?$/.exec(pathname);
  if (match === null || match[1] === undefined) {
    return undefined;
  }

  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return match[1].trim() || undefined;
  }
}

function extractKParamFromFragmentBody(fragmentBody: string): string | null {
  const compact = fragmentBody.replace(/\s+/g, '');
  if (compact.length === 0) {
    return null;
  }

  let candidate: string | null = null;
  for (const pair of compact.split('&')) {
    if (pair.length === 0) {
      continue;
    }
    const eqIndex = pair.indexOf('=');
    const paramName = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
    const paramValue = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
    if (paramName !== 'k') {
      continue;
    }
    if (candidate !== null) {
      // Reject ambiguous duplicate k= parameters.
      return null;
    }
    candidate = paramValue;
  }

  return candidate !== null && candidate.length > 0 ? candidate : null;
}

/**
 * Smart parser for any Recovery Key input field or QR code payload:
 * - Strips surrounding whitespace and invisible zero-width characters.
 * - Extracts the `#k=` value (and optional `relicId` from `/r/:relicId`) from full Family Pass URLs
 *   across any origin or subpath (`localhost`, GitHub Pages `/quiet-monument/`, Arweave gateways)
 *   as well as bare `#k=...` or `k=...` fragment strings.
 * - Never extracts keys from `?k=` query parameters.
 * - Otherwise returns the trimmed raw/grouped key untouched.
 */
export function extractRecoveryKeyInput(raw: string): ExtractedRecoveryKeyResult {
  if (typeof raw !== 'string') {
    return { key: '', extractedFromUrl: false };
  }

  const cleaned = stripInvisibleKeyChars(raw).trim();
  if (cleaned.length === 0) {
    return { key: '', extractedFromUrl: false };
  }

  const hashIndex = cleaned.indexOf('#');
  if (hashIndex !== -1) {
    const beforeHash = cleaned.slice(0, hashIndex);
    const fragmentBody = cleaned.slice(hashIndex + 1);
    const extractedKey = extractKParamFromFragmentBody(fragmentBody);
    if (extractedKey !== null) {
      const relicId = extractRelicIdFromUrlPrefix(beforeHash);
      return {
        key: extractedKey,
        extractedFromUrl: true,
        ...(relicId !== undefined ? { relicId } : {}),
      };
    }
  } else if (
    !cleaned.startsWith('?') &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned) &&
    cleaned.startsWith('k=')
  ) {
    const extractedKey = extractKParamFromFragmentBody(cleaned);
    if (extractedKey !== null) {
      return { key: extractedKey, extractedFromUrl: true };
    }
  }

  return { key: cleaned, extractedFromUrl: false };
}

/**
 * Extracts a Base58 Family Pass decryption key strictly from `location.hash` (`#k=...`).
 * Never inspects query parameters (`?k=`) to preserve Key-in-Fragment security.
 */
export function extractFamilyPassKey(locationLike: { hash: string; search?: string }): string | null {
  return parseDekFromFragment(locationLike.hash);
}
