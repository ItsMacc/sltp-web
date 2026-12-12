// lib/marketsFollows.ts — followed strategies and per-strategy settings.
//
// Frontend-only for phase 1. Keys carry the account id so one person's
// follows stay off another person's screen on a shared machine.
// A nightly backend job will replace the signal half later; the settings
// shape here already matches that plan so migration is a copy.

export type MarketsUniverseMode = 'watchlist_only' | 'strategy_universe' | 'union';
export type MarketsRebalanceScope = 'all' | 'strategy_only';

export interface MarketsFollowSettings {
  enabled: boolean;
  universe_mode: MarketsUniverseMode;
  rebalance_on: boolean;
  rebalance_scope: MarketsRebalanceScope;
  protect_watchlist: boolean;
  extra_symbols: string;
}

export const DEFAULT_FOLLOW_SETTINGS: MarketsFollowSettings = {
  enabled: false,
  universe_mode: 'watchlist_only',
  rebalance_on: false,
  rebalance_scope: 'strategy_only',
  protect_watchlist: true,
  extra_symbols: '',
};

const PREFIX = 'sltp_markets_follows.';

function keyFor(userId?: string | null): string {
  return `${PREFIX}${userId || 'signed-out'}`;
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode: the page works for the visit, it just forgets.
  }
}

function cleanSettings(value: unknown): MarketsFollowSettings {
  const base = { ...DEFAULT_FOLLOW_SETTINGS };
  if (!value || typeof value !== 'object') return base;
  const row = value as Partial<MarketsFollowSettings>;
  return {
    enabled: row.enabled === true,
    universe_mode:
      row.universe_mode === 'strategy_universe' || row.universe_mode === 'union'
        ? row.universe_mode
        : 'watchlist_only',
    rebalance_on: row.rebalance_on === true,
    rebalance_scope: row.rebalance_scope === 'all' ? 'all' : 'strategy_only',
    protect_watchlist: row.protect_watchlist !== false,
    extra_symbols: typeof row.extra_symbols === 'string' ? row.extra_symbols : '',
  };
}

/** All follow settings for this account, keyed by strategy id. */
export function loadMarketsFollows(userId?: string | null): Record<string, MarketsFollowSettings> {
  const data = readJson(keyFor(userId));
  if (!data || typeof data !== 'object') return {};
  const out: Record<string, MarketsFollowSettings> = {};
  for (const [id, row] of Object.entries(data as Record<string, unknown>)) {
    out[id] = cleanSettings(row);
  }
  return out;
}

export function saveMarketsFollows(
  userId: string | null | undefined,
  follows: Record<string, MarketsFollowSettings>,
): void {
  writeJson(keyFor(userId), follows);
}

export const MARKETS_FOLLOWS_PREFIX = PREFIX;
