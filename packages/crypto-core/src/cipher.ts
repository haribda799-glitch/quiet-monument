import { DEK_BYTE_LENGTH } from './base58.js';
import {
  Base58Error,
  ContainerFormatError,
  ContentHashMismatchError,
  DecryptionError,
  RelicCryptoError,
  UnsupportedCipherSuiteError,
} from './errors.js';

export const MAGIC_HEADER = 'RLC1' as const;
export const MAGIC_HEADER_BYTES = new Uint8Array([0x52, 0x4c, 0x43, 0x31]);
export const CIPHER_SUITE_AES_256_GCM = 0x01 as const;
export const IV_LENGTH = 12 as const;
export const HEADER_LENGTH = 17 as const;
export const GCM_TAG_LENGTH = 16 as const;

const BYTES32_HEX_REGEX = /^0x[0-9a-fA-F]{64}$/;

function getWebCrypto(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (
    cryptoObj === undefined ||
    cryptoObj.subtle === undefined ||
    typeof cryptoObj.getRandomValues !== 'function'
  ) {
    throw new RelicCryptoError(
      'WEB_CRYPTO_UNAVAILABLE',
      'Web Crypto API (crypto.subtle & crypto.getRandomValues) is not available.',
    );
  }
  return cryptoObj;
}

/**
 * Returns an independent `ArrayBuffer` covering only the slice `[byteOffset, byteOffset + byteLength)`.
 * Prevents `Uint8Array` views with `byteOffset !== 0` from leaking surrounding buffer bytes into Web Crypto.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = bytes.buffer;
  if (
    buf instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buf.byteLength
  ) {
    return buf;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const byte = bytes[i] ?? 0;
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function assertValidDek(dek: Uint8Array): void {
  if (!(dek instanceof Uint8Array) || dek.byteLength !== DEK_BYTE_LENGTH) {
    throw new Base58Error(
      'INVALID_DEK_ERROR',
      `DEK must be a ${DEK_BYTE_LENGTH}-byte Uint8Array.`,
    );
  }
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Computes raw SHA-256 digest bytes using standard Web Crypto API.
 */
export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const cryptoObj = getWebCrypto();
  const digest = await cryptoObj.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

/**
 * Computes lowercase 64-character hexadecimal SHA-256 digest.
 */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await sha256Bytes(data);
  return bytesToHex(digest);
}

/**
 * Computes `0x`-prefixed lowercase SHA-256 digest matching Solidity/Vyper `bytes32`.
 */
export async function sha256Bytes32(data: Uint8Array): Promise<`0x${string}`> {
  const hex = await sha256Hex(data);
  return `0x${hex}`;
}

/**
 * Encrypts inner archive bytes with AES-256-GCM into the `.relic.enc` binary envelope:
 * `[MAGIC("RLC1", 4) | SUITE(0x01, 1) | IV(12) | CIPHERTEXT + TAG(16)]`.
 */
export async function encryptContainer(
  zipBytes: Uint8Array,
  dek: Uint8Array,
): Promise<{ encrypted: Uint8Array; contentHash: `0x${string}` }> {
  if (!(zipBytes instanceof Uint8Array)) {
    throw new ContainerFormatError('zipBytes must be a Uint8Array.');
  }
  assertValidDek(dek);

  const cryptoObj = getWebCrypto();
  const iv = new Uint8Array(IV_LENGTH);
  cryptoObj.getRandomValues(iv);

  const key = await cryptoObj.subtle.importKey(
    'raw',
    toArrayBuffer(dek),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );

  const ciphertextBuffer = await cryptoObj.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      tagLength: GCM_TAG_LENGTH * 8,
    },
    key,
    toArrayBuffer(zipBytes),
  );

  const ciphertext = new Uint8Array(ciphertextBuffer);
  const encrypted = new Uint8Array(HEADER_LENGTH + ciphertext.byteLength);
  encrypted.set(MAGIC_HEADER_BYTES, 0);
  encrypted[4] = CIPHER_SUITE_AES_256_GCM;
  encrypted.set(iv, 5);
  encrypted.set(ciphertext, HEADER_LENGTH);

  const contentHash = await sha256Bytes32(encrypted);
  return { encrypted, contentHash };
}

/**
 * Verifies optional on-chain `content_hash`, validates `.relic.enc` header, and decrypts via AES-256-GCM.
 */
export async function decryptContainer(
  encrypted: Uint8Array,
  dek: Uint8Array,
  expectedContentHash?: `0x${string}`,
): Promise<Uint8Array> {
  if (!(encrypted instanceof Uint8Array)) {
    throw new ContainerFormatError('encrypted container must be a Uint8Array.');
  }
  assertValidDek(dek);

  if (expectedContentHash !== undefined) {
    if (!BYTES32_HEX_REGEX.test(expectedContentHash)) {
      throw new ContentHashMismatchError(
        'expectedContentHash must be a 0x-prefixed 64-character hex string.',
      );
    }
    const actualHash = await sha256Bytes32(encrypted);
    if (!constantTimeEqualStrings(actualHash, expectedContentHash.toLowerCase())) {
      throw new ContentHashMismatchError(
        `Encrypted container contentHash mismatch (expected ${expectedContentHash.toLowerCase()}, got ${actualHash}).`,
      );
    }
  }

  if (encrypted.byteLength < MAGIC_HEADER_BYTES.byteLength) {
    throw new ContainerFormatError('Encrypted container is too short to contain magic header.');
  }

  for (let i = 0; i < MAGIC_HEADER_BYTES.byteLength; i += 1) {
    if (encrypted[i] !== MAGIC_HEADER_BYTES[i]) {
      throw new ContainerFormatError('Invalid encrypted container magic header (expected "RLC1").');
    }
  }

  if (encrypted.byteLength < 5) {
    throw new ContainerFormatError('Encrypted container is missing cipher suite byte.');
  }

  const suite = encrypted[4];
  if (suite !== CIPHER_SUITE_AES_256_GCM) {
    throw new UnsupportedCipherSuiteError(
      `Unsupported cipher suite 0x${(suite ?? 0).toString(16).padStart(2, '0')}.`,
    );
  }

  if (encrypted.byteLength < HEADER_LENGTH + GCM_TAG_LENGTH) {
    throw new ContainerFormatError(
      `Encrypted container is truncated (minimum ${HEADER_LENGTH + GCM_TAG_LENGTH} bytes required).`,
    );
  }

  const iv = encrypted.subarray(5, HEADER_LENGTH);
  const ciphertext = encrypted.subarray(HEADER_LENGTH);

  const cryptoObj = getWebCrypto();
  const key = await cryptoObj.subtle.importKey(
    'raw',
    toArrayBuffer(dek),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );

  try {
    const plaintextBuffer = await cryptoObj.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        tagLength: GCM_TAG_LENGTH * 8,
      },
      key,
      toArrayBuffer(ciphertext),
    );
    return new Uint8Array(plaintextBuffer);
  } catch (err) {
    throw new DecryptionError(
      'Failed to decrypt container: invalid decryption key or tampered ciphertext.',
      { cause: err },
    );
  }
}
