import type { RelicManifest } from '@quiet-monument/crypto-core';

export type DrawerTabId = 'stories' | 'photos' | 'links' | 'deed';

export interface DrawerTabItem {
  id: DrawerTabId;
  label: string;
}

/**
 * Returns visible archival drawer tabs in canonical order,
 * hiding empty optional sections (`stories`, `photos`, `links`) automatically
 * while always retaining `Ownership Deed`.
 */
export function getVisibleDrawerTabs(
  manifest: Pick<RelicManifest, 'stories' | 'photos' | 'links'>,
): DrawerTabItem[] {
  const tabs: DrawerTabItem[] = [];

  if (manifest.stories !== undefined && manifest.stories.length > 0) {
    tabs.push({ id: 'stories', label: 'Stories' });
  }
  if (manifest.photos !== undefined && manifest.photos.length > 0) {
    tabs.push({ id: 'photos', label: 'Photos' });
  }
  if (manifest.links !== undefined && manifest.links.length > 0) {
    tabs.push({ id: 'links', label: 'Links' });
  }

  tabs.push({ id: 'deed', label: 'Ownership Deed' });
  return tabs;
}
