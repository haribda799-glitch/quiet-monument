import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EntryCover } from '../src/components/EntryCover.js';
import {
  MobileSectionTabs,
  buildMobileSectionTabs,
  combineMmDdParts,
  parseMmDdParts,
  shouldShowCoverIntro,
} from '../src/components/KeeperWorkspace.js';
import {
  MobileBottomSheet,
  SHEET_SWIPE_DISMISS_THRESHOLD_PX,
  shouldDismissSheetOnSwipe,
} from '../src/components/MobileBottomSheet.js';
import { MonumentView } from '../src/components/MonumentView.js';
import { StewardshipSuccessionPanel } from '../src/components/StewardshipPanel.js';
import { TestnetBanner, getTestnetBannerCopy } from '../src/components/TestnetBanner.js';
import {
  EXAMPLE_MEDIA_URLS,
  EXAMPLE_OWNERSHIP_DEED,
  EXAMPLE_RELIC_MANIFEST,
} from '../src/data/exampleRelic.js';
import {
  LOCAL_SANDBOX_KEEPER_ADDRESS,
  LocalSandboxRegistryAdapter,
  RELIC_STATUS_ACTIVE,
  ZERO_ADDRESS,
} from '../src/services/chain.js';
import { createEmptyDraft } from '../src/services/draftStore.js';

describe('@quiet-monument/web Mobile UX Redesign (M1-M11)', () => {
  it('renders MobileBottomSheet when open, hides when closed, and evaluates swipe-to-dismiss thresholds', () => {
    const closedHtml = renderToStaticMarkup(
      createElement(MobileBottomSheet, {
        open: false,
        onClose: () => {},
        title: 'Family Shelf',
        children: createElement('p', null, 'Hidden content'),
      }),
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      createElement(MobileBottomSheet, {
        open: true,
        onClose: () => {},
        title: 'Family Shelf',
        subtitle: '2 monuments',
        children: createElement('p', null, 'Sheet body content'),
      }),
    );
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('data-sheet-state="open"');
    expect(openHtml).toContain('Family Shelf');
    expect(openHtml).toContain('2 monuments');
    expect(openHtml).toContain('aria-label="Close Family Shelf"');
    expect(openHtml).toContain('min-w-[44px] min-h-[44px]');
    expect(openHtml).toContain('overscroll-contain');
    expect(openHtml).toContain('env(safe-area-inset-bottom)');
    expect(openHtml).toContain('Sheet body content');

    // Swipe-to-dismiss physics helper
    expect(shouldDismissSheetOnSwipe(0, 0)).toBe(false);
    expect(shouldDismissSheetOnSwipe(-40, 1.2)).toBe(false);
    expect(shouldDismissSheetOnSwipe(40, 0.2)).toBe(false);
    expect(shouldDismissSheetOnSwipe(SHEET_SWIPE_DISMISS_THRESHOLD_PX, 0.1)).toBe(true);
    expect(shouldDismissSheetOnSwipe(36, 0.65)).toBe(true);

    // Embedded MonumentView inside Live Preview sheet does not lock viewport to 100dvh
    const previewSheetHtml = renderToStaticMarkup(
      createElement(MobileBottomSheet, {
        open: true,
        onClose: () => {},
        title: 'Live Monument Preview',
        children: createElement(MonumentView, {
          embeddedInSheet: true,
          manifest: EXAMPLE_RELIC_MANIFEST,
          mediaUrls: EXAMPLE_MEDIA_URLS,
          deed: EXAMPLE_OWNERSHIP_DEED,
          relicId: 'preview-sheet-1',
        }),
      }),
    );
    expect(previewSheetHtml).toContain('Live Monument Preview');
    expect(previewSheetHtml).toContain(EXAMPLE_RELIC_MANIFEST.core.full_name);
    expect(previewSheetHtml).not.toContain('qm-viewport-locked');
  });

  it('builds underlined mobile section tabs with readiness and counts and supports non-linear switching', () => {
    const emptyDraft = createEmptyDraft();
    const initialTabs = buildMobileSectionTabs(emptyDraft);
    expect(initialTabs).toEqual([
      { id: 'cover', label: 'Cover', count: 0, isReady: false },
      { id: 'stories', label: 'Stories (0)', count: 0 },
      { id: 'photos', label: 'Photos (0)', count: 0 },
      { id: 'links', label: 'Links (0)', count: 0 },
    ]);

    const populatedTabs = buildMobileSectionTabs({
      fullName: 'Иван Петрович Соколов',
      portrait: {
        filename: 'portrait.jpg',
        path: 'media/portrait.jpg',
        mime: 'image/jpeg',
        bytes: new Uint8Array([1, 2, 3]),
      },
      stories: [
        { id: 's1', period_display: '1968', title: 'North', text: 'First voyage' },
        { id: 's2', period_display: '1975', title: 'Harbor', text: 'Home port' },
      ],
      photos: [
        {
          id: 'p1',
          filename: 'a.jpg',
          path: 'media/photos/a.jpg',
          mime: 'image/jpeg',
          date_display: '1978',
          people: 'Family',
          story: 'Pier',
          bytes: new Uint8Array([4, 5]),
        },
        {
          id: 'p2',
          filename: 'b.jpg',
          path: 'media/photos/b.jpg',
          mime: 'image/jpeg',
          date_display: '1980',
          people: 'Family',
          story: 'Garden',
          bytes: new Uint8Array([6, 7]),
        },
        {
          id: 'p3',
          filename: 'c.jpg',
          path: 'media/photos/c.jpg',
          mime: 'image/jpeg',
          date_display: '1982',
          people: 'Family',
          story: 'Summer',
          bytes: new Uint8Array([8, 9]),
        },
      ],
      links: [{ id: 'l1', label: 'Archive', url: 'https://example.org' }],
    });

    expect(populatedTabs).toEqual([
      { id: 'cover', label: 'Cover', count: 0, isReady: true },
      { id: 'stories', label: 'Stories (2)', count: 2 },
      { id: 'photos', label: 'Photos (3)', count: 3 },
      { id: 'links', label: 'Links (1)', count: 1 },
    ]);

    // Jump non-linearly directly to 'links' (index 3)
    const linksActiveHtml = renderToStaticMarkup(
      createElement(MobileSectionTabs, {
        tabs: populatedTabs,
        activeSection: 'links',
        onSelectSection: () => {},
      }),
    );
    expect(linksActiveHtml).toContain('role="tablist"');
    expect(linksActiveHtml).toContain('Stories (2)');
    expect(linksActiveHtml).toContain('Photos (3)');
    expect(linksActiveHtml).toContain('Links (1)');
    expect(linksActiveHtml).toContain('aria-label="Cover ready"');
    expect(linksActiveHtml).toContain('translateX(300%)');
    // Underlined tab style — no heavy black solid pill fill competing with primary CTAs
    expect(linksActiveHtml).not.toContain('bg-[#1C1A17]');

    // Non-linear jump to 'photos' (index 2)
    const photosActiveHtml = renderToStaticMarkup(
      createElement(MobileSectionTabs, {
        tabs: populatedTabs,
        activeSection: 'photos',
        onSelectSection: () => {},
      }),
    );
    expect(photosActiveHtml).toContain('translateX(200%)');
  });

  it('auto-hides the Monument Cover intro once fullName is populated and composes .ics month/day parts cleanly', () => {
    expect(shouldShowCoverIntro('')).toBe(true);
    expect(shouldShowCoverIntro('   \t  ')).toBe(true);
    expect(shouldShowCoverIntro('Иван Петрович Соколов')).toBe(false);
    expect(shouldShowCoverIntro('Elena')).toBe(false);

    expect(parseMmDdParts('')).toEqual({ month: '', day: '' });
    expect(parseMmDdParts('05-14')).toEqual({ month: '05', day: '14' });
    expect(parseMmDdParts('05-')).toEqual({ month: '05', day: '' });
    expect(combineMmDdParts('', '')).toBe('');
    expect(combineMmDdParts('05', '14')).toBe('05-14');
    expect(combineMmDdParts('05', '7', true)).toBe('05-07');
    expect(combineMmDdParts('11', '3', false)).toBe('11-3');
  });

  it('renders TestnetBanner in compact collapsible mobile mode and hides on mainnet', () => {
    const turboCopy = getTestnetBannerCopy(
      false,
      { isTestnet: true, chainName: 'Base Sepolia', arweaveMode: 'turbo-sandbox' },
      'turbo-sandbox',
    );
    expect(turboCopy?.compactLabel).toBe('Test mode · Base Sepolia · ~3d expiry');
    expect(turboCopy?.fullMessage).toContain('expire after ~3 days');

    const sandboxCopy = getTestnetBannerCopy(
      true,
      { isTestnet: true, chainName: 'Base Sepolia', arweaveMode: 'sandbox' },
      'sandbox',
    );
    expect(sandboxCopy?.compactLabel).toBe('Local sandbox · Browser only');

    const mainnetCopy = getTestnetBannerCopy(
      false,
      { isTestnet: false, chainName: 'Base', arweaveMode: 'turbo-mainnet' },
      'turbo-mainnet',
    );
    expect(mainnetCopy).toBeNull();

    const bannerHtml = renderToStaticMarkup(
      createElement(TestnetBanner, {
        isSandbox: false,
        arweaveMode: 'turbo-sandbox',
      }),
    );
    expect(bannerHtml).toContain('Test mode · Base Sepolia · ~3d expiry');
    expect(bannerHtml).toContain('Details');
    expect(bannerHtml).toContain('aria-label="Dismiss test mode notice"');
  });

  it('applies M10 Stewardship mobile card copy and M11 EntryCover high-contrast header & fluid display title', () => {
    const entryHtml = renderToStaticMarkup(createElement(EntryCover));
    expect(entryHtml).toContain('qm-heading-landing');
    expect(entryHtml).toContain('PRIVATE DIGITAL MONUMENTS');
    expect(entryHtml).toContain('tracking-[0.07em]');
    expect(entryHtml).toContain('text-[#2A2621]');
    expect(entryHtml).toContain('Sign in as Keeper');

    const registry = new LocalSandboxRegistryAdapter();
    const stewardshipHtml = renderToStaticMarkup(
      createElement(StewardshipSuccessionPanel, {
        record: {
          relicId: 1,
          keeper: LOCAL_SANDBOX_KEEPER_ADDRESS,
          coGuardian: ZERO_ADDRESS,
          primaryUri: 'ar://local-1234',
          mirrorUri: '',
          contentHash: `0x${'a'.repeat(64)}`,
          edition: 1,
          status: RELIC_STATUS_ACTIVE,
          createdAt: 1_700_000_000,
          updatedAt: 1_700_000_000,
        },
        claim: null,
        pendingKeeper: ZERO_ADDRESS,
        context: {
          registry,
          activeAddress: LOCAL_SANDBOX_KEEPER_ADDRESS,
          chainName: 'Base Sepolia',
          getSigner: async () => ({
            account: LOCAL_SANDBOX_KEEPER_ADDRESS,
            provider: { request: async () => null },
          }),
          onRefresh: async () => {},
        },
      }),
    );
    expect(stewardshipHtml).toContain('rounded-[14px]');
    expect(stewardshipHtml).toContain('Trusted successor, transfer, or revoke');
    expect(stewardshipHtml).toContain('aria-expanded="false"');
  });
});
