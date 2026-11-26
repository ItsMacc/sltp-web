// scenario.ts — Draw a real tape from the archive, or a practice one if the
// archive cannot be read.

import { chunkKeysForRange, getTickerDirectory, queryMarketData } from '../store';
import type { TickerInfo } from '../store';
import { ensureFile, ensureManifest, getChunkFile } from '../store/sync';
import { getFile } from '../store/opfs';
import { readBars, readCatalog } from '../store/parquet';
import type { Bar } from '../components/Chart';
import { WINDOW_DAYS } from './engine';
import { markUsed } from './storage';
import type { Scenario } from './types';

const CANDIDATES = 4;
const QUERY_TIMEOUT_MS = 15_000;
const LOOKBACK_DAYS = 240;
const CATALOG_KEY = 'MARKET_DATA/symbol_catalog.parquet';

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} took too long to load.`));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

async function directoryOnMainThread(): Promise<TickerInfo[]> {
  await ensureManifest();
  await ensureFile(CATALOG_KEY);
  const file = await getFile(CATALOG_KEY);
  if (!file) throw new Error('Ticker catalog vanished after download');
  const entries = await readCatalog(file);
  return entries as unknown as TickerInfo[];
}

async function directory(): Promise<TickerInfo[]> {
  try {
    return await withTimeout(getTickerDirectory(), 10_000, 'The ticker list');
  } catch {
    return directoryOnMainThread();
  }
}

async function barsOnMainThread(
  symbol: string,
  start: string,
  end: string,
): Promise<Bar[]> {
  await ensureManifest();
  const keys = chunkKeysForRange(start, end);
  if (keys.length === 0) throw new Error('No market file covers this tape.');
  const byDate = new Map<string, Bar>();
  for (const key of keys) {
    const file = await getChunkFile(key);
    const { rows } = await readBars(file, symbol);
    for (const row of rows) {
      if (row.date >= start && row.date <= end) byDate.set(row.date, row);
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

async function barsFor(symbol: string, start: string, end: string): Promise<Bar[]> {
  try {
    return await withTimeout(
      queryMarketData(symbol, start, end),
      QUERY_TIMEOUT_MS,
      `The tape for ${symbol}`,
    );
  } catch {
    return barsOnMainThread(symbol, start, end);
  }
}

function usable(ticker: TickerInfo): boolean {
  return (
    ticker.universe === 'US' &&
    /^[A-Z][A-Z0-9.-]{0,5}$/.test(ticker.ticker) &&
    Boolean(ticker.name)
  );
}

/**
 * Draws a random US listing that has enough recent bars, then chooses a random
 * thirty-session window with at least twenty warm-up sessions behind it.
 * Used symbols are skipped until the pool runs out.
 */
export async function loadRealScenario(
  used: Set<string>,
  allowRepeat: boolean,
): Promise<Scenario> {
  const all = (await directory()).filter(usable);
  if (all.length === 0) throw new Error('The ticker list is empty.');

  let pool = all.filter((ticker) => allowRepeat || !used.has(ticker.ticker));
  if (pool.length === 0) pool = all;

  const end = isoDaysAgo(0);
  const start = isoDaysAgo(LOOKBACK_DAYS);
  let lastError: unknown = null;

  for (const ticker of shuffled(pool).slice(0, CANDIDATES)) {
    try {
      const bars = await barsFor(ticker.ticker, start, end);
      if (bars.length < WINDOW_DAYS + 25) continue;

      const maxStart = bars.length - WINDOW_DAYS;
      const minStart = 25;
      if (maxStart <= minStart) continue;
      const windowStart = minStart + Math.floor(Math.random() * (maxStart - minStart + 1));
      const windowBars = bars.slice(0, windowStart + WINDOW_DAYS);

      markUsed(ticker.ticker);
      return {
        id: `${ticker.ticker}-${bars[windowStart]!.date}`,
        symbol: ticker.ticker,
        name: ticker.name,
        real: true,
        bars: windowBars,
        windowStart,
        windowLength: WINDOW_DAYS,
      };
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError instanceof Error) throw lastError;
  throw new Error('No tape in the archive had enough history for this lesson.');
}

function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function practiceDates(count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date();
  while (dates.length < count) {
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) {
      const year = cursor.getFullYear();
      const month = String(cursor.getMonth() + 1).padStart(2, '0');
      const date = String(cursor.getDate()).padStart(2, '0');
      dates.unshift(`${year}-${month}-${date}`);
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return dates;
}

/** A generated tape for a browser with no archive. Clearly labelled. */
export function practiceScenario(): Scenario {
  const random = makeRandom(Date.now() % 1_000_000_007);
  const dates = practiceDates(170);
  const bars: Bar[] = [];
  let previousClose = 55 + random() * 75;

  for (const date of dates) {
    const drift = (random() - 0.47) * 0.028;
    const open = Math.max(1, previousClose * (1 + (random() - 0.5) * 0.012));
    const close = Math.max(1, open * (1 + drift));
    const high = Math.max(open, close) * (1 + random() * 0.012);
    const low = Math.min(open, close) * (1 - random() * 0.012);
    bars.push({
      date,
      open: Math.round(open * 100) / 100,
      high: Math.round(high * 100) / 100,
      low: Math.round(low * 100) / 100,
      close: Math.round(close * 100) / 100,
      volume: Math.round(900_000 * (0.5 + random() * 2)),
    });
    previousClose = close;
  }

  const windowStart = bars.length - WINDOW_DAYS;
  return {
    id: `practice-${Date.now()}`,
    symbol: 'PRACTICE',
    name: 'Practice tape',
    real: false,
    bars,
    windowStart,
    windowLength: WINDOW_DAYS,
  };
}
