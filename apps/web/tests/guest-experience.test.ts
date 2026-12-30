import {
  buildFamilyPassUrl,
  generateDek,
  validateManifest,
  type RelicCore,
} from '@quiet-monument/crypto-core';
import { describe, expect, it } from 'vitest';
import { computeBotanicalBloomState } from '../src/components/RemembranceRitual.js';
import { EXAMPLE_RELIC_MANIFEST } from '../src/data/exampleRelic.js';
import {
  getAppBaseOriginUrl,
  matchAppRoute,
  normalizeBasePath,
  resolveAppHref,
} from '../src/router.js';
import { generateRemembranceIcs, hasRemembranceDates } from '../src/services/calendarIcs.js';
import { getVisibleDrawerTabs } from '../src/services/drawerTabs.js';
import { extractFamilyPassKey } from '../src/services/fragmentKey.js';
import {
  WARMTH_TTL_MS,
  getWarmthStorageKey,
  readWarmthState,
  recordWarmthLit,
} from '../src/services/remembranceStorage.js';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

describe('@quiet-monument/web Guest Experience', () => {
  it('generates valid RFC 5545 yearly ICS with Cyrillic name preservation and handles missing dates', () => {
    const ics = generateRemembranceIcs(
      {
        relic_meta: { edition: 1, created_at_iso: '2026-05-14T00:00:00.000Z', language: 'ru' },
        core: {
          full_name: 'Иван Петрович Соколов; старший, моряк',
          birth_date_display: '14 мая 1941',
          death_date_display: '3 ноября 2018',
          birth_mmdd: '05-14',
          death_mmdd: '11-03',
          portrait: {
            original_path: 'media/portrait.jpg',
            mime: 'image/jpeg',
            sha256: 'a'.repeat(64),
          },
        },
      },
      { referenceDate: new Date('2026-01-15T12:00:00Z'), relicId: '42' },
    );

    expect(ics).not.toBeNull();
    expect(ics!).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics!).toContain('VERSION:2.0\r\n');
    expect(ics!).toContain('RRULE:FREQ=YEARLY\r\n');
    expect(ics!).toContain('DTSTART;VALUE=DATE:20260514\r\n');
    expect(ics!).toContain('DTEND;VALUE=DATE:20260515\r\n');
    expect(ics!).toContain('DTSTART;VALUE=DATE:20261103\r\n');
    expect(ics!).toContain('DTEND;VALUE=DATE:20261104\r\n');

    // Unfold RFC 5545 lines to verify Cyrillic text and escaping survived line folding intact
    const unfolded = ics!.replace(/\r\n /g, '');
    expect(unfolded).toContain('Иван Петрович Соколов\\; старший\\, моряк');
    expect(unfolded).toContain('Birthday Remembrance — Иван Петрович Соколов\\; старший\\, моряк');
    expect(unfolded).toContain('Anniversary Remembrance — Иван Петрович Соколов\\; старший\\, моряк');
    expect(ics!.endsWith('END:VCALENDAR\r\n')).toBe(true);

    // Leap day 02-29 anchors to a leap year
    const leapIcs = generateRemembranceIcs(
      {
        relic_meta: { edition: 1, created_at_iso: '2026-01-01T00:00:00.000Z', language: 'en' },
        core: {
          full_name: 'Leap Day Honoree',
          birth_date_display: '1980',
          death_date_display: '2020',
          birth_mmdd: '02-29',
          portrait: {
            original_path: 'media/portrait.jpg',
            mime: 'image/jpeg',
            sha256: 'a'.repeat(64),
          },
        },
      },
      { referenceDate: new Date('2026-01-15T00:00:00Z') },
    );
    expect(leapIcs).toContain('DTSTART;VALUE=DATE:20280229\r\n');
    expect(leapIcs).toContain('DTEND;VALUE=DATE:20280301\r\n');

    // Missing both birth_mmdd and death_mmdd returns null
    const emptyCore: RelicCore = {
      full_name: 'No Calendar Dates',
      birth_date_display: '1941',
      death_date_display: '2018',
      portrait: {
        original_path: 'media/portrait.jpg',
        mime: 'image/jpeg',
        sha256: 'a'.repeat(64),
      },
    };
    expect(hasRemembranceDates(emptyCore)).toBe(false);
    expect(
      generateRemembranceIcs({
        relic_meta: { edition: 1, created_at_iso: '2026-01-01T00:00:00.000Z', language: 'en' },
        core: emptyCore,
      }),
    ).toBeNull();
  });

  it('persists RemembranceRitual warmth for 24 hours per relicKey and expires after 24h', () => {
    const storage = createMemoryStorage();
    const baseTime = 1_700_000_000_000;

    expect(getWarmthStorageKey('relic-001')).toBe('qm_warmth_relic-001');
    expect(readWarmthState('relic-001', baseTime, storage)).toBe(false);

    recordWarmthLit('relic-001', baseTime, storage);
    expect(readWarmthState('relic-001', baseTime + 60_000, storage)).toBe(true);
    expect(readWarmthState('relic-001', baseTime + WARMTH_TTL_MS - 1, storage)).toBe(true);
    expect(readWarmthState('relic-002', baseTime + 60_000, storage)).toBe(false);

    // Exactly at 24h TTL -> expired and cleaned up
    expect(readWarmthState('relic-001', baseTime + WARMTH_TTL_MS, storage)).toBe(false);
    expect(storage.getItem('qm_warmth_relic-001')).toBeNull();
  });

  it('hides empty optional drawer tabs while always keeping Ownership Deed visible', () => {
    const allTabs = getVisibleDrawerTabs(EXAMPLE_RELIC_MANIFEST);
    expect(allTabs.map((t) => t.id)).toEqual(['stories', 'photos', 'links', 'deed']);

    const minimalTabs = getVisibleDrawerTabs({
      stories: [],
      photos: undefined,
      links: [],
    });
    expect(minimalTabs.map((t) => t.id)).toEqual(['deed']);

    const storiesOnly = getVisibleDrawerTabs({
      stories: EXAMPLE_RELIC_MANIFEST.stories,
      photos: [],
    });
    expect(storiesOnly.map((t) => t.id)).toEqual(['stories', 'deed']);

    // Ensure example manifest strictly satisfies Schema v1.0
    expect(() => validateManifest(EXAMPLE_RELIC_MANIFEST)).not.toThrow();
  });

  it('enforces #k= fragment key detection and pathname routing without HashRouter', () => {
    const { base58 } = generateDek();

    expect(extractFamilyPassKey({ hash: `#k=${base58}` })).toBe(base58);
    expect(extractFamilyPassKey({ hash: '', search: `?k=${base58}` })).toBeNull();
    expect(extractFamilyPassKey({ hash: '#stories', search: `?k=${base58}` })).toBeNull();
    expect(extractFamilyPassKey({ hash: '#k=invalid0OIl' })).toBeNull();

    expect(matchAppRoute('/')).toEqual({ kind: 'entry' });
    expect(matchAppRoute('/example')).toEqual({ kind: 'example' });
    expect(matchAppRoute('/example/')).toEqual({ kind: 'example' });
    expect(matchAppRoute('/r/42')).toEqual({ kind: 'relic', relicId: '42' });
    expect(matchAppRoute('/workspace')).toEqual({ kind: 'workspace' });
    expect(matchAppRoute('/seal')).toEqual({ kind: 'seal' });
    expect(matchAppRoute('/unknown/nested')).toEqual({
      kind: 'not-found',
      pathname: '/unknown/nested',
    });
  });

  it('supports subpath hosting (e.g. /quiet-monument/) for route parsing, href resolution, and Family Pass URLs while preserving #k=', () => {
    const { base58 } = generateDek();

    // Base path normalization
    expect(normalizeBasePath(undefined)).toBe('/');
    expect(normalizeBasePath('/')).toBe('/');
    expect(normalizeBasePath('./')).toBe('/');
    expect(normalizeBasePath('quiet-monument')).toBe('/quiet-monument/');
    expect(normalizeBasePath('/quiet-monument')).toBe('/quiet-monument/');
    expect(normalizeBasePath('/quiet-monument//')).toBe('/quiet-monument/');

    // Route parsing under /quiet-monument/
    const sub = '/quiet-monument/';
    expect(matchAppRoute('/quiet-monument', sub)).toEqual({ kind: 'entry' });
    expect(matchAppRoute('/quiet-monument/', sub)).toEqual({ kind: 'entry' });
    expect(matchAppRoute('/quiet-monument/example', sub)).toEqual({ kind: 'example' });
    expect(matchAppRoute('/quiet-monument/example/', sub)).toEqual({ kind: 'example' });
    expect(matchAppRoute('/quiet-monument/workspace', sub)).toEqual({ kind: 'workspace' });
    expect(matchAppRoute('/quiet-monument/seal', sub)).toEqual({ kind: 'seal' });
    expect(matchAppRoute('/quiet-monument/r/1', sub)).toEqual({ kind: 'relic', relicId: '1' });
    // Sibling prefix must NOT be mistaken for the subpath
    expect(matchAppRoute('/quiet-monument-other', sub)).toEqual({
      kind: 'not-found',
      pathname: '/quiet-monument-other',
    });

    // Href resolution preserves ?query and #k= at both root '/' and subpath '/quiet-monument/'
    expect(resolveAppHref('/', '/')).toBe('/');
    expect(resolveAppHref('/example', '/')).toBe('/example');
    expect(resolveAppHref(`/r/1#k=${base58}`, '/')).toBe(`/r/1#k=${base58}`);

    expect(resolveAppHref('/', sub)).toBe('/quiet-monument/');
    expect(resolveAppHref('/example', sub)).toBe('/quiet-monument/example');
    expect(resolveAppHref('/workspace?draft=abc', sub)).toBe(
      '/quiet-monument/workspace?draft=abc',
    );
    expect(resolveAppHref(`/r/1#k=${base58}`, sub)).toBe(`/quiet-monument/r/1#k=${base58}`);
    // Avoids double-prefixing if already prefixed
    expect(resolveAppHref('/quiet-monument/seal?draft=abc', sub)).toBe(
      '/quiet-monument/seal?draft=abc',
    );

    // Family Pass URL generation at root '/' vs subpath '/quiet-monument/'
    const rootBase = getAppBaseOriginUrl('https://quietmonument.app', '/');
    const rootPassUrl = buildFamilyPassUrl(rootBase, 1, base58);
    expect(rootPassUrl).toBe(`https://quietmonument.app/r/1#k=${base58}`);
    const parsedRoot = new URL(rootPassUrl);
    expect(matchAppRoute(parsedRoot.pathname, '/')).toEqual({ kind: 'relic', relicId: '1' });
    expect(extractFamilyPassKey({ hash: parsedRoot.hash })).toBe(base58);

    const subpathBase = getAppBaseOriginUrl('https://anton.github.io', sub);
    const subpathPassUrl = buildFamilyPassUrl(subpathBase, 1, base58);
    expect(subpathPassUrl).toBe(`https://anton.github.io/quiet-monument/r/1#k=${base58}`);
    const parsedSub = new URL(subpathPassUrl);
    expect(matchAppRoute(parsedSub.pathname, sub)).toEqual({ kind: 'relic', relicId: '1' });
    expect(extractFamilyPassKey({ hash: parsedSub.hash })).toBe(base58);
  });

  it('unfurls side-profile bud petals from basal cup and raises sunlit watercolor fill', () => {
    const rest = computeBotanicalBloomState(0);
    expect(rest.outerAngleDeg).toBe(0);
    expect(rest.midAngleDeg).toBe(0);
    expect(rest.centerLiftY).toBe(0);
    expect(rest.sunlitFill).toBe(0);
    expect(rest.outerScale).toBe(0.96);

    const mid = computeBotanicalBloomState(0.5);
    expect(mid.outerAngleDeg).toBeGreaterThan(0);
    expect(mid.outerAngleDeg).toBeLessThan(24);
    expect(mid.midAngleDeg).toBeGreaterThan(0);
    expect(mid.midAngleDeg).toBeLessThan(12);
    expect(mid.centerLiftY).toBeLessThan(0);
    expect(mid.centerLiftY).toBeGreaterThan(-1.5);
    expect(mid.sunlitFill).toBeGreaterThan(0);
    expect(mid.sunlitFill).toBeLessThan(1);

    const full = computeBotanicalBloomState(1);
    expect(full.outerAngleDeg).toBe(24);
    expect(full.midAngleDeg).toBe(12);
    expect(full.centerLiftY).toBe(-1.5);
    expect(full.sunlitFill).toBe(1);
    expect(full.outerScale).toBe(1);
  });
});
