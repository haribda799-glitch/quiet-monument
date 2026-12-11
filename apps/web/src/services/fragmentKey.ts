import { parseDekFromFragment } from '@quiet-monument/crypto-core';

/**
 * Extracts a Base58 Family Pass decryption key strictly from `location.hash` (`#k=...`).
 * Never inspects query parameters (`?k=`) to preserve Key-in-Fragment security.
 */
export function extractFamilyPassKey(locationLike: { hash: string; search?: string }): string | null {
  return parseDekFromFragment(locationLike.hash);
}
