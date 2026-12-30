import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export type AppRoute =
  | { kind: 'entry' }
  | { kind: 'example' }
  | { kind: 'relic'; relicId: string }
  | { kind: 'workspace' }
  | { kind: 'seal' }
  | { kind: 'not-found'; pathname: string };

const NAVIGATION_EVENT = 'qm:navigate';

/**
 * Normalizes a Vite `BASE_URL` or deployment subpath into either `'/'` or `'/subpath/'`.
 */
export function normalizeBasePath(rawBase?: string): string {
  const trimmed = rawBase?.trim();
  if (trimmed === undefined || trimmed.length === 0 || trimmed === '/' || trimmed === './') {
    return '/';
  }
  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  return stripped.length > 0 ? `/${stripped}/` : '/';
}

export function getAppBasePath(): string {
  return normalizeBasePath(import.meta.env.BASE_URL);
}

function normalizePathname(rawPath: string): string {
  if (rawPath.length === 0 || rawPath === '/') {
    return '/';
  }
  const prefixed = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return prefixed.replace(/\/+$/, '') || '/';
}

/**
 * Strips the configured deployment `basePath` (e.g. `'/quiet-monument/'`) from a browser
 * pathname so routes match identically at root `'/'` and under static subpaths.
 */
export function stripBasePath(pathname: string, basePath: string = getAppBasePath()): string {
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedPath = normalizePathname(pathname);
  if (normalizedBase === '/') {
    return normalizedPath;
  }

  const baseWithoutTrailingSlash = normalizedBase.slice(0, -1);
  if (normalizedPath === baseWithoutTrailingSlash) {
    return '/';
  }
  if (normalizedPath.startsWith(normalizedBase)) {
    return normalizePathname(normalizedPath.slice(baseWithoutTrailingSlash.length));
  }
  return normalizedPath;
}

/**
 * Resolves an internal app route (e.g. `'/'`, `'/example'`, `'/r/1#k=...'`, `'/workspace?draft=1'`)
 * against the active deployment `basePath` while strictly preserving `?query` and `#k=...` fragments.
 */
export function resolveAppHref(to: string, basePath: string = getAppBasePath()): string {
  const normalizedBase = normalizeBasePath(basePath);

  const queryIdx = to.indexOf('?');
  const hashIdx = to.indexOf('#');
  let splitIdx = -1;
  if (queryIdx !== -1 && hashIdx !== -1) {
    splitIdx = Math.min(queryIdx, hashIdx);
  } else if (queryIdx !== -1) {
    splitIdx = queryIdx;
  } else if (hashIdx !== -1) {
    splitIdx = hashIdx;
  }

  const rawRoutePath = splitIdx === -1 ? to : to.slice(0, splitIdx);
  const suffix = splitIdx === -1 ? '' : to.slice(splitIdx);
  const routePath = rawRoutePath.length === 0 ? '/' : rawRoutePath.startsWith('/') ? rawRoutePath : `/${rawRoutePath}`;

  if (normalizedBase === '/') {
    return `${routePath}${suffix}`;
  }

  const baseWithoutTrailingSlash = normalizedBase.slice(0, -1);
  if (routePath === baseWithoutTrailingSlash || routePath.startsWith(normalizedBase)) {
    return `${routePath}${suffix}`;
  }
  if (routePath === '/') {
    return `${normalizedBase}${suffix}`;
  }
  return `${baseWithoutTrailingSlash}${routePath}${suffix}`;
}

/**
 * Builds the canonical base URL (origin + optional subpath, no trailing slash) for
 * constructing shareable Family Pass URLs and QR codes (`<origin><subpath>/r/<id>#k=<DEK>`).
 */
export function getAppBaseOriginUrl(
  origin?: string,
  basePath: string = getAppBasePath(),
): string {
  const rawOrigin =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : 'https://quietmonument.app');
  const cleanOrigin = rawOrigin.replace(/\/+$/, '');
  const normalizedBase = normalizeBasePath(basePath);
  if (normalizedBase === '/') {
    return cleanOrigin;
  }
  return `${cleanOrigin}${normalizedBase.slice(0, -1)}`;
}

/**
 * Matches browser pathname without touching `window.location.hash`
 * so `#k=<BASE58_DEK>` remains exclusively reserved for the Family Pass key.
 */
export function matchAppRoute(pathname: string, basePath: string = getAppBasePath()): AppRoute {
  const normalized = stripBasePath(pathname, basePath);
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
  const resolved = resolveAppHref(to);
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === resolved) {
    return;
  }
  window.history.pushState(null, '', resolved);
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
  const resolvedHref = resolveAppHref(to);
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

  return <a href={resolvedHref} onClick={handleClick} {...rest} />;
}
