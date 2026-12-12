// dataLink.ts — one signed R2 link per archive key, shared by every reader.
//
// The bucket's custom domain answers anyone, so the site never downloads
// from it straight. It asks the backend first: GET /api/data/link signs one
// key for 60 seconds, and the download (full or Range) uses that link. The
// reply is ~350 bytes, and one link is reused for every read of its key
// until it is close to expiring.
//
// The caller's login is the Supabase session token the browser already
// holds. Without one there is nothing to sign with, so the reader is told
// to sign in instead of getting a network error.

import { getSessionToken } from './session';

/** The backend's base URL. One definition: lib/api.ts re-exports it. */
export const API_BASE = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

/** Thrown when there is no login to sign a download with. Pages show this
    as "sign in", not as a broken download. */
export class SignInRequiredError extends Error {
  constructor() {
    super('Sign in to load market data.');
    this.name = 'SignInRequiredError';
  }
}

interface LinkEntry {
  url: string;
  /** Local time the link stops being handed out (well inside its expiry). */
  validUntil: number;
}

const links = new Map<string, LinkEntry>();
/** Mints in flight, so one key never fires two link requests at once. */
const inflight = new Map<string, Promise<string>>();

/** The backend's link route, without the key. */
export const DATA_LINK_PATH = '/api/data/link';

/**
 * A fresh-enough signed URL for one archive key (META/manifest.json,
 * MARKET_DATA/...). Minted with the reader's login, reused until it is
 * close to expiring, then minted again.
 */
export async function getDataUrl(key: string): Promise<string> {
  const known = links.get(key);
  if (known && Date.now() < known.validUntil) return known.url;
  const job = inflight.get(key) ?? mintLink(key).finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

/** Credentials the Python worker's fetch bridge needs: the API it asks for
    links, and the current login (null when signed out). Best-effort: a
    missing login only fails a download the main-thread sync did not already
    cover, and then with a sign-in message. */
export async function linkCredentials(): Promise<{ apiBase: string; token: string | null }> {
  let token: string | null = null;
  try {
    token = await getSessionToken();
  } catch {
    token = null;
  }
  return { apiBase: API_BASE, token };
}

async function mintLink(key: string): Promise<string> {
  let token: string | null = null;
  try {
    token = await getSessionToken();
  } catch {
    token = null;
  }
  if (!token) {
    links.delete(key);
    throw new SignInRequiredError();
  }
  const res = await fetch(`${API_BASE}${DATA_LINK_PATH}?key=${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    links.delete(key);
    throw new SignInRequiredError();
  }
  if (!res.ok) {
    throw new Error(`Market downloads are unavailable right now (${res.status}).`);
  }
  const body = (await res.json()) as { url?: unknown; expires_in?: unknown };
  if (typeof body.url !== 'string' || !body.url) {
    throw new Error('The download link came back in a shape this build does not read.');
  }
  const ttl = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
  links.set(key, { url: body.url, validUntil: Date.now() + Math.max(0, ttl - 30) * 1000 });
  return body.url;
}

/** Forget every link (sign-out cleanup), so the next login mints its own. */
export function clearDataLinks(): void {
  links.clear();
}
