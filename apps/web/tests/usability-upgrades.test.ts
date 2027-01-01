import {
  ManifestValidationError,
  generateDek,
  sealRelic,
  type RelicManifest,
} from '@quiet-monument/crypto-core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArchivalDrawer } from '../src/components/ArchivalDrawer.js';
import { MonumentView } from '../src/components/MonumentView.js';
import {
  RecoveryKeyQrScanner,
  ScanQrButton,
  decodeQrFromImageData,
  describeCameraError,
  stopMediaStreamTracks,
} from '../src/components/RecoveryKeyQrScanner.js';
import { RelicRouteView, unlockRelicFromInput } from '../src/components/RelicRouteView.js';
import { FamilyPassKeyContinuitySection } from '../src/components/SealingDesk.js';
import { ShareFamilyPassAction } from '../src/components/ShareFamilyPassAction.js';
import {
  EXAMPLE_MEDIA_URLS,
  EXAMPLE_OWNERSHIP_DEED,
  EXAMPLE_RELIC_MANIFEST,
} from '../src/data/exampleRelic.js';
import {
  clampStructuredMonthDay,
  generateRemembranceIcs,
  getMaxDaysInMonth,
  hasRemembranceDates,
  normalizeValidMmDd,
  suggestMonthDayFromText,
  validateStructuredMonthDay,
} from '../src/services/calendarIcs.js';
import { createEmptyDraft, draftToArchiveInput } from '../src/services/draftStore.js';
import {
  extractRecoveryKeyInput,
  stripInvisibleKeyChars,
} from '../src/services/fragmentKey.js';
import {
  buildQrMatrix,
  formatRecoveryKeyGroups,
} from '../src/services/passportFormat.js';
import {
  buildFamilyPassShareUrls,
  shareFamilyPass,
  stripKeyFragmentFromUrl,
  type SharePayload,
} from '../src/services/shareFamilyPass.js';

function rasterizeQrMatrixToRgba(
  matrix: { size: number; rows: boolean[][] },
  scale = 4,
  quietModules = 4,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const totalModules = matrix.size + quietModules * 2;
  const width = totalModules * scale;
  const height = totalModules * scale;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255); // White background

  for (let r = 0; r < matrix.size; r += 1) {
    const row = matrix.rows[r] ?? [];
    for (let c = 0; c < matrix.size; c += 1) {
      if (!row[c]) {
        continue;
      }
      const startY = (r + quietModules) * scale;
      const startX = (c + quietModules) * scale;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const idx = ((startY + dy) * width + (startX + dx)) * 4;
          rgba[idx] = 0;
          rgba[idx + 1] = 0;
          rgba[idx + 2] = 0;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  return { rgba, width, height };
}

describe('@quiet-monument/web Independent .ics Dates, Smart #k= Extraction & Local QR Scanner', () => {
  it('pre-fills unambiguous English, Russian, DD.MM.YYYY, and YYYY-MM-DD dates while returning null on unknown/year-only strings', () => {
    // Russian genitive, nominative, prepositional, and abbreviated forms
    expect(suggestMonthDayFromText('18 октября 1936')).toEqual({
      month: '10',
      day: '18',
      mmdd: '10-18',
    });
    expect(suggestMonthDayFromText('25 января 2025')).toEqual({
      month: '01',
      day: '25',
      mmdd: '01-25',
    });
    expect(suggestMonthDayFromText('3 май 1945')).toEqual({
      month: '05',
      day: '03',
      mmdd: '05-03',
    });
    expect(suggestMonthDayFromText('9 фев. 1960 г.')).toEqual({
      month: '02',
      day: '09',
      mmdd: '02-09',
    });
    expect(suggestMonthDayFromText('14-го ноября 1978')).toEqual({
      month: '11',
      day: '14',
      mmdd: '11-14',
    });

    // English full and abbreviated forms (both Month-Day and Day-Month orders)
    expect(suggestMonthDayFromText('May 14, 1941')).toEqual({
      month: '05',
      day: '14',
      mmdd: '05-14',
    });
    expect(suggestMonthDayFromText('14 May 1941')).toEqual({
      month: '05',
      day: '14',
      mmdd: '05-14',
    });
    expect(suggestMonthDayFromText('Nov 3, 2018')).toEqual({
      month: '11',
      day: '03',
      mmdd: '11-03',
    });
    expect(suggestMonthDayFromText('29th February 1980')).toEqual({
      month: '02',
      day: '29',
      mmdd: '02-29',
    });

    // Dotted DD.MM.YYYY and ISO YYYY-MM-DD
    expect(suggestMonthDayFromText('18.10.1936')).toEqual({
      month: '10',
      day: '18',
      mmdd: '10-18',
    });
    expect(suggestMonthDayFromText('03.11.2018 г.')).toEqual({
      month: '11',
      day: '03',
      mmdd: '11-03',
    });
    expect(suggestMonthDayFromText('1936-10-18')).toEqual({
      month: '10',
      day: '18',
      mmdd: '10-18',
    });

    // Partial, year-only, seasonal, month+year-only, invalid calendar day, or ambiguous slash dates -> null
    expect(suggestMonthDayFromText('')).toBeNull();
    expect(suggestMonthDayFromText('1936')).toBeNull();
    expect(suggestMonthDayFromText('весна 1942')).toBeNull();
    expect(suggestMonthDayFromText('Spring 1942')).toBeNull();
    expect(suggestMonthDayFromText('May 1941')).toBeNull();
    expect(suggestMonthDayFromText('октябрь 1936')).toBeNull();
    expect(suggestMonthDayFromText('05/06/1941')).toBeNull();
    expect(suggestMonthDayFromText('Feb 30, 1940')).toBeNull();
    expect(suggestMonthDayFromText('31 апреля 1950')).toBeNull();
  });

  it('enforces month-aware max days (clamping/rejecting Feb 30 & Apr 31 while allowing Feb 29 and independent blank slots)', () => {
    expect(getMaxDaysInMonth('02')).toBe(29);
    expect(getMaxDaysInMonth('04')).toBe(30);
    expect(getMaxDaysInMonth('09')).toBe(30);
    expect(getMaxDaysInMonth('11')).toBe(30);
    expect(getMaxDaysInMonth('01')).toBe(31);
    expect(getMaxDaysInMonth('')).toBe(31);

    // Clamping invalid days against month limit
    expect(clampStructuredMonthDay('02', '30')).toEqual({
      month: '02',
      day: '29',
      clamped: true,
      maxDay: 29,
    });
    expect(clampStructuredMonthDay('04', '31')).toEqual({
      month: '04',
      day: '30',
      clamped: true,
      maxDay: 30,
    });
    expect(clampStructuredMonthDay('02', '29')).toEqual({
      month: '02',
      day: '29',
      clamped: false,
      maxDay: 29,
    });
    expect(clampStructuredMonthDay('05', '00')).toEqual({
      month: '05',
      day: '01',
      clamped: true,
      maxDay: 31,
    });

    // Validation & canonical MM-DD normalization
    expect(validateStructuredMonthDay('', '')).toEqual({ status: 'empty' });
    expect(validateStructuredMonthDay('05', '').status).toBe('incomplete');
    expect(validateStructuredMonthDay('', '14').status).toBe('incomplete');
    expect(validateStructuredMonthDay('02', '30').status).toBe('invalid');
    expect(validateStructuredMonthDay('04', '31').status).toBe('invalid');
    expect(validateStructuredMonthDay('02', '29')).toEqual({
      status: 'valid',
      month: '02',
      day: '29',
      mmdd: '02-29',
    });
    expect(validateStructuredMonthDay('5', '7')).toEqual({
      status: 'valid',
      month: '05',
      day: '07',
      mmdd: '05-07',
    });

    expect(normalizeValidMmDd('02-29')).toBe('02-29');
    expect(normalizeValidMmDd('05-7')).toBe('05-07');
    expect(normalizeValidMmDd('02-30')).toBeNull();
    expect(normalizeValidMmDd('04-31')).toBeNull();
    expect(normalizeValidMmDd('05-')).toBeNull();
    expect(normalizeValidMmDd('')).toBeNull();

    // draftToArchiveInput supports 0, 1 (birth-only or passing-only), or 2 dates independently
    const baseDraft = {
      ...createEmptyDraft(),
      fullName: 'Анна Сергеевна Волкова',
      birthDateDisplay: 'весна 1938',
      deathDateDisplay: '3 ноября 2021',
      enableCalendarReminder: true,
      portrait: {
        filename: 'portrait.jpg',
        path: 'media/portrait.jpg',
        mime: 'image/jpeg',
        bytes: new Uint8Array([1, 2, 3]),
      },
    };

    const zeroDates = draftToArchiveInput({ ...baseDraft, birthMmdd: '', deathMmdd: '' });
    expect(zeroDates.manifest.core.birth_mmdd).toBeUndefined();
    expect(zeroDates.manifest.core.death_mmdd).toBeUndefined();

    const passingOnly = draftToArchiveInput({ ...baseDraft, birthMmdd: '', deathMmdd: '11-3' });
    expect(passingOnly.manifest.core.birth_mmdd).toBeUndefined();
    expect(passingOnly.manifest.core.death_mmdd).toBe('11-03');

    const birthOnly = draftToArchiveInput({ ...baseDraft, birthMmdd: '02-29', deathMmdd: '' });
    expect(birthOnly.manifest.core.birth_mmdd).toBe('02-29');
    expect(birthOnly.manifest.core.death_mmdd).toBeUndefined();

    expect(() =>
      draftToArchiveInput({ ...baseDraft, birthMmdd: '02-30', deathMmdd: '' }),
    ).toThrow(ManifestValidationError);
    expect(() =>
      draftToArchiveInput({ ...baseDraft, birthMmdd: '05-', deathMmdd: '' }),
    ).toThrow(ManifestValidationError);
  });

  it('generates .ics cleanly with 0, 1 (birth-only or passing-only), or 2 valid dates and hides drawer action when empty', () => {
    const refDate = new Date('2026-01-15T12:00:00Z');
    const makeManifest = (birth_mmdd?: string, death_mmdd?: string): RelicManifest => ({
      ...EXAMPLE_RELIC_MANIFEST,
      core: {
        ...EXAMPLE_RELIC_MANIFEST.core,
        birth_date_display: 'весна 1938',
        death_date_display: '1999',
        birth_mmdd,
        death_mmdd,
      },
    });

    // 0 valid dates (including malformed '02-30' or '05-') -> null ICS & hidden drawer button
    const noneManifest = makeManifest(undefined, undefined);
    expect(hasRemembranceDates(noneManifest.core)).toBe(false);
    expect(generateRemembranceIcs(noneManifest, { referenceDate: refDate })).toBeNull();

    const malformedManifest = makeManifest('02-30', '05-');
    expect(hasRemembranceDates(malformedManifest.core)).toBe(false);
    expect(generateRemembranceIcs(malformedManifest, { referenceDate: refDate })).toBeNull();

    const drawerWithoutDatesHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'deed',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: noneManifest,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'no-ics-1',
      }),
    );
    expect(drawerWithoutDatesHtml).not.toContain('Save Remembrance Dates (.ics)');

    // 1 valid date (birth-only) -> 1 VEVENT + drawer button shown
    const birthOnlyManifest = makeManifest('05-14', undefined);
    expect(hasRemembranceDates(birthOnlyManifest.core)).toBe(true);
    const birthIcs = generateRemembranceIcs(birthOnlyManifest, { referenceDate: refDate });
    expect(birthIcs).not.toBeNull();
    expect(birthIcs!.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(birthIcs!).toContain('RRULE:FREQ=YEARLY');
    expect(birthIcs!).toContain('DTSTART;VALUE=DATE:20260514');

    // 1 valid date (passing-only) -> 1 VEVENT
    const passingOnlyManifest = makeManifest(undefined, '11-03');
    expect(hasRemembranceDates(passingOnlyManifest.core)).toBe(true);
    const passingIcs = generateRemembranceIcs(passingOnlyManifest, { referenceDate: refDate });
    expect(passingIcs).not.toBeNull();
    expect(passingIcs!.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(passingIcs!).toContain('DTSTART;VALUE=DATE:20261103');

    const drawerWithOneDateHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'deed',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: passingOnlyManifest,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'one-ics-1',
      }),
    );
    expect(drawerWithOneDateHtml).toContain('Save Remembrance Dates (.ics)');

    // 2 valid dates -> 2 VEVENTs
    const bothManifest = makeManifest('05-14', '11-03');
    const bothIcs = generateRemembranceIcs(bothManifest, { referenceDate: refDate });
    expect(bothIcs).not.toBeNull();
    expect(bothIcs!.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  it('extracts #k= keys across localhost, GitHub Pages subpaths, Arweave URLs, fragments, and zero-width paste', async () => {
    const { base58 } = generateDek();

    // Full localhost URL
    expect(extractRecoveryKeyInput(`http://localhost:5173/r/1#k=${base58}`)).toEqual({
      key: base58,
      extractedFromUrl: true,
      relicId: '1',
    });

    // GitHub Pages subpath URL wrapped in Telegram/WhatsApp zero-width characters
    expect(
      extractRecoveryKeyInput(
        `\u200B  https://haribda799-glitch.github.io/quiet-monument/r/42#k=${base58}\uFEFF `,
      ),
    ).toEqual({
      key: base58,
      extractedFromUrl: true,
      relicId: '42',
    });

    // Arweave gateway URL
    expect(
      extractRecoveryKeyInput(`https://arweave.net/6zI2mmx4EYv5SG9Hxv1vW/r/7#k=${base58}`),
    ).toEqual({
      key: base58,
      extractedFromUrl: true,
      relicId: '7',
    });

    // Bare #k=... and k=... fragment strings
    expect(extractRecoveryKeyInput(`#k=${base58}`)).toEqual({
      key: base58,
      extractedFromUrl: true,
    });
    expect(extractRecoveryKeyInput(`k=${base58}`)).toEqual({
      key: base58,
      extractedFromUrl: true,
    });

    // Security: ?k= query URLs are NEVER extracted as fragment keys
    const queryUrl = `https://example.org/r/1?k=${base58}`;
    expect(extractRecoveryKeyInput(queryUrl)).toEqual({
      key: queryUrl,
      extractedFromUrl: false,
    });

    // Raw & grouped keys remain untouched except surrounding whitespace & zero-width stripping
    const grouped = formatRecoveryKeyGroups(base58);
    expect(stripInvisibleKeyChars(`\u200E${grouped}\u200B`)).toBe(grouped);
    expect(extractRecoveryKeyInput(`  \u200B${grouped}\uFEFF  `)).toEqual({
      key: grouped,
      extractedFromUrl: false,
    });

    // End-to-end offline unlock using a pasted subpath Family Pass URL with zero-width chars
    const sealed = await sealRelic({
      manifest: {
        relic_meta: {
          edition: 1,
          created_at_iso: '2026-01-01T00:00:00.000Z',
          language: 'ru',
        },
        core: {
          full_name: 'Иван Петрович Соколов',
          birth_date_display: '1936',
          death_date_display: '2018',
          portrait: {
            original_path: 'media/portrait.jpg',
            mime: 'image/jpeg',
          },
        },
      },
      media: {
        'media/portrait.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      },
    });

    const unlocked = await unlockRelicFromInput({
      relicId: '1',
      keyInput: `\u200Bhttps://haribda799-glitch.github.io/quiet-monument/r/1#k=${sealed.dekBase58}\uFEFF`,
      selectedFile: { name: 'monument-001.relic.enc', bytes: sealed.encrypted },
    });
    expect(unlocked.manifest.core.full_name).toBe('Иван Петрович Соколов');
  });

  it('renders Scan QR controls, stops camera MediaStream tracks deterministically, and decodes real Family Pass QR matrices locally via lazy jsqr', async () => {
    // 1. Scan QR button paired on guest unlock view & Edition 2+ continuity card
    const btnHtml = renderToStaticMarkup(createElement(ScanQrButton, { onClick: () => {} }));
    expect(btnHtml).toContain('Scan QR');
    expect(btnHtml).toContain('min-h-[44px]');
    expect(btnHtml).toContain('rounded-[10px]');

    const guestGateHtml = renderToStaticMarkup(
      createElement(RelicRouteView, { relicId: '5' }),
    );
    expect(guestGateHtml).toContain('Scan QR');

    const continuityHtml = renderToStaticMarkup(
      createElement(FamilyPassKeyContinuitySection, {
        nextEdition: 2,
        inMemoryKey: null,
        existingKeyInput: '',
        existingKeyError: null,
        rotateKeyOptIn: false,
        onExistingKeyChange: () => {},
        onToggleRotateKey: () => {},
      }),
    );
    expect(continuityHtml).toContain('Scan QR');

    // 2. Open RecoveryKeyQrScanner renders responsive dialog + gallery/screenshot file picker fallback
    const scannerHtml = renderToStaticMarkup(
      createElement(RecoveryKeyQrScanner, {
        open: true,
        onClose: () => {},
        onDetected: () => {},
      }),
    );
    expect(scannerHtml).toContain('Scan Passport QR Code');
    expect(scannerHtml).toContain('Choose QR photo or screenshot');
    expect(scannerHtml).toContain('accept="image/*"');
    expect(scannerHtml).toContain('md:max-w-[460px]');

    // 3. Deterministic MediaStream track cleanup & calm camera error messages
    let stoppedA = 0;
    let stoppedB = 0;
    stopMediaStreamTracks({
      getTracks: () => [
        {
          stop: () => {
            stoppedA += 1;
          },
        },
        {
          stop: () => {
            stoppedB += 1;
            throw new Error('Already stopped');
          },
        },
      ],
    });
    expect(stoppedA).toBe(1);
    expect(stoppedB).toBe(1);
    expect(() => stopMediaStreamTracks(null)).not.toThrow();

    expect(describeCameraError({ name: 'NotAllowedError' })).toContain(
      'Camera permission was declined',
    );
    expect(describeCameraError({ name: 'NotFoundError' })).toContain('No camera was detected');
    expect(describeCameraError({ name: 'NotReadableError' })).toContain('currently in use');

    // 4. End-to-end local QR encode (Passport QR matrix) -> RGBA pixels -> lazy jsqr decode -> #k= key extraction
    const { base58 } = generateDek();
    const familyPassUrl = `https://haribda799-glitch.github.io/quiet-monument/r/9#k=${base58}`;
    const matrix = buildQrMatrix(familyPassUrl);
    const { rgba, width, height } = rasterizeQrMatrixToRgba(matrix);

    const decodedText = await decodeQrFromImageData(rgba, width, height);
    expect(decodedText).toBe(familyPassUrl);

    const extracted = extractRecoveryKeyInput(decodedText!);
    expect(extracted).toEqual({
      key: base58,
      extractedFromUrl: true,
      relicId: '9',
    });
  });

  it('shares Family Pass via Web Share API, handles AbortError, falls back to clipboard on desktop, and strips #k= for split-channel sharing', async () => {
    const { base58 } = generateDek();
    const { fullUrl, linkWithoutKey } = buildFamilyPassShareUrls({
      relicId: 7,
      dekBase58: base58,
      baseOriginUrl: 'https://haribda799-glitch.github.io/quiet-monument',
    });
    expect(fullUrl).toBe(
      `https://haribda799-glitch.github.io/quiet-monument/r/7#k=${base58}`,
    );
    expect(linkWithoutKey).toBe('https://haribda799-glitch.github.io/quiet-monument/r/7');
    expect(stripKeyFragmentFromUrl(fullUrl)).toBe(linkWithoutKey);

    // 1. Mobile / Web Share API available -> calls navigator.share with title, text, and full URL
    const shareCalls: SharePayload[] = [];
    const clipboardCalls: string[] = [];
    const shareOk = await shareFamilyPass({
      fullName: 'Arthur Mercer',
      fullUrl,
      includeKey: true,
      navigator: {
        share: async (payload) => {
          shareCalls.push(payload);
        },
        clipboard: {
          writeText: async (text) => {
            clipboardCalls.push(text);
          },
        },
      },
    });
    expect(shareOk).toEqual({ outcome: 'shared', sharedUrl: fullUrl });
    expect(shareCalls).toEqual([
      {
        title: 'Arthur Mercer — Quiet Monument',
        text: 'Private family memorial for Arthur Mercer',
        url: fullUrl,
      },
    ]);
    expect(clipboardCalls).toHaveLength(0);

    // 2. User cancels native share sheet (AbortError) -> silently returns 'cancelled' without clipboard fallback
    const abortErr = Object.assign(new Error('Share canceled'), { name: 'AbortError' });
    const cancelled = await shareFamilyPass({
      fullName: 'Arthur Mercer',
      fullUrl,
      includeKey: true,
      navigator: {
        share: async () => {
          throw abortErr;
        },
        clipboard: {
          writeText: async (text) => {
            clipboardCalls.push(text);
          },
        },
      },
    });
    expect(cancelled).toEqual({ outcome: 'cancelled', sharedUrl: fullUrl });
    expect(clipboardCalls).toHaveLength(0);

    // 3. Desktop (no navigator.share) -> falls back to clipboard copy
    const desktopCopied = await shareFamilyPass({
      fullName: 'Arthur Mercer',
      fullUrl,
      includeKey: true,
      navigator: {
        clipboard: {
          writeText: async (text) => {
            clipboardCalls.push(text);
          },
        },
      },
    });
    expect(desktopCopied).toEqual({ outcome: 'copied', sharedUrl: fullUrl });
    expect(clipboardCalls).toEqual([fullUrl]);

    // 4. Split-channel "Share link without key" strips #k= from shared/copied URL
    const withoutKeyCalls: SharePayload[] = [];
    const withoutKeyShare = await shareFamilyPass({
      fullName: 'Arthur Mercer',
      fullUrl,
      includeKey: false,
      navigator: {
        share: async (payload) => {
          withoutKeyCalls.push(payload);
        },
      },
    });
    expect(withoutKeyShare).toEqual({ outcome: 'shared', sharedUrl: linkWithoutKey });
    expect(withoutKeyCalls[0]?.url).toBe(linkWithoutKey);
    expect(withoutKeyCalls[0]?.url).not.toContain('#k=');

    // 5. UI rendering: ShareFamilyPassAction + ArchivalDrawer Ownership Deed live vs example
    const actionHtml = renderToStaticMarkup(
      createElement(ShareFamilyPassAction, {
        fullName: 'Arthur Mercer',
        familyPassUrl: fullUrl,
        variant: 'card',
      }),
    );
    expect(actionHtml).toContain('Share Family Pass');
    expect(actionHtml).toContain('Share link without key');
    expect(actionHtml).toContain('Send the key separately for extra privacy');

    const liveDeedHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'deed',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: '7',
        familyPassUrl: fullUrl,
      }),
    );
    expect(liveDeedHtml).toContain('Share Family Pass');
    expect(liveDeedHtml).toContain('Share link without key');

    const exampleDeedHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'deed',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'example-001',
      }),
    );
    expect(exampleDeedHtml).not.toContain('Share Family Pass');
  });

  it('overhauls /example showcase with Arthur Mercer, Clara Mercer, non-SVG photographs, illustrative link handling, and ← Back to Home', () => {
    expect(EXAMPLE_RELIC_MANIFEST.core.full_name).toBe('Arthur Mercer');
    expect(EXAMPLE_RELIC_MANIFEST.core.birth_date_display).toBe('1941');
    expect(EXAMPLE_RELIC_MANIFEST.core.death_date_display).toBe('2018');
    expect(EXAMPLE_RELIC_MANIFEST.core.note).toBe(
      'He knew how to listen to the sea and fix any watch.',
    );
    expect(EXAMPLE_OWNERSHIP_DEED.keeperDisplay).toBe('Clara Mercer');

    // No legacy Russian example names anywhere in the example fixture or deed
    const fixtureJson = JSON.stringify({
      manifest: EXAMPLE_RELIC_MANIFEST,
      deed: EXAMPLE_OWNERSHIP_DEED,
      mediaKeys: Object.keys(EXAMPLE_MEDIA_URLS),
    });
    expect(fixtureJson).not.toMatch(/Ivan|Sokolov|Elena/i);

    // Real photographic JPEG assets instead of inline cartoon SVGs
    const portraitUrl = EXAMPLE_MEDIA_URLS[EXAMPLE_RELIC_MANIFEST.core.portrait.original_path];
    expect(portraitUrl).toBeDefined();
    expect(portraitUrl).not.toContain('data:image/svg+xml');
    expect(EXAMPLE_RELIC_MANIFEST.core.portrait.mime).toBe('image/jpeg');

    for (const photo of EXAMPLE_RELIC_MANIFEST.photos ?? []) {
      const url = EXAMPLE_MEDIA_URLS[photo.original_path];
      expect(url).toBeDefined();
      expect(url).not.toContain('data:image/svg+xml');
      expect(photo.mime).toBe('image/jpeg');
    }

    // Example MonumentView renders Arthur Mercer + calm ghost ← Back to Home link
    const exampleMonumentHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'example-001',
        backLink: { label: '← Back to Home', ariaLabel: 'Back to Home', to: '/' },
      }),
    );
    expect(exampleMonumentHtml).toContain('Arthur Mercer');
    expect(exampleMonumentHtml).toContain('← Back to Home');
    expect(exampleMonumentHtml).toContain('aria-label="Back to Home"');
    expect(exampleMonumentHtml).toContain('text-[#6E655B]');
    expect(exampleMonumentHtml).toContain('hover:text-[#2A2621]');
    expect(exampleMonumentHtml).not.toContain('data:image/svg+xml');

    // Ownership Deed tab shows KEEPER: CLARA MERCER and Links tab labels .example cleanly without a broken <a>
    const deedHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'deed',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'example-001',
      }),
    );
    expect(deedHtml).toContain('KEEPER: CLARA MERCER');

    const linksHtml = renderToStaticMarkup(
      createElement(ArchivalDrawer, {
        open: true,
        activeTab: 'links',
        onSelectTab: () => {},
        onClose: () => {},
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'example-001',
      }),
    );
    expect(linksHtml).toContain('Family Maritime &amp; Horology Collection Notes');
    expect(linksHtml).toContain('https://quietmonument.example/collection/mercer-notes');
    expect(linksHtml).toContain('Illustrative example');
    expect(linksHtml).not.toContain('href="https://quietmonument.example/collection/mercer-notes"');
  });
});
