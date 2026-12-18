import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export type AppRoute =
  | { kind: 'entry' }
  | { kind: 'example' }
  | { kind: 'relic'; relicId: string }
  | { kind: 'workspace' }
  | { kind: 'seal' }
  | { kind: 'not-found'; pathname: string };

const NAVIGATION_EVENT = 'qm:navigate';

function normalizePathname(rawPath: string): string {
  if (rawPath.length === 0) {
    return '/';
  }
  if (rawPath === '/') {
    return '/';
  }
  return rawPath.replace(/\/+$/, '') || '/';
}

/**
 * Matches browser pathname without touching `window.location.hash`
 * so `#k=<BASE58_DEK>` remains exclusively reserved for the Family Pass key.
 */
export function matchAppRoute(pathname: string): AppRoute {
  const normalized = normalizePathname(pathname);
  if (normalized === '/') {
    return { kind: 'entry' };
  }
  if (normalized === '/example') {
    return { kind: 'example' };
  }
  if (normalized === '/workspace') {
    return { kind: 'workspace' };
  }
  if (normalized === '/seal') {
    return { kind: 'seal' };
  }
  if (normalized.startsWith('/r/')) {
    const segment = normalized.slice('/r/'.length);
    if (segment.length > 0 && !segment.includes('/')) {
      try {
        return { kind: 'relic', relicId: decodeURIComponent(segment) };
      } catch {
        return { kind: 'relic', relicId: segment };
      }
    }
  }
  return { kind: 'not-found', pathname: normalized };
}

export function navigateTo(to: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === to) {
    return;
  }
  window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

function subscribeToLocation(callback: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener('popstate', callback);
  window.addEventListener('hashchange', callback);
  window.addEventListener(NAVIGATION_EVENT, callback);
  return () => {
    window.removeEventListener('popstate', callback);
    window.removeEventListener('hashchange', callback);
    window.removeEventListener(NAVIGATION_EVENT, callback);
  };
}

function getPathnameSnapshot(): string {
  return typeof window !== 'undefined' ? window.location.pathname : '/';
}

function getHashSnapshot(): string {
  return typeof window !== 'undefined' ? window.location.hash : '';
}

function getSearchSnapshot(): string {
  return typeof window !== 'undefined' ? window.location.search : '';
}

export function useAppRoute(): AppRoute {
  const pathname = useSyncExternalStore(subscribeToLocation, getPathnameSnapshot, () => '/');
  return matchAppRoute(pathname);
}

export function useLocationHash(): string {
  return useSyncExternalStore(subscribeToLocation, getHashSnapshot, () => '');
}

export function useLocationSearch(): string {
  return useSyncExternalStore(subscribeToLocation, getSearchSnapshot, () => '');
}

export interface AppLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string;
}

export function AppLink({ to, onClick, ...rest }: AppLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigateTo(to);
  };

  return <a href={to} onClick={handleClick} {...rest} />;
}
