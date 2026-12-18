import { normalizeRecoveryKeyInput, parseDekFromFragment } from '@quiet-monument/crypto-core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LOCAL_SANDBOX_KEEPER_ADDRESS,
  LocalSandboxRegistryAdapter,
  ZERO_ADDRESS,
  validateOptionalSuccessorAddress,
} from '../src/services/chain.js';
import {
  createEmptyDraft,
  exportDraftZipBytes,
  getDraft,
  importDraftFromZipBytes,
  listDrafts,
  saveDraft,
  type KeeperDraft,
} from '../src/services/draftStore.js';
import { resetSandboxMemoryStores } from '../src/services/idbStore.js';
import {
  buildQrMatrix,
  formatRecoveryKeyGroups,
  generatePassportPdf,
} from '../src/services/passportPdf.js';
import { resolveAndOpenRelicById, sealDraftToRegistry } from '../src/services/sealingService.js';
import type { ZeroGMirrorAdapter } from '../src/services/storage0g.js';
import { LocalSandboxArweaveAdapter, type ArweaveStorageAdapter } from '../src/services/storageArweave.js';

function makeBinaryFixture(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = (seed + i * 37) & 0xff;
  }
  return bytes;
}

async function buildCyrillicDraft(): Promise<{
  draft: KeeperDraft;
  portraitBytes: Uint8Array;
  voiceBytes: Uint8Array;
  photoBytes: Uint8Array;
}> {
  const portraitBytes = makeBinaryFixture(280, 0x19);
  const voiceBytes = makeBinaryFixture(180, 0x3b);
  const photoBytes = makeBinaryFixture(350, 0x61);

  const base = createEmptyDraft();
  const draft = await saveDraft({
    ...base,
    language: 'ru',
    fullName: 'Иван Петрович Соколов',
    birthDateDisplay: '14 мая 1941',
    deathDateDisplay: '3 ноября 2018',
    enableCalendarReminder: true,
    birthMmdd: '05-14',
    deathMmdd: '11-03',
    note: 'Умел слушать море и чинить любые часы.',
    portrait: {
      filename: 'portrait_sokolov.jpg',
      path: 'media/portrait_sokolov.jpg',
      mime: 'image/jpeg',
      bytes: portraitBytes,
    },
    voice: {
      filename: 'voice_note.webm',
      path: 'media/voice_note.webm',
      mime: 'audio/webm',
      durationSec: 34,
      transcript: 'Послушай утренний ветер над бухтой.',
      bytes: voiceBytes,
    },
    stories: [
      {
        id: 'story-1',
        period_display: 'Конец 1960-х',
        title: 'Первая северная экспедиция',
        text: 'Три зимы на гидрографическом судне у берегов Белого моря.',
      },
    ],
    photos: [
      {
        id: 'photo-1',
        filename: 'pier_1978.png',
        path: 'media/photos/pier_1978.png',
        mime: 'image/png',
        date_display: 'Осень 1978',
        people: 'Иван Петрович',
        story: 'Тихий вечер у деревянной пристани.',
        bytes: photoBytes,
      },
    ],
    links: [
      {
        id: 'link-1',
        label: 'Семейный архив',
        url: 'https://archive.example.org/sokolov',
      },
    ],
  });

  return { draft, portraitBytes, voiceBytes, photoBytes };
}

describe('@quiet-monument/web Keeper Workspace & Sealing Desk', () => {
  beforeEach(() => {
    resetSandboxMemoryStores();
  });

  it('roundtrips Cyrillic Keeper draft through .relic-draft.zip preserving untouched media bytes', async () => {
    const { draft, portraitBytes, voiceBytes, photoBytes } = await buildCyrillicDraft();

    const exported = await exportDraftZipBytes(draft);
    expect(exported.filename).toMatch(/\.relic-draft\.zip$/);
    expect(exported.manifest.core.full_name).toBe('Иван Петрович Соколов');

    const imported = await importDraftFromZipBytes(exported.zipBytes);
    expect(imported.id).not.toBe(draft.id);
    expect(imported.fullName).toBe('Иван Петрович Соколов');
    expect(imported.birthMmdd).toBe('05-14');
    expect(imported.deathMmdd).toBe('11-03');
    expect(imported.stories).toHaveLength(1);
    expect(imported.stories[0]?.title).toBe('Первая северная экспедиция');
    expect(imported.links[0]?.url).toBe('https://archive.example.org/sokolov');

    expect(imported.portrait?.bytes).toEqual(portraitBytes);
    expect(imported.voice?.bytes).toEqual(voiceBytes);
    expect(imported.photos[0]?.bytes).toEqual(photoBytes);

    const shelf = await listDrafts();
    expect(shelf).toHaveLength(2);
  });

  it('completes full Local Sandbox sealing pipeline, Edition 2 update, and /r/:relicId#k= decryption', async () => {
    const { draft, portraitBytes, voiceBytes, photoBytes } = await buildCyrillicDraft();
    const successor = '0x1234567890abcdef1234567890abcdef12345678';

    const sealed = await sealDraftToRegistry({
      draft,
      coGuardianInput: successor,
      origin: 'https://quietmonument.app',
    });

    expect(sealed.relicId).toBe(1);
    expect(sealed.edition).toBe(1);
    expect(sealed.primaryUri).toMatch(/^ar:\/\/local-[0-9a-f]{16}$/);
    expect(sealed.mirrorStatus).toBe('mirrored');
    expect(sealed.mirrorUri).toMatch(/^0g:\/\/local-[0-9a-f]{16}$/);
    expect(sealed.record.coGuardian).toBe(successor);
    expect(sealed.familyPassUrl).toBe(
      `https://quietmonument.app/r/1#k=${sealed.dekBase58}`,
    );

    const parsedUrl = new URL(sealed.familyPassUrl);
    expect(parseDekFromFragment(parsedUrl.hash)).toBe(sealed.dekBase58);

    // Recovery key (DEK) must never be persisted into local draft metadata
    expect(sealed.updatedDraft.sealedMeta).toBeDefined();
    expect('dekBase58' in (sealed.updatedDraft.sealedMeta ?? {})).toBe(false);
    const persistedDraft = await getDraft(draft.id);
    expect('dekBase58' in (persistedDraft?.sealedMeta ?? {})).toBe(false);

    // Resolve and open via /r/:relicId#k= loader
    const opened = await resolveAndOpenRelicById({
      relicId: sealed.relicId,
      dekBase58: sealed.dekBase58,
    });
    expect(opened.sourceUsed).toBe('arweave');
    expect(opened.encrypted).toEqual(sealed.encrypted);
    expect(opened.manifest.core.full_name).toBe('Иван Петрович Соколов');
    expect(opened.media['media/portrait_sokolov.jpg']).toEqual(portraitBytes);
    expect(opened.media['media/voice_note.webm']).toEqual(voiceBytes);
    expect(opened.media['media/photos/pier_1978.png']).toEqual(photoBytes);

    // Publish Edition 2 on the same active relic
    const editedDraft: KeeperDraft = {
      ...sealed.updatedDraft,
      note: 'Новое издание с добавленной главой.',
    };
    const sealedEd2 = await sealDraftToRegistry({
      draft: editedDraft,
      coGuardianInput: successor,
      origin: 'https://quietmonument.app',
    });
    expect(sealedEd2.relicId).toBe(1);
    expect(sealedEd2.edition).toBe(2);

    const openedEd2 = await resolveAndOpenRelicById({
      relicId: '1',
      dekBase58: sealedEd2.dekBase58,
    });
    expect(openedEd2.manifest.relic_meta.edition).toBe(2);
    expect(openedEd2.manifest.core.note).toBe('Новое издание с добавленной главой.');
  });

  it('keeps primary sealing unblocked when 0G mirror fails, and falls back to 0G if Arweave fetch fails', async () => {
    const { draft, portraitBytes } = await buildCyrillicDraft();

    const failingZeroG: ZeroGMirrorAdapter = {
      isSandbox: true,
      async mirrorEncryptedRelic() {
        throw new Error('0G node unreachable');
      },
      async fetchEncryptedRelic() {
        throw new Error('0G node unreachable');
      },
    };

    const arweave = new LocalSandboxArweaveAdapter();
    const chain = new LocalSandboxRegistryAdapter();

    // 1. Primary sealing succeeds even though 0G throws
    const sealedNoMirror = await sealDraftToRegistry({
      draft,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
      adapters: { arweave, zerog: failingZeroG, chain },
    });
    expect(sealedNoMirror.relicId).toBe(1);
    expect(sealedNoMirror.mirrorStatus).toBe('pending');
    expect(sealedNoMirror.mirrorUri).toBe('');

    const openedFromPrimary = await resolveAndOpenRelicById({
      relicId: sealedNoMirror.relicId,
      dekBase58: sealedNoMirror.dekBase58,
      adapters: { arweave, zerog: failingZeroG, chain },
    });
    expect(openedFromPrimary.sourceUsed).toBe('arweave');
    expect(openedFromPrimary.media['media/portrait_sokolov.jpg']).toEqual(portraitBytes);

    // 2. When Arweave fetch fails and 0G mirror succeeded, resolver falls back to 0G cleanly
    const { draft: draft2 } = await buildCyrillicDraft();
    const sealedWithMirror = await sealDraftToRegistry({
      draft: draft2,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
    });

    const outageArweave: ArweaveStorageAdapter = {
      isSandbox: true,
      uploadEncryptedRelic: arweave.uploadEncryptedRelic.bind(arweave),
      async fetchEncryptedRelic() {
        throw new Error('Arweave gateway temporarily unavailable');
      },
    };

    const openedFallback = await resolveAndOpenRelicById({
      relicId: sealedWithMirror.relicId,
      dekBase58: sealedWithMirror.dekBase58,
      adapters: { arweave: outageArweave },
    });
    expect(openedFallback.sourceUsed).toBe('0g');
    expect(openedFallback.manifest.core.full_name).toBe('Иван Петрович Соколов');
  });

  it('generates a valid A4 Family Relic Passport PDF with Cyrillic name, QR code, and Recovery Key', async () => {
    const { draft } = await buildCyrillicDraft();
    const sealed = await sealDraftToRegistry({
      draft,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
    });

    const qr = buildQrMatrix(sealed.familyPassUrl);
    expect(qr.size).toBeGreaterThan(20);
    expect(formatRecoveryKeyGroups(sealed.dekBase58)).toContain(' · ');

    const pdfBytes = await generatePassportPdf({
      fullName: 'Иван Петрович Соколов',
      datesDisplay: '14 мая 1941 — 3 ноября 2018',
      archiveNumber: '001',
      edition: 1,
      sealedAtIso: sealed.updatedDraft.sealedMeta!.sealedAtIso,
      familyPassUrl: sealed.familyPassUrl,
      dekBase58: sealed.dekBase58,
      contentHash: sealed.contentHash,
      primaryUri: sealed.primaryUri,
      mirrorUri: sealed.mirrorUri,
      networkLabel: 'Local Sandbox Registry',
    });

    expect(pdfBytes.byteLength).toBeGreaterThan(1500);
    const header = new TextDecoder().decode(pdfBytes.subarray(0, 5));
    expect(header).toBe('%PDF-');
  });

  it('validates Trusted Successor EVM addresses and rejects PII (emails/names)', () => {
    expect(validateOptionalSuccessorAddress('')).toBe(ZERO_ADDRESS);
    expect(validateOptionalSuccessorAddress('   ')).toBe(ZERO_ADDRESS);

    const validAddr = '0xAbCdEf1234567890aBcDeF1234567890AbCdEf12';
    expect(validateOptionalSuccessorAddress(validAddr)).toBe(validAddr);

    expect(() => validateOptionalSuccessorAddress('elena@example.org')).toThrow(
      /0x EVM address/,
    );
    expect(() => validateOptionalSuccessorAddress('Elena Sokolova')).toThrow(/0x EVM address/);
    expect(() => validateOptionalSuccessorAddress('0x1234')).toThrow(/0x EVM address/);
    expect(() => validateOptionalSuccessorAddress(LOCAL_SANDBOX_KEEPER_ADDRESS)).toThrow(
      /same as your Keeper address/,
    );
  });

  it('normalizes a dot-and-newline PDF passport key to unlock a sealed sandbox monument', async () => {
    const { draft } = await buildCyrillicDraft();
    const sealed = await sealDraftToRegistry({
      draft,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
    });

    const groups: string[] = [];
    for (let i = 0; i < sealed.dekBase58.length; i += 4) {
      groups.push(sealed.dekBase58.slice(i, i + 4));
    }
    const splitAt = Math.min(7, Math.max(1, groups.length - 1));
    const pdfCopiedKey = `${groups.slice(0, splitAt).join(' . ')} .\n${groups.slice(splitAt).join(' . ')}`;

    const normalized = normalizeRecoveryKeyInput(pdfCopiedKey);
    const opened = await resolveAndOpenRelicById({
      relicId: sealed.relicId,
      dekBase58: normalized,
    });
    expect(opened.manifest.core.full_name).toBe('Иван Петрович Соколов');
  });
});
