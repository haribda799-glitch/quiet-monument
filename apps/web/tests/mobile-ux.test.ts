import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EntryCover } from '../src/components/EntryCover.js';
import {
  DraftAndAccountSheet,
  KeeperWorkspace,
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
import {
  RITUAL_HOLD_DURATION_MS,
  RemembranceRitual,
  preventRitualContextMenu,
  resolveRitualInteractionOnTrigger,
  triggerRitualHaptic,
} from '../src/components/RemembranceRitual.js';
import {
  EDITION_FAMILY_PASS_KEY_PLACEHOLDER,
  FamilyPassKeyContinuitySection,
} from '../src/components/SealingDesk.js';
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
import { createEmptyDraft, saveDraft } from '../src/services/draftStore.js';
import { resetSandboxMemoryStores } from '../src/services/idbStore.js';
import {
  clearWarmthState,
  readWarmthState,
  recordWarmthLit,
} from '../src/services/remembranceStorage.js';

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

  it('separates lotus stage above hold pill with 2100ms hold, touch hygiene, haptics, and reduced-motion single tap', () => {
    expect(RITUAL_HOLD_DURATION_MS).toBe(2100);

    const idleHtml = renderToStaticMarkup(
      createElement(RemembranceRitual, { relicKey: 'ritual-sep-1' }),
    );
    const lotusIdx = idleHtml.indexOf('data-ritual-zone="lotus-stage"');
    const controlIdx = idleHtml.indexOf('data-ritual-zone="hold-control"');
    expect(lotusIdx).toBeGreaterThan(-1);
    expect(controlIdx).toBeGreaterThan(lotusIdx);

    const lotusSection = idleHtml.slice(lotusIdx, controlIdx);
    const controlSection = idleHtml.slice(controlIdx);

    // 68x68 lotus SVG lives strictly inside lotus-stage above the press button (not inside <button>)
    expect(lotusSection).toContain('<svg width="68" height="68"');
    expect(lotusSection).not.toContain('<button');
    expect(controlSection).toContain('<button');
    expect(controlSection).not.toContain('<svg');
    expect(controlSection).toContain('Hold to Remember');
    expect(controlSection).toContain('Hold gently · 2 sec');
    expect(controlSection).toContain('touch-action:none');
    expect(controlSection).toContain('-webkit-touch-callout:none');
    expect(controlSection).toContain('focus-visible:ring-2');

    // Context menu long-press prevention
    let prevented = false;
    preventRitualContextMenu({
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);

    // Reduced motion enables single-tap completion without requiring 2s hold
    expect(resolveRitualInteractionOnTrigger({ lit: true, reducedMotion: false })).toBe('noop');
    expect(
      resolveRitualInteractionOnTrigger({ lit: false, reducedMotion: true }),
    ).toBe('complete-immediately');
    expect(
      resolveRitualInteractionOnTrigger({ lit: false, reducedMotion: false }),
    ).toBe('start-hold');

    const reducedMotionHtml = renderToStaticMarkup(
      createElement(RemembranceRitual, {
        relicKey: 'ritual-rm-1',
        reducedMotionOverride: true,
      }),
    );
    expect(reducedMotionHtml).toContain('Tap gently to remember');
    expect(reducedMotionHtml).toContain('aria-label="Tap to Remember"');

    // Guarded optional haptics
    const patterns: Array<number | number[]> = [];
    triggerRitualHaptic(10, {
      vibrate: (p) => {
        patterns.push(p);
        return true;
      },
    });
    triggerRitualHaptic([12, 40, 18], {
      vibrate: (p) => {
        patterns.push(p);
        return true;
      },
    });
    expect(patterns).toEqual([10, [12, 40, 18]]);
    // Never throws when vibrate is absent or throws
    expect(() => triggerRitualHaptic(10, null)).not.toThrow();
    expect(() =>
      triggerRitualHaptic(10, {
        vibrate: () => {
          throw new Error('Blocked');
        },
      }),
    ).not.toThrow();

    // Persistence clear helper and completed state confirmation
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };
    const origLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage,
    });
    try {
      const nowMs = Date.now();
      recordWarmthLit('ritual-lit-1', nowMs, memoryStorage);
      expect(readWarmthState('ritual-lit-1', nowMs, memoryStorage)).toBe(true);

      const litHtml = renderToStaticMarkup(
        createElement(RemembranceRitual, { relicKey: 'ritual-lit-1' }),
      );
      expect(litHtml).toContain('Moment remembered');
      expect(litHtml).toContain('A quiet moment held');
      expect(litHtml).toContain('Hold again');
      expect(litHtml).toContain('aria-live="polite"');

      clearWarmthState('ritual-lit-1', memoryStorage);
      expect(readWarmthState('ritual-lit-1', nowMs, memoryStorage)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: origLocalStorage,
      });
    }
  });

  it('uses concise non-truncating placeholder in SealingDesk Edition 2+ Family Pass key input', () => {
    expect(EDITION_FAMILY_PASS_KEY_PLACEHOLDER).toBe('Paste key or Family Pass link');

    const sectionHtml = renderToStaticMarkup(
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
    expect(sectionHtml).toContain('placeholder="Paste key or Family Pass link"');
    expect(sectionHtml).not.toContain('Paste Recovery Key or full Family Pass link');
  });

  it('renders save timestamp once inside Draft & Account bottom sheet without header duplication', () => {
    const saveTimestamp = 'Saved on this device · 18:35';
    const sheetHtml = renderToStaticMarkup(
      createElement(DraftAndAccountSheet, {
        open: true,
        onClose: () => {},
        autosaveLabel: saveTimestamp,
        needsAttention: false,
        accountContent: createElement('p', null, 'Local Sandbox Account'),
        onExportBackup: () => {},
        onImportBackup: () => {},
        onNewMonument: () => {},
      }),
    );
    const matches = sheetHtml.match(/Saved on this device · 18:35/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(sheetHtml).toContain('Draft &amp; Account');
  });

  it('transitions KeeperWorkspace desktop Preview <-> Return to Workspace without React hook-order error #300', async () => {
    await withMinimalDom('/workspace', async ({ doc, container }) => {
      resetSandboxMemoryStores();
      const seeded = createEmptyDraft();
      await saveDraft({
        ...seeded,
        fullName: 'Иван Петрович Соколов',
        birthDateDisplay: '1941',
        deathDateDisplay: '2018',
        portrait: {
          filename: 'portrait.jpg',
          path: 'media/portrait.jpg',
          mime: 'image/jpeg',
          bytes: new Uint8Array([1, 2, 3, 4]),
        },
      });

      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(createElement(KeeperWorkspace));
        });
        // Flush async IndexedDB/memory shelf load effect
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
        expect(container.textContent).toContain('Monument Cover');

        // First <button> reading "Preview" is the desktop top-bar Preview trigger (sets previewMode=true)
        const previewBtn = container.queryAll(
          (n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'Preview',
        )[0];
        expect(previewBtn).toBeDefined();

        await act(async () => {
          previewBtn!.click();
        });
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });

        expect(container.textContent).toContain('← Return to Workspace');
        expect(container.textContent).toContain('Иван Петрович Соколов');

        const returnBtn = container.queryAll(
          (n) =>
            n.tagName === 'BUTTON' && n.getAttribute('aria-label') === 'Return to Workspace',
        )[0];
        expect(returnBtn).toBeDefined();

        await act(async () => {
          returnBtn!.click();
        });
        expect(container.textContent).toContain('Monument Cover');
        expect(doc.body.childNodes.length).toBeGreaterThan(0);
      } finally {
        await act(async () => {
          root.unmount();
        });
      }
    });
  });

  it('handles multi-render transitions for MobileBottomSheet and RemembranceRitual cleanly', async () => {
    await withMinimalDom('/example', async ({ container }) => {
      const sheetContainer = container.ownerDocument.createElement('div');
      const ritualContainer = container.ownerDocument.createElement('div');
      container.appendChild(sheetContainer);
      container.appendChild(ritualContainer);

      const sheetRoot = createRoot(sheetContainer as unknown as HTMLElement);
      const ritualRoot = createRoot(ritualContainer as unknown as HTMLElement);

      try {
        await act(async () => {
          sheetRoot.render(
            createElement(MobileBottomSheet, {
              open: false,
              onClose: () => {},
              title: 'Family Shelf',
              children: createElement('p', null, 'Sheet content'),
            }),
          );
        });
        expect(sheetContainer.textContent).toBe('');

        await act(async () => {
          sheetRoot.render(
            createElement(MobileBottomSheet, {
              open: true,
              onClose: () => {},
              title: 'Family Shelf',
              children: createElement('p', null, 'Sheet content'),
            }),
          );
        });
        expect(sheetContainer.textContent).toContain('Sheet content');

        await act(async () => {
          sheetRoot.render(
            createElement(MobileBottomSheet, {
              open: false,
              onClose: () => {},
              title: 'Family Shelf',
              children: createElement('p', null, 'Sheet content'),
            }),
          );
        });

        await act(async () => {
          ritualRoot.render(
            createElement(RemembranceRitual, {
              relicKey: 'multi-render-lotus',
              reducedMotionOverride: true,
            }),
          );
        });
        expect(ritualContainer.textContent).toContain('Hold to Remember');

        const triggerBtn = ritualContainer.queryAll(
          (n) => n.tagName === 'BUTTON' && n.textContent.includes('Hold to Remember'),
        )[0];
        expect(triggerBtn).toBeDefined();

        await act(async () => {
          triggerBtn!.click();
        });
        expect(ritualContainer.textContent).toContain('Moment remembered');
        expect(ritualContainer.textContent).toContain('Hold again');

        const repeatBtn = ritualContainer.queryAll(
          (n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'Hold again',
        )[0];
        expect(repeatBtn).toBeDefined();

        await act(async () => {
          repeatBtn!.click();
        });
        expect(ritualContainer.textContent).toContain('Hold to Remember');
      } finally {
        await act(async () => {
          sheetRoot.unmount();
          ritualRoot.unmount();
        });
      }
    });
  });

  it('renders quiet ghost Return to Workspace link and locks RemembranceRitual geometry across idle and lit states', () => {
    // 1. MonumentView with onReturnToWorkspace renders quiet ghost link inside <header>
    const previewHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'ghost-link-1',
        onReturnToWorkspace: () => {},
      }),
    );
    expect(previewHtml).toContain('<header');
    expect(previewHtml).toContain('aria-label="Return to Workspace"');
    expect(previewHtml).toContain('← Return to Workspace');
    expect(previewHtml).toContain('bg-transparent');
    expect(previewHtml).toContain('text-[#6E655B]');
    expect(previewHtml).toContain('hover:text-[#2A2621]');
    expect(previewHtml).toContain('hover:bg-[#2A2621]/[0.05]');
    expect(previewHtml).toContain('rounded-full');
    expect(previewHtml).not.toContain('qm-btn-secondary');
    expect(previewHtml).not.toContain('bg-[#FBF9F4]');

    // Embedded preview or guest view omits Return to Workspace
    const guestHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'guest-view-1',
      }),
    );
    expect(guestHtml).not.toContain('Return to Workspace');

    const embeddedHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        embeddedInSheet: true,
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'embedded-view-1',
        onReturnToWorkspace: () => {},
      }),
    );
    expect(embeddedHtml).not.toContain('Return to Workspace');

    // 2. RemembranceRitual invariant dimensions in both idle and completed (lit) states
    const assertInvariantRitualBox = (html: string) => {
      expect(html).toContain('data-ritual-root="true"');
      expect(html).toContain('w-full max-w-[260px] mx-auto md:mx-0');
      expect(html).toContain('w-[68px] h-[68px]');
      expect(html).toContain('<svg width="68" height="68"');
      expect(html).toContain('w-full h-[76px] min-h-[76px] shrink-0');
      expect(html).toContain('qm-ritual-slot-fade');
    };

    const idleHtml = renderToStaticMarkup(
      createElement(RemembranceRitual, { relicKey: 'invariant-idle-1' }),
    );
    assertInvariantRitualBox(idleHtml);
    expect(idleHtml).toContain('Hold to Remember');

    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };
    const origLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memoryStorage,
    });
    try {
      recordWarmthLit('invariant-lit-1', Date.now(), memoryStorage);
      const litHtml = renderToStaticMarkup(
        createElement(RemembranceRitual, { relicKey: 'invariant-lit-1' }),
      );
      assertInvariantRitualBox(litHtml);
      expect(litHtml).toContain('Moment remembered');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: origLocalStorage,
      });
    }
  });

  it('preserves natural portrait proportions and balances desktop diptych gap in MonumentView', () => {
    // 1. Full-page monument uses content-hugging desktop diptych + proportional w-fit mat + object-contain
    const fullPageHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'portrait-proportional-1',
        onReturnToWorkspace: () => {},
      }),
    );
    expect(fullPageHtml).toContain(
      'grid-cols-1 md:grid-cols-[auto_minmax(0,440px)] lg:grid-cols-[auto_minmax(0,480px)] items-center md:justify-center gap-3 sm:gap-gutter-xl md:gap-12 lg:gap-14',
    );
    expect(fullPageHtml).not.toContain('md:grid-cols-12');
    expect(fullPageHtml).not.toContain('md:col-span-6');
    expect(fullPageHtml).toContain('w-full md:w-fit');
    expect(fullPageHtml).toContain('inline-block w-fit max-w-full bg-white');
    expect(fullPageHtml).toContain('max-w-[220px] sm:max-w-[360px] lg:max-w-[400px]');
    expect(fullPageHtml).toContain(
      'block w-auto h-auto max-w-full max-h-[34dvh] sm:max-h-[54dvh] lg:max-h-[60dvh] object-contain',
    );
    expect(fullPageHtml).not.toContain('object-cover');
    expect(fullPageHtml).not.toContain('aspect-[4/5]');

    // 2. Embedded sheet preview stays single-column with sheet-friendly max-h-[36dvh]
    const sheetHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        embeddedInSheet: true,
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: EXAMPLE_MEDIA_URLS,
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'portrait-sheet-1',
      }),
    );
    expect(sheetHtml).toContain('w-full grid grid-cols-1 items-center gap-3 sm:gap-gutter-xl');
    expect(sheetHtml).not.toContain('md:grid-cols-[auto');
    expect(sheetHtml).toContain('block w-auto h-auto max-w-full max-h-[36dvh] object-contain');
    expect(sheetHtml).not.toContain('object-cover');

    // 3. Empty draft without portrait retains explicit desktop placeholder width + 4:5 aspect frame
    const emptyPortraitHtml = renderToStaticMarkup(
      createElement(MonumentView, {
        manifest: EXAMPLE_RELIC_MANIFEST,
        mediaUrls: {},
        deed: EXAMPLE_OWNERSHIP_DEED,
        relicId: 'portrait-empty-1',
      }),
    );
    expect(emptyPortraitHtml).toContain('w-full md:w-[260px] lg:w-[300px] bg-white');
    expect(emptyPortraitHtml).toContain('aspect-[4/5]');
    expect(emptyPortraitHtml).toContain('Portrait appears here');
    expect(emptyPortraitHtml).not.toContain('<img');
  });

  it('enforces Rules of Hooks across all components and custom hooks in apps/web/src', () => {
    const srcDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../src',
    );
    const sourceFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          sourceFiles.push(fullPath);
        }
      }
    };
    walk(srcDir);

    const hookCallRe = /(?<![.\w])(use[A-Z][A-Za-z0-9_]*)\s*\(/g;
    const fnDeclRe = /^(?:export\s+)?function\s+([A-Z][A-Za-z0-9_]*|use[A-Z][A-Za-z0-9_]*)\s*\(/;
    const violations: string[] = [];

    for (const filePath of sourceFiles.sort()) {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const match = fnDeclRe.exec(lines[i]!);
        if (match === null) continue;
        const fnName = match[1]!;

        const src = lines.slice(i).join('\n');
        let pos = src.indexOf('(');
        let pdepth = 0;
        while (pos >= 0 && pos < src.length) {
          const ch = src[pos];
          if (ch === '(') pdepth += 1;
          else if (ch === ')') {
            pdepth -= 1;
            if (pdepth === 0) {
              pos += 1;
              break;
            }
          }
          pos += 1;
        }

        let bdepth = 0;
        let adepth = 0;
        let seenColon = false;
        while (pos < src.length) {
          const ch = src[pos];
          if (ch === ':' && bdepth === 0 && adepth === 0) seenColon = true;
          else if (ch === '<') adepth += 1;
          else if (ch === '>' && adepth > 0) adepth -= 1;
          else if (ch === '{') {
            if (!seenColon) break;
            const prevNonWs = src.slice(0, pos).trimEnd().slice(-1);
            if (prevNonWs === ':' || prevNonWs === '|' || prevNonWs === '&') {
              bdepth += 1;
            } else if (bdepth === 0) {
              break;
            } else {
              bdepth += 1;
            }
          } else if (ch === '}' && bdepth > 0) {
            bdepth -= 1;
            if (bdepth === 0) seenColon = false;
          }
          pos += 1;
        }

        const bodyOpenLine = i + 1 + (src.slice(0, pos).match(/\n/g)?.length ?? 0);
        const bodyLines = src.slice(pos + 1).split(/\r?\n/);
        const blockStack: Array<'comp' | 'ctrl' | 'nested_fn'> = ['comp'];
        let pendingKind: 'ctrl' | 'nested_fn' = 'ctrl';
        const compHooks: Array<{ line: number; name: string; inCtrl: boolean }> = [];
        const compReturns: number[] = [];

        for (let rel = 0; rel < bodyLines.length; rel += 1) {
          const lineNo = bodyOpenLine + rel;
          const cleaned = bodyLines[rel]!
            .replace(/\/\/.*$/, '')
            .replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '""');

          const inNested = blockStack.includes('nested_fn');
          if (!inNested) {
            const beforeArrow = cleaned.split('=>')[0] ?? '';
            for (const hm of beforeArrow.matchAll(hookCallRe)) {
              compHooks.push({
                line: lineNo,
                name: hm[1]!,
                inCtrl: blockStack.includes('ctrl'),
              });
            }
            if (/\breturn\b/.test(beforeArrow)) {
              compReturns.push(lineNo);
            }
          }

          const tokens = cleaned.match(/=>|\bfunction\b|[{}]/g) ?? [];
          for (const tok of tokens) {
            if (tok === '=>' || tok === 'function') {
              pendingKind = 'nested_fn';
            } else if (tok === '{') {
              blockStack.push(pendingKind);
              pendingKind = 'ctrl';
            } else if (tok === '}') {
              blockStack.pop();
              pendingKind = 'ctrl';
              if (blockStack.length === 0) break;
            }
          }
          if (blockStack.length === 0) break;
          if (pendingKind === 'nested_fn' && !cleaned.trimEnd().endsWith('=>')) {
            pendingKind = 'ctrl';
          }
        }

        const earlyReturns = compReturns.length > 0 ? compReturns.slice(0, -1) : [];
        const firstEarly = earlyReturns[0] ?? Number.POSITIVE_INFINITY;
        for (const h of compHooks) {
          if (h.line > firstEarly) {
            violations.push(
              `${path.relative(srcDir, filePath)}:${h.line} ${fnName} calls ${h.name}() after early return at L${firstEarly}`,
            );
          }
          if (h.inCtrl) {
            violations.push(
              `${path.relative(srcDir, filePath)}:${h.line} ${fnName} calls ${h.name}() inside conditional/loop block`,
            );
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

class MiniEvent {
  type: string;
  target: MiniNode;
  currentTarget: MiniNode | null = null;
  bubbles = true;
  cancelable = true;
  defaultPrevented = false;
  timeStamp = Date.now();
  _stopped = false;

  constructor(type: string, target: MiniNode) {
    this.type = type;
    this.target = target;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this._stopped = true;
  }
}

class MiniNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  ownerDocument: MiniDocument;
  parentNode: MiniNode | MiniDocument | null = null;
  childNodes: MiniNode[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(ev: MiniEvent) => void>>();
  style: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  private _text = '';

  constructor(nodeType: number, tagName: string, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.nodeName = tagName;
    this.tagName = tagName;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (this.parentNode === null || !('childNodes' in this.parentNode)) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  set textContent(value: string | null) {
    this._text = String(value ?? '');
    this.childNodes = [];
  }

  get textContent(): string {
    if (this.nodeType === 3) return this._text;
    return this.childNodes.map((child) => child.textContent).join('') + this._text;
  }

  set nodeValue(value: string | null) {
    this._text = String(value ?? '');
  }

  get nodeValue(): string {
    return this._text;
  }

  get isConnected(): boolean {
    return true;
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode !== null && 'removeChild' in child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (ref === null) return this.appendChild(child);
    if (child.parentNode !== null && 'removeChild' in child.parentNode) {
      child.parentNode.removeChild(child);
    }
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, listener: (ev: MiniEvent) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: MiniEvent) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(ev: MiniEvent): boolean {
    let current: MiniNode | MiniDocument | null = this;
    while (current !== null && !ev._stopped) {
      if (current instanceof MiniNode) {
        ev.currentTarget = current;
      }
      const set = current.listeners.get(ev.type);
      if (set !== undefined) {
        for (const fn of [...set]) {
          fn(ev);
        }
      }
      current = current instanceof MiniNode ? current.parentNode : null;
    }
    return !ev.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(new MiniEvent('click', this));
  }

  focus(): void {}
  blur(): void {}

  queryAll(predicate: (node: MiniNode) => boolean, out: MiniNode[] = []): MiniNode[] {
    if (this.nodeType === 1 && predicate(this)) {
      out.push(this);
    }
    for (const child of this.childNodes) {
      child.queryAll(predicate, out);
    }
    return out;
  }
}

interface MiniDocument {
  nodeType: 9;
  documentElement: MiniNode;
  body: MiniNode;
  activeElement: MiniNode | null;
  defaultView: unknown;
  listeners: Map<string, Set<(ev: MiniEvent) => void>>;
  createElement(tag: string): MiniNode;
  createElementNS(ns: string, tag: string): MiniNode;
  createTextNode(text: string): MiniNode;
  createComment(text: string): MiniNode;
  addEventListener(type: string, listener: (ev: MiniEvent) => void): void;
  removeEventListener(type: string, listener: (ev: MiniEvent) => void): void;
}

async function withMinimalDom(
  initialPath: string,
  fn: (ctx: { doc: MiniDocument; container: MiniNode }) => Promise<void>,
): Promise<void> {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown })
    .IS_REACT_ACT_ENVIRONMENT;
  const prevLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevHtmlElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevCreateObjectUrl = URL.createObjectURL;
  const prevRevokeObjectUrl = URL.revokeObjectURL;

  const docListeners = new Map<string, Set<(ev: MiniEvent) => void>>();
  const doc: MiniDocument = {
    nodeType: 9,
    documentElement: null as unknown as MiniNode,
    body: null as unknown as MiniNode,
    activeElement: null,
    defaultView: null,
    listeners: docListeners,
    createElement(tag: string) {
      return new MiniNode(1, tag.toUpperCase(), doc);
    },
    createElementNS(ns: string, tag: string) {
      const node = new MiniNode(1, tag, doc);
      node.namespaceURI = ns;
      return node;
    },
    createTextNode(text: string) {
      const node = new MiniNode(3, '#text', doc);
      node.nodeValue = text;
      return node;
    },
    createComment(text: string) {
      const node = new MiniNode(8, '#comment', doc);
      node.nodeValue = text;
      return node;
    },
    addEventListener(type: string, listener: (ev: MiniEvent) => void) {
      let set = docListeners.get(type);
      if (set === undefined) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (ev: MiniEvent) => void) {
      docListeners.get(type)?.delete(listener);
    },
  };

  const htmlEl = new MiniNode(1, 'HTML', doc);
  htmlEl.parentNode = doc;
  const bodyEl = new MiniNode(1, 'BODY', doc);
  htmlEl.appendChild(bodyEl);
  doc.documentElement = htmlEl;
  doc.body = bodyEl;

  const loc = {
    pathname: initialPath,
    search: '',
    hash: '',
    origin: 'https://quietmonument.app',
    href: `https://quietmonument.app${initialPath}`,
  };
  const win = {
    document: doc,
    navigator: { userAgent: 'node' },
    location: loc,
    history: {
      pushState(_state: unknown, _title: string, url?: string | URL | null) {
        if (url !== undefined && url !== null) {
          const parsed = new URL(String(url), loc.origin);
          loc.pathname = parsed.pathname;
          loc.search = parsed.search;
          loc.hash = parsed.hash;
          loc.href = parsed.href;
        }
      },
      replaceState(_state: unknown, _title: string, url?: string | URL | null) {
        if (url !== undefined && url !== null) {
          const parsed = new URL(String(url), loc.origin);
          loc.pathname = parsed.pathname;
          loc.search = parsed.search;
          loc.hash = parsed.hash;
          loc.href = parsed.href;
        }
      },
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    HTMLIFrameElement: class {},
    HTMLElement: MiniNode,
  };
  doc.defaultView = win;

  const memStore = new Map<string, string>();
  const memoryStorage = {
    getItem: (key: string) => memStore.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memStore.set(key, value);
    },
    removeItem: (key: string) => {
      memStore.delete(key);
    },
  };

  let blobCounter = 0;
  URL.createObjectURL = () => `blob:test-${++blobCounter}`;
  URL.revokeObjectURL = () => {};

  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: MiniNode });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: memoryStorage,
  });

  const container = doc.createElement('div');
  doc.body.appendChild(container);

  try {
    await fn({ doc, container });
  } finally {
    URL.createObjectURL = prevCreateObjectUrl;
    URL.revokeObjectURL = prevRevokeObjectUrl;
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      value: prevActEnv,
    });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument });
    Object.defineProperty(globalThis, 'HTMLElement', {
      configurable: true,
      value: prevHtmlElement,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: prevLocalStorage,
    });
  }
}
