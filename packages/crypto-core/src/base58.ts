import { Base58Error, InvalidUrlError, RelicCryptoError } from './errors.js';

export const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz' as const;

export const DEK_BYTE_LENGTH = 32 as const;

const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  const ch = BASE58_ALPHABET[i];
  if (ch !== undefined) {
    BASE58_MAP.set(ch, i);
  }
}

function getCrypto(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj === undefined || typeof cryptoObj.getRandomValues !== 'function') {
    throw new RelicCryptoError(
      'WEB_CRYPTO_UNAVAILABLE',
      'Web Crypto getRandomValues is not available in this environment.',
    );
  }
  return cryptoObj;
}

/**
 * Encodes arbitrary bytes into Bitcoin-alphabet Base58, preserving leading `0x00` bytes as `'1'`.
 */
export function encodeBase58(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new Base58Error('BASE58_DECODE_ERROR', 'Input must be a Uint8Array.');
  }
  if (bytes.byteLength === 0) {
    return '';
  }

  let leadingZeros = 0;
  while (leadingZeros < bytes.byteLength && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  let value = 0n;
  for (let i = leadingZeros; i < bytes.byteLength; i += 1) {
    const byte = bytes[i] ?? 0;
    value = (value << 8n) + BigInt(byte);
  }

  const chars: string[] = [];
  while (value > 0n) {
    const remainder = Number(value % 58n);
    const char = BASE58_ALPHABET[remainder];
    if (char === undefined) {
      throw new Base58Error('BASE58_DECODE_ERROR', 'Base58 alphabet indexing failed.');
    }
    chars.push(char);
    value /= 58n;
  }

  for (let i = 0; i < leadingZeros; i += 1) {
    chars.push('1');
  }

  chars.reverse();
  return chars.join('');
}

/**
 * Decodes a Bitcoin-alphabet Base58 string into bytes, preserving leading `'1'` characters as `0x00`.
 */
export function decodeBase58(encoded: string): Uint8Array {
  if (typeof encoded !== 'string') {
    throw new Base58Error('BASE58_DECODE_ERROR', 'Base58 input must be a string.');
  }
  if (encoded.length === 0) {
    return new Uint8Array(0);
  }

  for (let i = 0; i < encoded.length; i += 1) {
    const ch = encoded[i];
    if (ch === undefined || !BASE58_MAP.has(ch)) {
      throw new Base58Error(
        'BASE58_DECODE_ERROR',
        `Invalid Base58 character "${ch ?? ''}" at index ${i}.`,
      );
    }
  }

  let leadingOnes = 0;
  while (leadingOnes < encoded.length && encoded[leadingOnes] === '1') {
    leadingOnes += 1;
  }

  let value = 0n;
  for (let i = leadingOnes; i < encoded.length; i += 1) {
    const ch = encoded[i];
    const digit = ch !== undefined ? BASE58_MAP.get(ch) : undefined;
    if (digit === undefined) {
      throw new Base58Error('BASE58_DECODE_ERROR', `Invalid Base58 character at index ${i}.`);
    }
    value = value * 58n + BigInt(digit);
  }

  const tailBytes: number[] = [];
  while (value > 0n) {
    tailBytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  tailBytes.reverse();

  const result = new Uint8Array(leadingOnes + tailBytes.length);
  for (let i = 0; i < tailBytes.length; i += 1) {
    result[leadingOnes + i] = tailBytes[i] ?? 0;
  }
  return result;
}

/**
 * Generates a fresh 256-bit random Data Encryption Key (DEK) and its Base58 representation.
 */
export function generateDek(): { raw: Uint8Array; base58: string } {
  const raw = new Uint8Array(DEK_BYTE_LENGTH);
  getCrypto().getRandomValues(raw);
  return {
    raw,
    base58: encodeBase58(raw),
  };
}

/**
 * Decodes a Base58 DEK string and strictly asserts a 32-byte (256-bit) length.
 */
export function decodeDek(base58: string): Uint8Array {
  if (typeof base58 !== 'string' || base58.length === 0) {
    throw new Base58Error('INVALID_DEK_ERROR', 'DEK must be a non-empty Base58 string.');
  }

  const decoded = decodeBase58(base58);
  if (decoded.byteLength !== DEK_BYTE_LENGTH) {
    throw new Base58Error(
      'INVALID_DEK_ERROR',
      `DEK must decode to exactly ${DEK_BYTE_LENGTH} bytes (got ${decoded.byteLength}).`,
    );
  }
  return decoded;
}

/**
 * Builds a Family Pass URL placing the Base58 DEK strictly in the `#k=` URL fragment.
 */
export function buildFamilyPassUrl(
  baseUrl: string,
  relicId: string | number,
  dekBase58: string,
): string {
  if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) {
    throw new InvalidUrlError('baseUrl must be a non-empty URL string.');
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch (err) {
    throw new InvalidUrlError('baseUrl is not a valid URL.', { cause: err });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new InvalidUrlError(
      `baseUrl must use http: or https: protocol (received ${parsed.protocol}).`,
    );
  }

  let idStr: string;
  if (typeof relicId === 'number') {
    if (!Number.isSafeInteger(relicId) || relicId < 0) {
      throw new InvalidUrlError('relicId number must be a non-negative safe integer.');
    }
    idStr = String(relicId);
  } else if (typeof relicId === 'string') {
    const trimmed = relicId.trim();
    if (trimmed.length === 0 || /[/\\?#\s]/.test(trimmed)) {
      throw new InvalidUrlError(
        'relicId string must be non-empty and must not contain slashes, query/hash delimiters, or whitespace.',
      );
    }
    idStr = trimmed;
  } else {
    throw new InvalidUrlError('relicId must be a string or number.');
  }

  // Validate key before constructing share URL.
  decodeDek(dekBase58);

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  const originPath = `${parsed.origin}${trimmedPath}`;
  return `${originPath}/r/${encodeURIComponent(idStr)}#k=${dekBase58}`;
}

/**
 * Extracts and validates the Base58 DEK strictly from a URL hash fragment (`#k=...`).
 * Never reads query parameters (`?k=...`) or unhashed strings.
 */
export function parseDekFromFragment(hashFragment: string): string | null {
  if (typeof hashFragment !== 'string' || hashFragment.length === 0) {
    return null;
  }

  const hashIndex = hashFragment.indexOf('#');
  if (hashIndex === -1) {
    return null;
  }

  const fragment = hashFragment.slice(hashIndex + 1);
  if (fragment.length === 0) {
    return null;
  }

  let candidate: string | null = null;
  const pairs = fragment.split('&');
  for (const pair of pairs) {
    if (pair.length === 0) {
      continue;
    }
    const eqIndex = pair.indexOf('=');
    const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
    const rawVal = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
    if (rawKey !== 'k') {
      continue;
    }
    if (candidate !== null) {
      // Reject ambiguous duplicate k parameters.
      return null;
    }
    candidate = rawVal;
  }

  if (candidate === null || candidate.length === 0) {
    return null;
  }

  try {
    decodeDek(candidate);
    return candidate;
  } catch {
    return null;
  }
}

const RECOVERY_KEY_SEPARATORS_REGEX = /[\s.\u00b7\u2022\-\u2013\u2014]+/g;

/**
 * Normalizes user-pasted Recovery Key input (from a printed/PDF Family Relic Passport
 * or a pasted Family Pass URL containing `#k=...`) into a clean Base58 candidate string
 * ready for `decodeDek` / `openRelic`.
 *
 * Never strips invalid Base58 characters (`0`, `O`, `I`, `l`) and never extracts keys
 * from `?k=` query parameters.
 */
export function normalizeRecoveryKeyInput(raw: string): string {
  if (typeof raw !== 'string') {
    return '';
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }

  if (trimmed.includes('#')) {
    const fromFragment = parseDekFromFragment(trimmed);
    if (fromFragment !== null) {
      return fromFragment;
    }
    const compact = trimmed.replace(/\s+/g, '');
    const fromCompactFragment = parseDekFromFragment(compact);
    if (fromCompactFragment !== null) {
      return fromCompactFragment;
    }
  }

  return trimmed.replace(RECOVERY_KEY_SEPARATORS_REGEX, '');
}
