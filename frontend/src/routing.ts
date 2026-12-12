// routing.ts — Every page has an address.
//
// Addresses are real paths: /home, /docs/<slug>, /learn/<lesson>,
// /legal/privacy. A reload, a shared link and a crawler all get the page the
// address names, and the browser keeps a real history entry for Back and
// Forward. GitHub Pages serves the app for any path through a 404.html copy of
// the same document (scripts/spa-fallback.mjs), so a deep link works on a cold
// visit. Old links that still carry "#/..." are rewritten once, in
// adoptHashAddress().

export const TAB_ROUTES = ['home', 'docs', 'research', 'strategies', 'lab', 'markets', 'learn', 'settings', 'guide', 'notfound'] as const;

export type TabRoute = (typeof TAB_ROUTES)[number];
export type LegalRoute = 'privacy' | 'terms';

export const DOCS_PREFIX = '/docs/';
const DOCS_ROOT = '/docs';
export const LEARN_PREFIX = '/learn/';
export const LEARN_ROOT = '/learn';
const LEGAL_PREFIX = '/legal/';
const LAB_WORKSPACE_PREFIX = '/lab/';

const TAB_SET: ReadonlySet<string> = new Set(TAB_ROUTES);

export interface Route {
  tab: TabRoute;
  legal: LegalRoute | null;
}

const isLegal = (value: string): value is LegalRoute => value === 'privacy' || value === 'terms';

/** The path without a trailing slash, so "/docs/" and "/docs" are one page. */
export function cleanPath(pathname: string = window.location.pathname): string {
  const trimmed = pathname.replace(/\/index\.html$/, '/').replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * What the address bar is pointing at.
 *
 * The course is no longer offered, so /learn and everything under it reads as
 * Home: the page and its lessons are still in the code, but nothing links to
 * them. Any other path names no page, which is a 404 rather than a silent
 * drop on Home, because a researcher who mistypes a docs address wants to know
 * that the address is wrong.
 */
export function readLocation(pathname: string = cleanPath()): Route {
  if (pathname === DOCS_ROOT || pathname.startsWith(DOCS_PREFIX)) return { tab: 'docs', legal: null };
  if (pathname === LEARN_ROOT || pathname.startsWith(LEARN_PREFIX)) return { tab: 'home', legal: null };
  if (pathname === '/' || pathname === '') return { tab: 'home', legal: null };
  if (pathname === '/guide') return { tab: 'guide', legal: null };
  // Old address for the Markets page. The tab moved from /watchlist to
  // /markets; a saved link still lands on the same page.
  if (pathname === '/watchlist') return { tab: 'markets', legal: null };
  if (pathname.startsWith(LAB_WORKSPACE_PREFIX)) return { tab: 'lab', legal: null };

  if (pathname.startsWith(LEGAL_PREFIX)) {
    const kind = pathname.slice(LEGAL_PREFIX.length);
    if (isLegal(kind)) return { tab: 'home', legal: kind };
    return { tab: 'notfound', legal: null };
  }

  const match = /^\/([a-z-]+)$/.exec(pathname);
  if (match && TAB_SET.has(match[1])) return { tab: match[1] as TabRoute, legal: null };

  return { tab: 'notfound', legal: null };
}

export const pathForTab = (tab: string): string => `/${tab}`;
export const pathForLegal = (kind: LegalRoute): string => `${LEGAL_PREFIX}${kind}`;

/** The workspace id when the address is /lab/<id>, otherwise null. */
export function labWorkspaceIdFromPath(pathname: string = cleanPath()): string | null {
  if (!pathname.startsWith(LAB_WORKSPACE_PREFIX)) return null;
  const id = pathname.slice(LAB_WORKSPACE_PREFIX.length).trim();
  return id || null;
}

export const pathForLabWorkspace = (workspaceId: string): string => `${LAB_WORKSPACE_PREFIX}${workspaceId}`;

/** True when the path names a page we have. Unknown paths show the 404 page
    at their own address, so nothing has to be replaced. */
export function isKnownPath(pathname: string = cleanPath()): boolean {
  if (pathname === DOCS_ROOT || pathname.startsWith(DOCS_PREFIX)) return true;
  if (pathname === '/watchlist') return true;
  if (pathname === LEARN_ROOT || pathname.startsWith(LEARN_PREFIX)) return true;
  if (pathname.startsWith(LAB_WORKSPACE_PREFIX)) return pathname.length > LAB_WORKSPACE_PREFIX.length;
  if (pathname.startsWith(LEGAL_PREFIX)) return isLegal(pathname.slice(LEGAL_PREFIX.length));
  const match = /^\/([a-z-]+)$/.exec(pathname);
  return Boolean(match && TAB_SET.has(match[1]));
}

/** Fired on every in-app navigation, so pages can react without a reload. */
export const ROUTE_EVENT = 'sltp:navigate';

/**
 * Moves to `path` as one more history entry (or replaces the current one).
 * Back and Forward fire `popstate`; an in-app move fires ROUTE_EVENT, so every
 * listener reads the address the same way whether a person or the app moved.
 */
export function navigate(path: string, replace = false): void {
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === path) return;
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/**
 * Rewrites an old "#/docs/introduction" address to its path once, so a link
 * shared before this change still lands on the page it named.
 */
export function adoptHashAddress(): boolean {
  const hash = window.location.hash;
  if (!hash.startsWith('#/')) return false;
  history.replaceState(null, '', hash.slice(1));
  return true;
}
