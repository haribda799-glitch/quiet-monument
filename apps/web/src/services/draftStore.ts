import {
  ManifestValidationError,
  packDraftArchive,
  unpackDraftArchive,
  validateHttpUrl,
  validateMediaPath,
  validateMmDd,
  type RelicLink,
  type RelicManifest,
  type RelicManifestDraftInput,
  type RelicStory,
} from '@quiet-monument/crypto-core';
import { idbDelete, idbGet, idbGetAll, idbSet, tightCopyBytes } from './idbStore.js';
import { normalizeValidMmDd } from './calendarIcs.js';

export interface DraftMediaAsset {
  filename: string;
  path: string;
  mime: string;
  bytes: Uint8Array;
}

export interface DraftVoiceAsset extends DraftMediaAsset {
  durationSec: number;
  transcript: string;
}

export interface DraftPhotoAsset extends DraftMediaAsset {
  id: string;
  date_display: string;
  people: string;
  story: string;
}

export interface DraftSealedMeta {
  relicId: number;
  edition: number;
  status: 'ACTIVE' | 'SEALED' | 'REVOKED';
  primaryUri: string;
  primaryGatewayUrl?: string;
  mirrorUri: string;
  mirrorStatus: 'mirrored' | 'synced' | 'pending' | 'not-synced';
  mirrorTxHash?: string;
  mirrorRegistryTxHash?: `0x${string}`;
  contentHash: `0x${string}`;
  coGuardian: `0x${string}`;
  sealedAtIso: string;
  txHash?: `0x${string}`;
}

export interface KeeperDraft {
  id: string;
  createdAtIso: string;
  updatedAtIso: string;
  language: string;
  fullName: string;
  birthDateDisplay: string;
  deathDateDisplay: string;
  enableCalendarReminder: boolean;
  birthMmdd: string;
  deathMmdd: string;
  note: string;
  portrait: DraftMediaAsset | null;
  voice: DraftVoiceAsset | null;
  stories: RelicStory[];
  photos: DraftPhotoAsset[];
  links: RelicLink[];
  sealedMeta?: DraftSealedMeta;
}

export function createClientId(prefix = 'item'): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeMediaFilename(rawName: string, fallback = 'asset.bin'): string {
  const base = rawName.split(/[/\\]/).pop() ?? fallback;
  const cleaned = base
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^_+|_+$/g, '');
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned;
}

export function slugifyFilename(name: string, fallback = 'monument'): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0400-\u04ff]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug.slice(0, 48) : fallback;
}

export function createEmptyDraft(): KeeperDraft {
  const nowIso = new Date().toISOString();
  return {
    id: createClientId('draft'),
    createdAtIso: nowIso,
    updatedAtIso: nowIso,
    language: 'en',
    fullName: '',
    birthDateDisplay: '',
    deathDateDisplay: '',
    enableCalendarReminder: false,
    birthMmdd: '',
    deathMmdd: '',
    note: '',
    portrait: null,
    voice: null,
    stories: [],
    photos: [],
    links: [],
  };
}

export async function listDrafts(): Promise<KeeperDraft[]> {
  const items = await idbGetAll<KeeperDraft>('drafts');
  return items.sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
}

export async function getDraft(id: string): Promise<KeeperDraft | null> {
  return idbGet<KeeperDraft>('drafts', id);
}

export async function saveDraft(draft: KeeperDraft): Promise<KeeperDraft> {
  const updated: KeeperDraft = {
    ...draft,
    updatedAtIso: new Date().toISOString(),
  };
  await idbSet('drafts', updated.id, updated);
  return updated;
}

export async function deleteDraft(id: string): Promise<void> {
  await idbDelete('drafts', id);
}

/**
 * Validates Keeper-entered fields and translates a `KeeperDraft` into a lossless
 * `@quiet-monument/crypto-core` manifest + untouched `media` binary map.
 */
export function draftToArchiveInput(
  draft: KeeperDraft,
  editionOverride?: number,
): { manifest: RelicManifestDraftInput; media: Record<string, Uint8Array> } {
  const fullName = draft.fullName.trim();
  if (fullName.length === 0) {
    throw new ManifestValidationError('Please enter a Full Name before saving or sealing.');
  }
  if (draft.portrait === null) {
    throw new ManifestValidationError('Please add a Main Portrait before saving or sealing.');
  }

  const media: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  const portraitPath = validateMediaPath(draft.portrait.path, 'core.portrait.original_path');
  media[portraitPath] = tightCopyBytes(draft.portrait.bytes);

  const core: RelicManifestDraftInput['core'] = {
    full_name: fullName,
    birth_date_display: draft.birthDateDisplay.trim(),
    death_date_display: draft.deathDateDisplay.trim(),
    portrait: {
      original_path: portraitPath,
      mime: draft.portrait.mime || 'image/jpeg',
    },
  };

  if (draft.note.trim().length > 0) {
    core.note = draft.note.trim();
  }

  if (draft.enableCalendarReminder) {
    const birthTrimmed = draft.birthMmdd.trim();
    const deathTrimmed = draft.deathMmdd.trim();
    if (birthTrimmed.length > 0) {
      const normalizedBirth = normalizeValidMmDd(birthTrimmed);
      if (normalizedBirth === null) {
        throw new ManifestValidationError(
          'Birth anniversary reminder requires both a valid month and valid day for that month (or leave both blank if unknown).',
        );
      }
      core.birth_mmdd = validateMmDd(normalizedBirth, 'Birth Month & Day (MM-DD)');
    }
    if (deathTrimmed.length > 0) {
      const normalizedDeath = normalizeValidMmDd(deathTrimmed);
      if (normalizedDeath === null) {
        throw new ManifestValidationError(
          'Passing remembrance reminder requires both a valid month and valid day for that month (or leave both blank if unknown).',
        );
      }
      core.death_mmdd = validateMmDd(normalizedDeath, 'Passing Month & Day (MM-DD)');
    }
  }

  if (draft.voice !== null) {
    const voicePath = validateMediaPath(draft.voice.path, 'core.voice.original_path');
    media[voicePath] = tightCopyBytes(draft.voice.bytes);
    core.voice = {
      original_path: voicePath,
      duration_sec: Math.max(0, Math.round(draft.voice.durationSec)),
      mime: draft.voice.mime || 'audio/mpeg',
      ...(draft.voice.transcript.trim().length > 0
        ? { transcript: draft.voice.transcript.trim() }
        : {}),
    };
  }

  const photos = draft.photos.map((photo, idx) => {
    const photoPath = validateMediaPath(photo.path, `photos[${idx}].original_path`);
    media[photoPath] = tightCopyBytes(photo.bytes);
    return {
      id: photo.id,
      date_display: photo.date_display.trim(),
      people: photo.people.trim(),
      story: photo.story.trim(),
      original_path: photoPath,
      mime: photo.mime || 'image/jpeg',
    };
  });

  const links = draft.links.map((link, idx) => ({
    id: link.id,
    label: link.label.trim() || link.url.trim(),
    url: validateHttpUrl(link.url.trim(), `links[${idx}].url`),
  }));

  const stories = draft.stories.map((story) => ({
    id: story.id,
    period_display: story.period_display.trim(),
    title: story.title.trim(),
    text: story.text,
  }));

  const edition =
    editionOverride ??
    (draft.sealedMeta !== undefined ? draft.sealedMeta.edition + 1 : 1);

  const manifest: RelicManifestDraftInput = {
    schema_version: '1.0',
    relic_meta: {
      edition,
      created_at_iso: draft.createdAtIso || new Date().toISOString(),
      language: draft.language || 'en',
    },
    core,
    ...(stories.length > 0 ? { stories } : {}),
    ...(photos.length > 0 ? { photos } : {}),
    ...(links.length > 0 ? { links } : {}),
    extensions_v2: {
      inner_circle: [],
      time_capsules: [],
    },
  };

  return { manifest, media };
}

/**
 * Packs a KeeperDraft into a lossless `.relic-draft.zip` archive.
 */
export async function exportDraftZipBytes(
  draft: KeeperDraft,
): Promise<{ zipBytes: Uint8Array; filename: string; manifest: RelicManifest }> {
  const editionForExport = draft.sealedMeta?.edition ?? 1;
  const { manifest, media } = draftToArchiveInput(draft, editionForExport);
  const packed = await packDraftArchive({ manifest, media });
  const slug = slugifyFilename(draft.fullName, 'quiet-monument-draft');
  return {
    zipBytes: packed.zipBytes,
    filename: `${slug}.relic-draft.zip`,
    manifest: packed.manifest,
  };
}

const REAL_ZEROG_MIRROR_URI_REGEX = /^0g:\/\/0x[a-fA-F0-9]{64}$/;

export interface RestoreOpenedRelicRecord {
  relicId: number;
  edition: number;
  status: number;
  primaryUri: string;
  mirrorUri: string;
  contentHash: `0x${string}`;
  coGuardian: `0x${string}`;
  createdAt: number;
  updatedAt: number;
}

/**
 * Translates a verified `RelicManifest` and decrypted/unpacked `media` binary map
 * into a local `KeeperDraft` without compressing or mutating original media bytes.
 */
export function buildDraftFromManifestAndMedia(params: {
  manifest: RelicManifest;
  media: Record<string, Uint8Array>;
  id?: string;
  sealedMeta?: DraftSealedMeta;
}): KeeperDraft {
  const { manifest, media } = params;
  const nowIso = new Date().toISOString();

  const portraitPath = manifest.core.portrait.original_path;
  const portraitBytes = media[portraitPath];
  if (portraitBytes === undefined) {
    throw new ManifestValidationError(`Archive is missing portrait "${portraitPath}".`);
  }

  let voice: DraftVoiceAsset | null = null;
  if (manifest.core.voice !== undefined) {
    const voicePath = manifest.core.voice.original_path;
    const voiceBytes = media[voicePath];
    if (voiceBytes === undefined) {
      throw new ManifestValidationError(`Archive is missing voice clip "${voicePath}".`);
    }
    voice = {
      filename: voicePath.split('/').pop() ?? 'voice.webm',
      path: voicePath,
      mime: manifest.core.voice.mime,
      durationSec: manifest.core.voice.duration_sec,
      transcript: manifest.core.voice.transcript ?? '',
      bytes: tightCopyBytes(voiceBytes),
    };
  }

  const photos: DraftPhotoAsset[] = [];
  if (manifest.photos !== undefined) {
    for (const item of manifest.photos) {
      const photoBytes = media[item.original_path];
      if (photoBytes === undefined) {
        throw new ManifestValidationError(
          `Archive is missing photo "${item.original_path}".`,
        );
      }
      photos.push({
        id: item.id,
        filename: item.original_path.split('/').pop() ?? 'photo.jpg',
        path: item.original_path,
        mime: item.mime,
        date_display: item.date_display,
        people: item.people,
        story: item.story,
        bytes: tightCopyBytes(photoBytes),
      });
    }
  }

  return {
    id: params.id ?? createClientId('draft'),
    createdAtIso: manifest.relic_meta.created_at_iso || nowIso,
    updatedAtIso: nowIso,
    language: manifest.relic_meta.language || 'en',
    fullName: manifest.core.full_name,
    birthDateDisplay: manifest.core.birth_date_display,
    deathDateDisplay: manifest.core.death_date_display,
    enableCalendarReminder: Boolean(manifest.core.birth_mmdd || manifest.core.death_mmdd),
    birthMmdd: manifest.core.birth_mmdd ?? '',
    deathMmdd: manifest.core.death_mmdd ?? '',
    note: manifest.core.note ?? '',
    portrait: {
      filename: portraitPath.split('/').pop() ?? 'portrait.jpg',
      path: portraitPath,
      mime: manifest.core.portrait.mime,
      bytes: tightCopyBytes(portraitBytes),
    },
    voice,
    stories: manifest.stories ? manifest.stories.map((s) => ({ ...s })) : [],
    photos,
    links: manifest.links ? manifest.links.map((l) => ({ ...l })) : [],
    ...(params.sealedMeta !== undefined ? { sealedMeta: params.sealedMeta } : {}),
  };
}

/**
 * Unpacks a `.relic-draft.zip` archive, verifies all SHA-256 media checksums,
 * stores it onto the persistent Family Shelf, and returns the reconstructed `KeeperDraft`.
 */
export async function importDraftFromZipBytes(zipBytes: Uint8Array): Promise<KeeperDraft> {
  const { manifest, media } = await unpackDraftArchive(zipBytes);
  return saveDraft(buildDraftFromManifestAndMedia({ manifest, media }));
}

/**
 * Reconstructs and persists a local editable `KeeperDraft` from a decrypted on-chain relic.
 * Reuses an existing local draft ID if one already references the same `relicId`, and
 * never stores the Family Pass key (`dekBase58`).
 */
export async function restoreDraftFromOpenedRelic(params: {
  manifest: RelicManifest;
  media: Record<string, Uint8Array>;
  record: RestoreOpenedRelicRecord;
  primaryGatewayUrl?: string;
  mirrorStatus?: DraftSealedMeta['mirrorStatus'];
  mirrorTxHash?: string;
}): Promise<KeeperDraft> {
  const existing = await listDrafts();
  const matched = existing.find((item) => item.sealedMeta?.relicId === params.record.relicId);

  const resolvedMirrorStatus: DraftSealedMeta['mirrorStatus'] =
    params.mirrorStatus ??
    (REAL_ZEROG_MIRROR_URI_REGEX.test(params.record.mirrorUri.trim())
      ? 'synced'
      : 'not-synced');

  const sealedAtIso =
    params.record.updatedAt > 0
      ? new Date(params.record.updatedAt * 1000).toISOString()
      : params.manifest.relic_meta.created_at_iso || new Date().toISOString();

  const status: DraftSealedMeta['status'] =
    params.record.status === 2
      ? 'SEALED'
      : params.record.status === 3
        ? 'REVOKED'
        : 'ACTIVE';

  const sealedMeta: DraftSealedMeta = {
    relicId: params.record.relicId,
    edition: params.record.edition,
    status,
    primaryUri: params.record.primaryUri,
    ...(params.primaryGatewayUrl !== undefined
      ? { primaryGatewayUrl: params.primaryGatewayUrl }
      : {}),
    mirrorUri: params.record.mirrorUri,
    mirrorStatus: resolvedMirrorStatus,
    ...(params.mirrorTxHash !== undefined ? { mirrorTxHash: params.mirrorTxHash } : {}),
    contentHash: params.record.contentHash,
    coGuardian: params.record.coGuardian,
    sealedAtIso,
  };

  const draft = buildDraftFromManifestAndMedia({
    manifest: params.manifest,
    media: params.media,
    ...(matched !== undefined ? { id: matched.id } : {}),
    sealedMeta,
  });

  return saveDraft(draft);
}
