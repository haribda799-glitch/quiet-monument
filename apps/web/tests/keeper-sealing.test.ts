import { normalizeRecoveryKeyInput, parseDekFromFragment } from '@quiet-monument/crypto-core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  RelicRouteView,
  unlockRelicFromInput,
} from '../src/components/RelicRouteView.js';
import { shouldWarnBeforeLeavingSealedDesk } from '../src/components/SealingDesk.js';
import {
  LOCAL_SANDBOX_KEEPER_ADDRESS,
  LocalSandboxRegistryAdapter,
  ZERO_ADDRESS,
  validateOptionalSuccessorAddress,
} from '../src/services/chain.js';
import {
  createEmptyDraft,
  deleteDraft,
  exportDraftZipBytes,
  getDraft,
  importDraftFromZipBytes,
  listDrafts,
  restoreDraftFromOpenedRelic,
  saveDraft,
  type KeeperDraft,
} from '../src/services/draftStore.js';
import { resetSandboxMemoryStores } from '../src/services/idbStore.js';
import {
  buildQrMatrix,
  formatRecoveryKeyGroups,
  generatePassportPdf,
} from '../src/services/passportPdf.js';
import {
  clearSessionFamilyPassKey,
  getSessionFamilyPassKey,
  resolveAndOpenRelicById,
  restoreEditableDraftFromNetwork,
  sealDraftToRegistry,
} from '../src/services/sealingService.js';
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
    clearSessionFamilyPassKey();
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
    const successor = '0x1234567890AbcdEF1234567890aBcdef12345678';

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

  it('validates Trusted Successor EVM addresses with strict EIP-55 checksum and rejects PII, self, and registry address', () => {
    expect(validateOptionalSuccessorAddress('')).toBe(ZERO_ADDRESS);
    expect(validateOptionalSuccessorAddress('   ')).toBe(ZERO_ADDRESS);

    const checksummedAddr = '0xabCDEF1234567890ABcDEF1234567890aBCDeF12';
    expect(validateOptionalSuccessorAddress(checksummedAddr)).toBe(checksummedAddr);
    // Lowercase is accepted and normalized to EIP-55 checksum
    expect(validateOptionalSuccessorAddress(checksummedAddr.toLowerCase())).toBe(checksummedAddr);
    // Invalid mixed-case checksum MUST be rejected
    expect(() =>
      validateOptionalSuccessorAddress('0xAbCdEf1234567890aBcDeF1234567890AbCdEf12'),
    ).toThrow(/checksum/i);

    expect(() => validateOptionalSuccessorAddress('elena@example.org')).toThrow(
      /valid 0x address/i,
    );
    expect(() => validateOptionalSuccessorAddress('Elena Sokolova')).toThrow(/valid 0x address/i);
    expect(() => validateOptionalSuccessorAddress('0x1234')).toThrow(/valid 0x address/i);
    expect(() => validateOptionalSuccessorAddress(LOCAL_SANDBOX_KEEPER_ADDRESS)).toThrow(
      /same as your Keeper address/,
    );
    const registryAddr = '0x40F12D8EBE4Fd32F665Db316170E0D0e8C013B11' as const;
    expect(() =>
      validateOptionalSuccessorAddress(registryAddr, LOCAL_SANDBOX_KEEPER_ADDRESS, registryAddr),
    ).toThrow(/registry contract address/i);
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

  it('restores a decrypted on-chain relic into a full local editable draft bound to relicId/edition/sealedMeta', async () => {
    const { draft, portraitBytes, voiceBytes, photoBytes } = await buildCyrillicDraft();
    const successor = '0x1234567890AbcdEF1234567890aBcdef12345678';
    const sealed = await sealDraftToRegistry({
      draft,
      coGuardianInput: successor,
      origin: 'https://quietmonument.app',
    });

    // Simulate a fresh browser cache clear (IndexedDB draft shelf is empty).
    await deleteDraft(draft.id);
    expect(await listDrafts()).toHaveLength(0);

    // Format key like a printed/PDF passport copy.
    const groups: string[] = [];
    for (let i = 0; i < sealed.dekBase58.length; i += 4) {
      groups.push(sealed.dekBase58.slice(i, i + 4));
    }
    const pdfKey = groups.join(' . ');

    const { draft: restored } = await restoreEditableDraftFromNetwork({
      relicId: sealed.relicId,
      recoveryKeyInput: pdfKey,
    });

    expect(restored.fullName).toBe('Иван Петрович Соколов');
    expect(restored.birthDateDisplay).toBe('14 мая 1941');
    expect(restored.deathDateDisplay).toBe('3 ноября 2018');
    expect(restored.enableCalendarReminder).toBe(true);
    expect(restored.birthMmdd).toBe('05-14');
    expect(restored.deathMmdd).toBe('11-03');
    expect(restored.note).toBe('Умел слушать море и чинить любые часы.');
    expect(restored.portrait?.bytes).toEqual(portraitBytes);
    expect(restored.portrait?.mime).toBe('image/jpeg');
    expect(restored.voice?.bytes).toEqual(voiceBytes);
    expect(restored.voice?.mime).toBe('audio/webm');
    expect(restored.voice?.durationSec).toBe(34);
    expect(restored.voice?.transcript).toBe('Послушай утренний ветер над бухтой.');
    expect(restored.stories).toHaveLength(1);
    expect(restored.photos[0]?.bytes).toEqual(photoBytes);
    expect(restored.links).toHaveLength(1);

    expect(restored.sealedMeta).toMatchObject({
      relicId: sealed.relicId,
      edition: 1,
      status: 'ACTIVE',
      primaryUri: sealed.primaryUri,
      mirrorUri: sealed.mirrorUri,
      contentHash: sealed.contentHash,
      coGuardian: successor,
    });
    expect('dekBase58' in (restored.sealedMeta ?? {})).toBe(false);

    // Repeating restore with full Family Pass URL updates the same shelf entry idempotently.
    const { draft: restoredAgain, opened } = await restoreEditableDraftFromNetwork({
      relicId: sealed.relicId,
      recoveryKeyInput: sealed.familyPassUrl,
    });
    expect(restoredAgain.id).toBe(restored.id);
    expect(await listDrafts()).toHaveLength(1);

    // Editing and re-sealing the restored draft publishes Edition 2 on the same relicId.
    const ed2 = await sealDraftToRegistry({
      draft: { ...restoredAgain, note: 'Восстановлено и дополнено.' },
      coGuardianInput: successor,
      origin: 'https://quietmonument.app',
    });
    expect(ed2.relicId).toBe(sealed.relicId);
    expect(ed2.edition).toBe(2);

    // Direct restoreDraftFromOpenedRelic distinguishes local placeholder vs real 0g://0x... mirror status.
    const localMirrorRestored = await restoreDraftFromOpenedRelic({
      manifest: opened.manifest,
      media: opened.media,
      record: { ...opened.record, relicId: 91, mirrorUri: '0g://local-0123456789abcdef' },
    });
    expect(localMirrorRestored.sealedMeta?.mirrorStatus).toBe('not-synced');

    const realMirrorRestored = await restoreDraftFromOpenedRelic({
      manifest: opened.manifest,
      media: opened.media,
      record: { ...opened.record, relicId: 92, mirrorUri: `0g://0x${'ab'.repeat(32)}` },
    });
    expect(realMirrorRestored.sealedMeta?.mirrorStatus).toBe('synced');
  });

  it('renders calm key-first RelicRouteView unlock screen and unlocks via key-only input', async () => {
    const html = renderToStaticMarkup(createElement(RelicRouteView, { relicId: '7' }));

    expect(html).toContain('Enter your Family Pass key');
    expect(html).toContain(
      'Paste the Recovery Key from your printed passport or the full Family Pass link. Your key stays strictly on this device.',
    );
    expect(html).not.toContain('No key found in the URL fragment');
    expect(html).toContain('Opening an offline .relic.enc file instead?');
    expect(html).toContain('<details');

    const keyInputPos = html.indexOf('id="relic-family-pass-key"');
    const detailsPos = html.indexOf('<details');
    const fileInputPos = html.indexOf('type="file"');
    expect(keyInputPos).toBeGreaterThan(-1);
    expect(detailsPos).toBeGreaterThan(keyInputPos);
    expect(fileInputPos).toBeGreaterThan(detailsPos);

    // Key-only unlock without a local .relic.enc file fetches and decrypts directly.
    const { draft, portraitBytes } = await buildCyrillicDraft();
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
    const groupedKey = `${groups.slice(0, splitAt).join(' . ')} .\n${groups.slice(splitAt).join(' . ')}`;

    const unlockedFromKey = await unlockRelicFromInput({
      relicId: String(sealed.relicId),
      keyInput: groupedKey,
      selectedFile: null,
    });
    expect(unlockedFromKey.manifest.core.full_name).toBe('Иван Петрович Соколов');
    expect(unlockedFromKey.media['media/portrait_sokolov.jpg']).toEqual(portraitBytes);
    expect(unlockedFromKey.deed.loadedFrom).toBe('primary');

    const unlockedFromUrl = await unlockRelicFromInput({
      relicId: String(sealed.relicId),
      keyInput: sealed.familyPassUrl,
    });
    expect(unlockedFromUrl.manifest.core.full_name).toBe('Иван Петрович Соколов');
  });

  it('reuses the Edition 1 Family Pass Key for Edition 2 with fresh IV/contentHash and guards unsaved new passports', async () => {
    const { draft } = await buildCyrillicDraft();

    // 1. Seal Edition 1 -> generates brand-new key, keeps it in volatile RAM only (never IndexedDB).
    const ed1 = await sealDraftToRegistry({
      draft,
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
    });
    expect(ed1.edition).toBe(1);
    expect(ed1.isNewKey).toBe(true);
    expect(getSessionFamilyPassKey(draft.id)).toBe(ed1.dekBase58);
    expect('dekBase58' in ((await getDraft(draft.id))?.sealedMeta ?? {})).toBe(false);

    // Unsaved passport guard triggers for newly generated key until saved/copied.
    expect(
      shouldWarnBeforeLeavingSealedDesk({ sealedResult: ed1, hasSavedPassportOrKey: false }),
    ).toBe(true);
    expect(
      shouldWarnBeforeLeavingSealedDesk({ sealedResult: ed1, hasSavedPassportOrKey: true }),
    ).toBe(false);

    // 2. Seal Edition 2 passing a PDF-formatted copy of Edition 1's key.
    const groups: string[] = [];
    for (let i = 0; i < ed1.dekBase58.length; i += 4) {
      groups.push(ed1.dekBase58.slice(i, i + 4));
    }
    const splitAt = Math.min(7, Math.max(1, groups.length - 1));
    const pdfCopiedEd1Key = `${groups.slice(0, splitAt).join(' . ')} .\n${groups.slice(splitAt).join(' . ')}`;

    const ed2 = await sealDraftToRegistry({
      draft: { ...ed1.updatedDraft, note: 'Второе издание с тем же ключом.' },
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
      existingDek: pdfCopiedEd1Key,
    });
    expect(ed2.relicId).toBe(ed1.relicId);
    expect(ed2.edition).toBe(2);
    expect(ed2.isNewKey).toBe(false);
    expect(ed2.dekBase58).toBe(ed1.dekBase58);
    expect(ed2.familyPassUrl).toBe(ed1.familyPassUrl);
    expect(ed2.contentHash).not.toBe(ed1.contentHash);
    expect(ed2.encrypted.subarray(5, 17)).not.toEqual(ed1.encrypted.subarray(5, 17));
    expect(
      shouldWarnBeforeLeavingSealedDesk({ sealedResult: ed2, hasSavedPassportOrKey: false }),
    ).toBe(false);

    // Exact Edition 1 Family Pass Key opens Edition 2 cleanly.
    const openedEd2 = await resolveAndOpenRelicById({
      relicId: ed1.relicId,
      dekBase58: ed1.dekBase58,
    });
    expect(openedEd2.manifest.relic_meta.edition).toBe(2);
    expect(openedEd2.manifest.core.note).toBe('Второе издание с тем же ключом.');

    // 3. After clearing volatile RAM + deleting local draft, restoring repopulates RAM only.
    clearSessionFamilyPassKey();
    await deleteDraft(draft.id);
    expect(getSessionFamilyPassKey(draft.id)).toBeNull();

    const { draft: restored } = await restoreEditableDraftFromNetwork({
      relicId: ed1.relicId,
      recoveryKeyInput: pdfCopiedEd1Key,
    });
    expect(getSessionFamilyPassKey(restored.id)).toBe(ed1.dekBase58);
    expect('dekBase58' in ((await getDraft(restored.id))?.sealedMeta ?? {})).toBe(false);

    // 4. Explicit rotation (omitting existingDek) mints a brand-new key and re-enables guard.
    const ed3 = await sealDraftToRegistry({
      draft: { ...restored, note: 'Третье издание с новым ключом.' },
      coGuardianInput: '',
      origin: 'https://quietmonument.app',
    });
    expect(ed3.edition).toBe(3);
    expect(ed3.isNewKey).toBe(true);
    expect(ed3.dekBase58).not.toBe(ed1.dekBase58);
    expect(
      shouldWarnBeforeLeavingSealedDesk({ sealedResult: ed3, hasSavedPassportOrKey: false }),
    ).toBe(true);
  });
});
