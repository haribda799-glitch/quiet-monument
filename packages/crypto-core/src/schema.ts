import { ManifestValidationError, UnsafePathError } from './errors.js';

export const MANIFEST_SCHEMA_VERSION = '1.0' as const;

export interface MediaRef {
  original_path: string;
  restored_path?: string | null;
  mime: string;
  sha256: string;
}

export interface VoiceRef {
  original_path: string;
  cleaned_path?: string | null;
  duration_sec: number;
  transcript?: string | null;
  mime: string;
  sha256: string;
}

export interface RelicMeta {
  edition: number;
  created_at_iso: string;
  language: string;
}

export interface RelicCore {
  full_name: string;
  birth_date_display: string;
  death_date_display: string;
  birth_mmdd?: string;
  death_mmdd?: string;
  note?: string;
  portrait: MediaRef;
  voice?: VoiceRef;
}

export interface RelicStory {
  id: string;
  period_display: string;
  title: string;
  text: string;
}

export interface RelicPhoto {
  id: string;
  date_display: string;
  people: string;
  story: string;
  original_path: string;
  restored_path?: string | null;
  mime: string;
  sha256: string;
}

export interface RelicLink {
  id: string;
  label: string;
  url: string;
}

export interface RelicExtensionsV2 {
  inner_circle: unknown[];
  time_capsules: unknown[];
}

export interface RelicManifest {
  schema_version: typeof MANIFEST_SCHEMA_VERSION;
  relic_meta: RelicMeta;
  core: RelicCore;
  stories?: RelicStory[];
  photos?: RelicPhoto[];
  links?: RelicLink[];
  extensions_v2: RelicExtensionsV2;
}

const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;
const MMDD_REGEX = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertRecord(value: unknown, fieldName: string): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new ManifestValidationError(`${fieldName} must be an object.`);
  }
  return value;
}

function assertString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ManifestValidationError(`${fieldName} must be a string.`);
  }
  return value;
}

function assertNonEmptyString(value: unknown, fieldName: string): string {
  const str = assertString(value, fieldName);
  if (str.trim().length === 0) {
    throw new ManifestValidationError(`${fieldName} must be a non-empty string.`);
  }
  return str;
}

function assertSha256Hex(value: unknown, fieldName: string): string {
  const str = assertString(value, fieldName);
  if (!SHA256_HEX_REGEX.test(str)) {
    throw new ManifestValidationError(
      `${fieldName} must be a valid 64-character hexadecimal SHA-256 digest.`,
    );
  }
  return str.toLowerCase();
}

/**
 * Validates that a media archive path is strictly confined to `media/` without traversal or backslashes.
 */
export function validateMediaPath(path: unknown, fieldName = 'media path'): string {
  if (typeof path !== 'string') {
    throw new UnsafePathError(`${fieldName} must be a string.`);
  }
  if (path.length === 0) {
    throw new UnsafePathError(`${fieldName} must not be empty.`);
  }
  if (CONTROL_CHAR_REGEX.test(path)) {
    throw new UnsafePathError(`${fieldName} contains control characters.`);
  }
  if (path.startsWith('/')) {
    throw new UnsafePathError(`${fieldName} must not start with "/".`);
  }
  if (path.includes('\\')) {
    throw new UnsafePathError(`${fieldName} must not contain backslashes.`);
  }
  if (path.includes('..')) {
    throw new UnsafePathError(`${fieldName} must not contain "..".`);
  }
  if (!path.startsWith('media/') || path === 'media/' || path.endsWith('/')) {
    throw new UnsafePathError(
      `${fieldName} must be a file path inside "media/" (e.g. "media/portrait.jpg").`,
    );
  }

  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new UnsafePathError(`${fieldName} contains an invalid path segment.`);
    }
  }

  return path;
}

/**
 * Validates an optional `MM-DD` calendar date string (`01-01` through `12-31`, allowing `02-29`).
 */
export function validateMmDd(value: unknown, fieldName = 'date'): string {
  const str = assertString(value, fieldName);
  const match = MMDD_REGEX.exec(str);
  if (!match) {
    throw new ManifestValidationError(`${fieldName} must match MM-DD format (01-01..12-31).`);
  }

  const month = Number(match[1]);
  const day = Number(match[2]);
  const maxDay = DAYS_IN_MONTH[month - 1];
  if (maxDay === undefined || day < 1 || day > maxDay) {
    throw new ManifestValidationError(`${fieldName} has an invalid calendar day for month ${match[1]}.`);
  }

  return str;
}

/**
 * Validates an external link URL, permitting only `http:` and `https:` schemes.
 */
export function validateHttpUrl(value: unknown, fieldName = 'url'): string {
  const str = assertNonEmptyString(value, fieldName);
  if (CONTROL_CHAR_REGEX.test(str)) {
    throw new ManifestValidationError(`${fieldName} contains control characters.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(str);
  } catch (err) {
    throw new ManifestValidationError(`${fieldName} is not a valid URL.`, { cause: err });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ManifestValidationError(
      `${fieldName} must use http: or https: protocol (received ${parsed.protocol}).`,
    );
  }
  if (parsed.hostname.length === 0) {
    throw new ManifestValidationError(`${fieldName} must include a valid hostname.`);
  }

  return str;
}

function validateOptionalNullableMediaPath(
  value: unknown,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return validateMediaPath(value, fieldName);
}

function validateMediaRef(input: unknown, fieldName: string): MediaRef {
  const record = assertRecord(input, fieldName);
  const original_path = validateMediaPath(record['original_path'], `${fieldName}.original_path`);
  const restored_path = validateOptionalNullableMediaPath(
    record['restored_path'],
    `${fieldName}.restored_path`,
  );
  const mime = assertNonEmptyString(record['mime'], `${fieldName}.mime`);
  const sha256 = assertSha256Hex(record['sha256'], `${fieldName}.sha256`);

  const result: MediaRef = {
    original_path,
    mime,
    sha256,
  };
  if (restored_path !== undefined) {
    result.restored_path = restored_path;
  }
  return result;
}

function validateVoiceRef(input: unknown, fieldName: string): VoiceRef {
  const record = assertRecord(input, fieldName);
  const original_path = validateMediaPath(record['original_path'], `${fieldName}.original_path`);
  const cleaned_path = validateOptionalNullableMediaPath(
    record['cleaned_path'],
    `${fieldName}.cleaned_path`,
  );

  const durationRaw = record['duration_sec'];
  if (typeof durationRaw !== 'number' || !Number.isFinite(durationRaw) || durationRaw < 0) {
    throw new ManifestValidationError(
      `${fieldName}.duration_sec must be a finite non-negative number.`,
    );
  }

  const transcriptRaw = record['transcript'];
  let transcript: string | null | undefined;
  if (transcriptRaw !== undefined) {
    if (transcriptRaw === null) {
      transcript = null;
    } else {
      transcript = assertString(transcriptRaw, `${fieldName}.transcript`);
    }
  }

  const mime = assertNonEmptyString(record['mime'], `${fieldName}.mime`);
  const sha256 = assertSha256Hex(record['sha256'], `${fieldName}.sha256`);

  const result: VoiceRef = {
    original_path,
    duration_sec: durationRaw,
    mime,
    sha256,
  };
  if (cleaned_path !== undefined) {
    result.cleaned_path = cleaned_path;
  }
  if (transcript !== undefined) {
    result.transcript = transcript;
  }
  return result;
}

function validateRelicMeta(input: unknown): RelicMeta {
  const record = assertRecord(input, 'relic_meta');
  const edition = record['edition'];
  if (typeof edition !== 'number' || !Number.isInteger(edition) || edition < 1) {
    throw new ManifestValidationError('relic_meta.edition must be a positive integer.');
  }

  const created_at_iso = assertNonEmptyString(
    record['created_at_iso'],
    'relic_meta.created_at_iso',
  );
  if (Number.isNaN(Date.parse(created_at_iso))) {
    throw new ManifestValidationError(
      'relic_meta.created_at_iso must be a valid ISO-8601 date/time string.',
    );
  }

  const language = assertNonEmptyString(record['language'], 'relic_meta.language');

  return {
    edition,
    created_at_iso,
    language,
  };
}

function validateRelicCore(input: unknown): RelicCore {
  const record = assertRecord(input, 'core');

  const full_name = assertNonEmptyString(record['full_name'], 'core.full_name');
  const birth_date_display = assertString(
    record['birth_date_display'],
    'core.birth_date_display',
  );
  const death_date_display = assertString(
    record['death_date_display'],
    'core.death_date_display',
  );
  const portrait = validateMediaRef(record['portrait'], 'core.portrait');

  const result: RelicCore = {
    full_name,
    birth_date_display,
    death_date_display,
    portrait,
  };

  if (record['birth_mmdd'] !== undefined) {
    result.birth_mmdd = validateMmDd(record['birth_mmdd'], 'core.birth_mmdd');
  }
  if (record['death_mmdd'] !== undefined) {
    result.death_mmdd = validateMmDd(record['death_mmdd'], 'core.death_mmdd');
  }
  if (record['note'] !== undefined) {
    result.note = assertString(record['note'], 'core.note');
  }
  if (record['voice'] !== undefined) {
    result.voice = validateVoiceRef(record['voice'], 'core.voice');
  }

  return result;
}

function validateStories(input: unknown): RelicStory[] {
  if (!Array.isArray(input)) {
    throw new ManifestValidationError('stories must be an array.');
  }
  return input.map((item, index) => {
    const field = `stories[${index}]`;
    const record = assertRecord(item, field);
    return {
      id: assertNonEmptyString(record['id'], `${field}.id`),
      period_display: assertString(record['period_display'], `${field}.period_display`),
      title: assertString(record['title'], `${field}.title`),
      text: assertString(record['text'], `${field}.text`),
    };
  });
}

function validatePhotos(input: unknown): RelicPhoto[] {
  if (!Array.isArray(input)) {
    throw new ManifestValidationError('photos must be an array.');
  }
  return input.map((item, index) => {
    const field = `photos[${index}]`;
    const record = assertRecord(item, field);
    const restored_path = validateOptionalNullableMediaPath(
      record['restored_path'],
      `${field}.restored_path`,
    );

    const photo: RelicPhoto = {
      id: assertNonEmptyString(record['id'], `${field}.id`),
      date_display: assertString(record['date_display'], `${field}.date_display`),
      people: assertString(record['people'], `${field}.people`),
      story: assertString(record['story'], `${field}.story`),
      original_path: validateMediaPath(record['original_path'], `${field}.original_path`),
      mime: assertNonEmptyString(record['mime'], `${field}.mime`),
      sha256: assertSha256Hex(record['sha256'], `${field}.sha256`),
    };
    if (restored_path !== undefined) {
      photo.restored_path = restored_path;
    }
    return photo;
  });
}

function validateLinks(input: unknown): RelicLink[] {
  if (!Array.isArray(input)) {
    throw new ManifestValidationError('links must be an array.');
  }
  return input.map((item, index) => {
    const field = `links[${index}]`;
    const record = assertRecord(item, field);
    return {
      id: assertNonEmptyString(record['id'], `${field}.id`),
      label: assertNonEmptyString(record['label'], `${field}.label`),
      url: validateHttpUrl(record['url'], `${field}.url`),
    };
  });
}

function validateExtensionsV2(input: unknown): RelicExtensionsV2 {
  const record = assertRecord(input, 'extensions_v2');
  const inner_circle = record['inner_circle'];
  const time_capsules = record['time_capsules'];

  if (!Array.isArray(inner_circle)) {
    throw new ManifestValidationError('extensions_v2.inner_circle must be an array.');
  }
  if (!Array.isArray(time_capsules)) {
    throw new ManifestValidationError('extensions_v2.time_capsules must be an array.');
  }

  return {
    inner_circle: [...inner_circle],
    time_capsules: [...time_capsules],
  };
}

/**
 * Validates and normalizes an untrusted JSON object against `manifest.json` Schema v1.0.
 */
export function validateManifest(input: unknown): RelicManifest {
  const record = assertRecord(input, 'manifest');

  if (record['schema_version'] !== MANIFEST_SCHEMA_VERSION) {
    throw new ManifestValidationError(
      `schema_version must be "${MANIFEST_SCHEMA_VERSION}".`,
    );
  }

  const relic_meta = validateRelicMeta(record['relic_meta']);
  const core = validateRelicCore(record['core']);
  const extensions_v2 = validateExtensionsV2(record['extensions_v2']);

  const manifest: RelicManifest = {
    schema_version: MANIFEST_SCHEMA_VERSION,
    relic_meta,
    core,
    extensions_v2,
  };

  if (record['stories'] !== undefined) {
    manifest.stories = validateStories(record['stories']);
  }
  if (record['photos'] !== undefined) {
    manifest.photos = validatePhotos(record['photos']);
  }
  if (record['links'] !== undefined) {
    manifest.links = validateLinks(record['links']);
  }

  return manifest;
}
