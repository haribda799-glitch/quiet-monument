export type RelicErrorCode =
  | 'MANIFEST_VALIDATION_ERROR'
  | 'UNSAFE_PATH_ERROR'
  | 'BASE58_DECODE_ERROR'
  | 'INVALID_DEK_ERROR'
  | 'INVALID_URL_ERROR'
  | 'CONTENT_HASH_MISMATCH'
  | 'INVALID_CONTAINER_FORMAT'
  | 'UNSUPPORTED_CIPHER_SUITE'
  | 'DECRYPTION_FAILED'
  | 'ARCHIVE_FORMAT_ERROR'
  | 'MEDIA_MISSING_ERROR'
  | 'MEDIA_CHECKSUM_MISMATCH'
  | 'WEB_CRYPTO_UNAVAILABLE';

/**
 * Base typed error for all `@quiet-monument/crypto-core` failures.
 */
export class RelicCryptoError extends Error {
  readonly code: RelicErrorCode;

  constructor(code: RelicErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ManifestValidationError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('MANIFEST_VALIDATION_ERROR', message, options);
  }
}

export class UnsafePathError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('UNSAFE_PATH_ERROR', message, options);
  }
}

export class Base58Error extends RelicCryptoError {
  constructor(
    code: 'BASE58_DECODE_ERROR' | 'INVALID_DEK_ERROR',
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
  }
}

export class InvalidUrlError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('INVALID_URL_ERROR', message, options);
  }
}

export class ContentHashMismatchError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('CONTENT_HASH_MISMATCH', message, options);
  }
}

export class ContainerFormatError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('INVALID_CONTAINER_FORMAT', message, options);
  }
}

export class UnsupportedCipherSuiteError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('UNSUPPORTED_CIPHER_SUITE', message, options);
  }
}

export class DecryptionError extends RelicCryptoError {
  constructor(message: string, options?: ErrorOptions) {
    super('DECRYPTION_FAILED', message, options);
  }
}

export class ArchiveError extends RelicCryptoError {
  constructor(
    code: 'ARCHIVE_FORMAT_ERROR' | 'MEDIA_MISSING_ERROR' | 'MEDIA_CHECKSUM_MISMATCH',
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
  }
}
