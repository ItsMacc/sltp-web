// sync.ts — the background download sequence plus where files come from.
//
// Files never come straight from the bucket: every read goes through a
// signed link the backend mints for the reader's login (lib/dataLink.ts).
// One link is good for 60 seconds and covers full and Range reads alike,
// and a link is reused for its key until it is close to expiring. Without a
// login there is nothing to sign with, so a signed-out boot is told to sign
// in instead of downloading.
//
// First visit: check the manifest, fetch the small head, and fetch every
// bundle the plan holds. A plan is one of two (plan.ts): Basic keeps the newest
// five-year block of each market, Full archive keeps every block. Every later boot
// reconciles the plan against the manifest by byte count and fetches only what
// is missing or changed; a daily update rewrites the open bundle, so a second
// visit is cheaper than the first. The plan is the only thing that can grow or
// shrink the cache.
// Progress is published to subscribers, so any page can show
// "downloading…" while charts already paint what has landed.
//
// The plan is why "N of M files" always reads true: totalFiles counts the
// plan's bars, and loadedFiles can only ever hold plan keys (plus nothing
// else — sidecars ride along but are never counted).
//
// Layout (sltp 0.1.47):
//   META/manifest.json
//   MARKET_DATA/symbol_catalog.parquet      every market, one table
//   MARKET_DATA/fx.parquet                  daily FX to USD, one column per currency
//   MARKET_DATA/DAILY/US/1998-2002.bin      one bundle per five-year block
//   MARKET_DATA/DAILY/INTERNATIONAL/….bin   all international markets, one bundle per block
//   MARKET_DATA/DAILY/<market>/actions.parquet
//
// A bundle carries its own header, so the file name is only a label: the
// chunk plan reads the span out of the name and never depends on a fixed
// chunk size. That is what lets 2028-2032 arrive without a code change.
//
// Cost model, measured Dec 2026: the newest block of each market is ~363MB and
// the whole archive is ~1.4GB. Boot stores the plan's bundles, so a chart or a
// backtest reads what is already on disk; Basic holds the newest block and
// Full archive holds every block. A chart of a range outside the plan still
// Range-reads its ticker out of a published bundle (remoteBars.ts).

import { useSyncExternalStore } from 'react';
import { IS_MOBILE } from './device';
import {
  choosePlan,
  planBytes,
  planFloor,
  planKeys,
  readStoredPlan,
  storePlan,
  type DataPlan,
} from './plan';
import { getDataUrl } from '../../lib/dataLink';
import { writeWithSyncAccess } from './opfsWrite';
import {
  deleteFile,
  fileSize,
  removeDir,
  getFile,
  hasFile,
  listFiles,
  opfsSupported,
  putFile,
  putFileInMemory,
  putFileStream,
  readVersion,
  requestPersistentStorage,
  writeVersion,
} from './opfs';
import {
  readStoredUserSettings,
  readUpdateHorizon,
  updateHorizonDays,
  type UpdateHorizon,
} from '../../lib/settings';

export type SyncPhase =
  | 'idle'
  | 'checking'
  | 'priority'
  | 'prefetch'
  | 'ready'
  | 'degraded'
  | 'error';

export interface SyncStatus {
  phase: SyncPhase;
  /** Published dataset version (null until the first manifest lands). */
  version: string | null;
  /** The publisher's "last written" date, when the manifest carries one. */
  datasetDate: string | null;
  /** The plan this device holds: the newest block, or every block. */
  plan: DataPlan;
  /** True when the device picked the plan, so the UI can say so. */
  planAuto: boolean;
  /** Oldest session the plan can read (null until the manifest lands). */
  planFloor: string | null;
  /** Bytes the plan holds once every file in it is on disk. */
  planBytes: number;
  /** Free bytes this browser reported at the last boot, or null. */
  storageFree: number | null;
  /** Chunk keys on disk, newest first — always a subset of the plan. */
  loadedFiles: string[];
  /** Planned bar files in the current manifest (what "of M" counts). */
  totalFiles: number;
  bytesLoaded: number;
  bytesTotal: number;
  /** Metered link: priority fetched, older years wait for prefetchOlder(). */
  olderDeferred: boolean;
  error: string | null;
  /** Set when the gate refused a download: the month's allowance is spent. */
  paused: SyncPause | null;
}

/** What the gate said when it closed, in the words the toast and the FAQ share. */
export interface SyncPause {
  message: string;
}

const INITIAL: SyncStatus = {
  phase: 'idle',
  version: null,
  datasetDate: null,
  plan: 'basic',
  planAuto: true,
  planFloor: null,
  planBytes: 0,
  storageFree: null,
  loadedFiles: [],
  totalFiles: 0,
  bytesLoaded: 0,
  bytesTotal: 0,
  olderDeferred: false,
  error: null,
  paused: null,
};

let status: SyncStatus = { ...INITIAL };
const listeners = new Set<() => void>();

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  listeners.forEach((fn) => fn());
}

export function getSyncStatus(): SyncStatus {
  return status;
}

function subscribeSyncStatus(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** React binding for the background sequence. Re-renders on progress. */
export function useMarketSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
}

/** This browser's copy of the version marker's key. Read through a signed
    link: the marker is rewritten in place, so it must never be cached. */
export const VERSION_KEY = 'META/version.txt';

/**
 * Bundles at or above this size are written through the worker's synchronous
 * handle first on WebKit. createWritable() is the path that fails on a file
 * this big, and each failure there costs a second full download.
 */
const SYNC_ACCESS_FIRST_BYTES = 48 * 1024 * 1024;

/** WebKit — Safari and every browser on iOS — the engine WebKit path exists for. */
function isWebKit(): boolean {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /AppleWebKit/.test(agent) && !/Chrome|Chromium|Edg|OPR|Android/.test(agent);
}

/** Small file naming which chunks exist and what data version they belong to. */
export const MANIFEST_KEY = 'META/manifest.json';

/** Every bar bundle lives under this prefix, one directory per market. */
export const DAILY_PREFIX = 'MARKET_DATA/DAILY/';

/** One table of every symbol in every market, and the daily FX table. */
export const CATALOG_KEY = 'MARKET_DATA/symbol_catalog.parquet';
export const FX_KEY = 'MARKET_DATA/fx.parquet';

/** Corporate actions sit beside each market's bundles. */
const ACTIONS_NAME = 'actions.parquet';

/** The two bundle markets the archive publishes. */
export type BarMarket = 'US' | 'INTERNATIONAL';

/** Which market a bundle belongs to: `MARKET_DATA/DAILY/US/x.bin` -> US. */
export function marketOf(key: string): BarMarket | null {
  if (!key.startsWith(DAILY_PREFIX)) return null;
  const market = key.slice(DAILY_PREFIX.length).split('/')[0];
  return market === 'US' || market === 'INTERNATIONAL' ? market : null;
}

export interface ManifestFile {
  key: string;
  bytes: number;
  rows: number;
  row_groups: number;
  first_session: string | null;
  last_session: string | null;
}

export interface Manifest {
  version: string;
  /** When the publisher last wrote the dataset, e.g. "2026-11-13". Older
      manifests only carry `version`, which is itself a date. */
  updated?: string;
  files: ManifestFile[];
}

/**
 * The bucket's own version marker, a few bytes. Read before trusting a local
 * copy: a repair (a tail trimmed, a bundle rewritten) is republished under a
 * new version, and a cache that only compares itself against itself would
 * keep the broken bytes until the horizon ran out.
 *
 * Null when the request fails, so an offline boot still answers from its own
 * copy rather than throwing the cache away.
 */
export async function fetchPublishedVersion(): Promise<string | null> {
  try {
    // A signed link, never cached: the marker is a few bytes and an edge
    // that held the previous copy must not be the reason a repaired dataset
    // looks current.
    const url = await getDataUrl(VERSION_KEY);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.text()).trim() || null;
  } catch {
    return null;
  }
}

/** The published dataset version, e.g. "2026-11-11". A few bytes. */
export async function fetchManifest(): Promise<Manifest> {
  // The manifest is rewritten in place and its link carries the proof, so
  // the URL itself must not be cached: an edge holding the previous copy
  // served a repaired dataset's manifest for hours, and every reload
  // rebuilt a cache that overlapped itself. `no-store` keeps the tiny read
  // honest; the bundles below are fetched through their own links.
  const url = await getDataUrl(MANIFEST_KEY);
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Manifest fetch failed (${res.status})`);
  const manifest = (await res.json()) as Manifest;
  if (!manifest?.version || !Array.isArray(manifest.files)) {
    throw new Error('Manifest had an unexpected shape');
  }
  return manifest;
}

/** This device's copy of the manifest, so a boot inside the update horizon can
    decide from disk without asking the gate anything. */
const LOCAL_MANIFEST = 'manifest.json';
let localManifest: Manifest | null = null;

/** The manifest this browser last synced, or null on a device with no cache. */
export async function readLocalManifest(): Promise<Manifest | null> {
  if (localManifest) return localManifest;
  try {
    const file = await getFile(LOCAL_MANIFEST);
    if (!file) return null;
    const parsed = JSON.parse(await file.text()) as Manifest;
    if (!parsed?.version || !Array.isArray(parsed.files)) return null;
    localManifest = parsed;
    return parsed;
  } catch {
    return null;
  }
}

async function writeLocalManifest(manifest: Manifest): Promise<void> {
  localManifest = manifest;
  try {
    await putFile(
      LOCAL_MANIFEST,
      new Blob([JSON.stringify(manifest)], { type: 'application/json' }),
    );
  } catch {
    // A cache that cannot hold the manifest still works; the next boot just
    // checks the gate again instead of deciding from disk.
  }
}

/** The date the publisher stamped on a dataset, for the horizon comparison. */
export function manifestUpdated(manifest: Manifest): string | null {
  const stamp = manifest.updated ?? manifest.version;
  return /^\d{4}-\d{2}-\d{2}$/.test(stamp) ? stamp : null;
}

/** Days between the publisher's stamp and today, or null when unreadable. */
export function manifestAgeDays(manifest: Manifest, today = new Date()): number | null {
  const stamp = manifestUpdated(manifest);
  if (!stamp) return null;
  const then = Date.parse(`${stamp}T00:00:00Z`);
  if (Number.isNaN(then)) return null;
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.max(0, Math.floor((start - then) / 86_400_000));
}

/** True when the local copy is old enough that the next boot should check. */
export function horizonDue(manifest: Manifest, horizon: UpdateHorizon, today = new Date()): boolean {
  const age = manifestAgeDays(manifest, today);
  return age === null || age >= updateHorizonDays(horizon);
}

/**
 * The URL the browser downloads one file from: a signed link for the key,
 * minted with the reader's login and reused until it is close to expiring.
 * The signature covers the exact URL, so nothing may be appended to it.
 * Range reads reuse the same link.
 */
export async function resolveFileUrl(key: string): Promise<string> {
  return getDataUrl(key);
}

/**
 * "1998-2002.bin" -> [1998, 2002]; a single-year "2019.bin" -> [2019, 2019];
 * anything else null (the actions sidecar, the catalog, the FX table). The
 * span is read from the name only for planning; the bundle's own header is
 * the authority on which sessions it holds.
 */
export function chunkRange(key: string): [number, number] | null {
  const range = /(\d{4})-(\d{4})\.bin$/.exec(key);
  if (range) return [Number(range[1]), Number(range[2])];
  const single = /(\d{4})\.bin$/.exec(key);
  if (single) return [Number(single[1]), Number(single[1])];
  return null;
}

/** Bar bundles only: one .bin per market per block, never a sidecar. */
function barKeys(files: ManifestFile[]): string[] {
  return files
    .map((f) => f.key)
    .filter((key) => key.startsWith(DAILY_PREFIX) && key.endsWith('.bin'));
}

/** True when a manifest key is a bar bundle the plan may hold. */
function isBarKey(key: string): boolean {
  return key.startsWith(DAILY_PREFIX) && key.endsWith('.bin');
}

/**
 * The bar keys this browser plans to hold, newest first. Basic keeps the
 * newest block of each market plus the tail; Full archive keeps everything.
 * Sidecars are outside the plan — they always download with the head.
 */
export function planKeysNewestFirst(files: ManifestFile[], plan: DataPlan): string[] {
  return newestFirst(planKeys(files, plan));
}

/** The plan this device holds. Read from disk on every call so a change takes
    effect in this session without a reload. */
export function getDataPlan(): DataPlan {
  return status.plan;
}

/** Oldest session the current plan can read, or null before the manifest. */
export function getPlanFloor(): string | null {
  return status.planFloor;
}

/** The plan a device starts on: the reader's choice, else the size check. */
async function resolvePlan(
  manifest: Manifest,
): Promise<{ plan: DataPlan; auto: boolean; freeBytes: number | null }> {
  const chosen = readStoredPlan();
  const freeBytes = await freeStorageBytes();
  if (chosen) return { plan: chosen, auto: false, freeBytes };
  const plan = choosePlan({
    mobile: IS_MOBILE,
    freeBytes,
    archiveBytes: planBytes(manifest.files, 'complete'),
  });
  return { plan, auto: true, freeBytes };
}

/** The active plan's keys (null until the first manifest lands). Queries
    intersect their chunk choice with this, so a phone never fetches outside
    its five-year plan and a desktop never fetches the actions sidecar as bars. */
let activePlan: string[] | null = null;

export function getActivePlan(): string[] | null {
  return activePlan;
}

/** Adds a key to loadedFiles unless it is already counted. Plan keys only:
    a sidecar (catalog, FX, actions) rides along with the download but is not
    history, so counting it pushed "N of M" past M — 12 bundles plus the four
    sidecars read as "16 of 12". The plan is the only authority here, so a
    lookup is cheaper than trusting every caller to pass the right flag. */
function markLoaded(key: string): void {
  if (activePlan && !activePlan.includes(key)) return;
  if (status.loadedFiles.includes(key)) return;
  setStatus({ loadedFiles: newestFirst([...status.loadedFiles, key]) });
}

/**
 * Which bar files overlap [start, end]. Mirrors the engine's bar_files_for:
 * chunks whose filename years overlap the range, plus the `recent` tail when
 * the range reaches the newest chunk. Undefined start/end means open.
 */
export function keysForRange(
  files: ManifestFile[],
  start?: string,
  end?: string,
): string[] {
  const keys = barKeys(files);
  if (start == null && end == null) return keys;

  const firstYear = start == null ? null : Number(start.slice(0, 4));
  const lastYear = end == null ? null : Number(end.slice(0, 4));

  const chunks: { low: number; high: number; key: string }[] = [];
  const others: string[] = [];
  for (const key of keys) {
    const range = chunkRange(key);
    if (!range) {
      others.push(key);
      continue;
    }
    chunks.push({ low: range[0], high: range[1], key });
  }
  if (chunks.length === 0) return keys;

  const selected = chunks
    .filter(
      ({ low, high }) =>
        (firstYear == null || high >= firstYear) &&
        (lastYear == null || low <= lastYear),
    )
    .map(({ key }) => key);

  const newest = Math.max(...chunks.map(({ high }) => high));
  if (lastYear == null || lastYear >= newest) selected.push(...others);
  return selected;
}

/** Newest chunk first — the paint-as-you-go order for queries and prefetch. */
export function newestFirst(keys: string[]): string[] {
  return [...keys].sort((a, b) => {
    const ra = chunkRange(a);
    const rb = chunkRange(b);
    if (!ra && !rb) return a < b ? -1 : 1;
    if (!ra) return -1;
    if (!rb) return 1;
    if (rb[1] !== ra[1]) return rb[1] - ra[1];
    // The same block in both markets: US first, then alphabetically, so the
    // paint order is stable across boots.
    const ma = marketOf(a) === 'US' ? 0 : 1;
    const mb = marketOf(b) === 'US' ? 0 : 1;
    if (ma !== mb) return ma - mb;
    return a < b ? -1 : 1;
  });
}

let manifestCache: Manifest | null = null;
let manifestPromise: Promise<Manifest> | null = null;
let bootPromise: Promise<void> | null = null;
/** Keys already counted in bytesTotal (denominator counts each file once). */
const counted = new Set<string>();
/** Downloads currently in flight, so boot and on-demand queries share one. */
const inflight = new Map<string, Promise<void>>();

/** Adds a file's bytes to the progress denominator exactly once. */
function countBytes(entry: ManifestFile): void {
  if (counted.has(entry.key)) return;
  counted.add(entry.key);
  setStatus({ bytesTotal: status.bytesTotal + entry.bytes });
}

/** Manifest of the current boot (null until the first check completes). */
export function getManifest(): Manifest | null {
  return manifestCache;
}

/**
 * Fetches only the manifest and installs the plan. Search calls this directly:
 * the ticker catalog is 0.4MB, and waiting for the 30MB priority pair before
 * showing suggestions is what made the first search feel frozen.
 */
/**
 * Re-reads the manifest after the gate refused a versioned path. The gate only
 * serves `/v/<version>/` for the version the bucket publishes today, so a tab
 * that booted moments before a daily update holds a manifest whose URLs now
 * 404. Dropping the local copy forces a real fetch; one refresh is enough,
 * because the retry uses the new version's URL.
 */
export async function refreshManifest(): Promise<Manifest> {
  manifestCache = null;
  manifestPromise = null;
  localManifest = null;
  await deleteFile(LOCAL_MANIFEST);
  return ensureManifest();
}

/**
 * True when a manifest describes the five-year, multi-market archive this
 * build reads (`MARKET_DATA/DAILY/<market>/YYYY-YYYY.bin`).
 *
 * A cache written before the layout change still has a `version.txt` that
 * matches its own manifest, so freshness alone would trust per-year keys this
 * reader never opens and plan zero downloads. The shape is the check.
 */
function manifestIsCurrentLayout(manifest: Manifest): boolean {
  const markets = new Set<BarMarket>();
  let bars = 0;
  for (const file of manifest.files) {
    const market = marketOf(file.key);
    if (market === null) continue;
    if (chunkRange(file.key) === null) continue;
    markets.add(market);
    bars += 1;
  }
  return bars > 0 && markets.has('US') && markets.has('INTERNATIONAL');
}

/** The update horizon, read once per call: a setting changed in another tab
    applies on the next boot, not mid-download. */
function currentUpdateHorizon(): UpdateHorizon {
  return readUpdateHorizon(readStoredUserSettings());
}

/**
 * The manifest this boot will work from.
 *
 * Inside the update horizon the device answers from its own copy and sends the
 * gate nothing, which is what keeps the monthly read allowance quiet. Past it
 * the manifest is fetched again; if the version moved, only the files whose
 * byte count changed are downloaded (a daily publish rewrites the recent tail
 * and sometimes the actions sidecar).
 */
export async function ensureManifest(): Promise<Manifest> {
  if (manifestCache) return manifestCache;
  if (!manifestPromise) {
    manifestPromise = (async () => {
      const stored = await readVersion();
      const local = await readLocalManifest();
      const horizon = currentUpdateHorizon();
      // The local copy is only good while it is still what the bucket
      // publishes. Its own version marker cannot tell us that: a repair
      // edits the manifest in place, so the copy keeps looking self-consistent.
      const published = local !== null ? await fetchPublishedVersion() : null;
      const fresh =
        local !== null &&
        stored === local.version &&
        !horizonDue(local, horizon) &&
        manifestIsCurrentLayout(local) &&
        (published === null || published === local.version);
      const manifest = fresh ? local : await fetchManifest();
      if (!fresh) await writeLocalManifest(manifest);
      manifestCache = manifest;
      setStatus({
        version: manifest.version,
        datasetDate: manifestUpdated(manifest),
      });
      return manifest;
    })().finally(() => {
      manifestPromise = null;
    });
  }
  return manifestPromise;
}

/**
 * The small files every visit needs: the ticker catalog, the FX table, each
 * market's actions and the recent tails. Together they are about 16MB, and
 * they make search, quotes and the newest sessions work at once.
 *
 * Bar bundles are deliberately not here. A chart reads its own ticker's run
 * out of the published bundle with Range requests, and a run downloads only
 * the bundles its dates overlap. Pre-fetching them here meant every first
 * visit pulled up to 1.4GB, which is what gave up on phones and small laptops.
 */
function headKeys(files: ManifestFile[]): string[] {
  const head: string[] = [];
  const names = new Set(files.map((file) => file.key));
  for (const key of [CATALOG_KEY, FX_KEY]) if (names.has(key)) head.push(key);
  for (const key of names) if (key.endsWith(`/${ACTIONS_NAME}`)) head.push(key);
  head.push(...newestFirst(barKeys(files).filter((key) => chunkRange(key) === null)));
  return head;
}

/** Three downloads at a time. The plan used to fetch one file after another,
    which left the link idle while each 28MB chunk was written to OPFS. Each
    stream goes straight to disk, so the lanes cost no extra file memory; the
    third one keeps a fast link busy when one stream is waiting on a disk
    write. Phones use two: their plan is only a handful of files, and a third
    stream buys little on a cellular link. */
const DOWNLOAD_LANES = IS_MOBILE ? 2 : 3;
let activeDownloads = 0;
const downloadWaiters: (() => void)[] = [];

async function withDownloadLane<T>(job: () => Promise<T>): Promise<T> {
  if (activeDownloads >= DOWNLOAD_LANES) {
    await new Promise<void>((resolve) => downloadWaiters.push(resolve));
  }
  activeDownloads += 1;
  try {
    return await job();
  } finally {
    activeDownloads -= 1;
    downloadWaiters.shift()?.();
  }
}

/** Attempts for one file. Two is enough to ride out a dropped connection and
    still refuses to pull a whole bundle a third time on a bad link. */
const DOWNLOAD_ATTEMPTS = 2;
const DOWNLOAD_RETRY_MS = [1500];

/**
 * The browser refused the write for want of space. This is not a network
 * problem: retrying downloads the same bytes again and fails in the same
 * place, so it is reported as itself and never retried.
 */
class StorageFullError extends Error {
  constructor(key: string) {
    super(
      `This browser has no room left to store ${key.split('/').slice(-2).join('/')}. Free some space (or clear this site's data), then try again.`,
    );
    this.name = 'StorageFullError';
  }
}

/** Set when a write is refused for space; no later file can fit either. */
let storageExhausted = false;

/**
 * The browser's estimate is generous: a Chromium profile reported 1.7GB free
 * and refused a 209MB write at about 470MB used, and `navigator.storage`
 * percent-based guesses overstate what the write path accepts. After a refusal
 * the usage on disk is what the disk really took, so keep that as a ceiling
 * for a day. A later write that fits past it retires the ceiling, and the
 * stored `at` lets it expire if the disk itself gets more room.
 */
const STORAGE_CAP_KEY = 'sltp_storage_cap';
// An hour, not a day: the reader may free space, and the next visit should
// then try again by itself instead of waiting for a tap.
const STORAGE_CAP_TTL_MS = 60 * 60 * 1000;

function readStorageCap(): number | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_CAP_KEY) ?? 'null') as
      | { cap?: unknown; at?: unknown }
      | null;
    if (!raw || typeof raw.cap !== 'number' || typeof raw.at !== 'number') return null;
    if (Date.now() - raw.at > STORAGE_CAP_TTL_MS) {
      window.localStorage.removeItem(STORAGE_CAP_KEY);
      return null;
    }
    return raw.cap;
  } catch {
    return null;
  }
}

/** Drops the remembered ceiling: the reader freed space and asked again. */
function clearStorageCap(): void {
  try {
    window.localStorage.removeItem(STORAGE_CAP_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Records what the disk held when a write was refused. */
async function rememberStorageCap(): Promise<void> {
  storageExhausted = true;
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (typeof estimate?.usage !== 'number' || estimate.usage <= 0) return;
    const known = readStorageCap();
    const cap = known === null ? estimate.usage : Math.min(known, estimate.usage);
    window.localStorage.setItem(STORAGE_CAP_KEY, JSON.stringify({ cap, at: Date.now() }));
  } catch {
    // A full quota is no place to write a note about a full quota.
  }
}

/**
 * Files that failed to store, remembered across visits. A refused write fails
 * in the same place every time, so re-downloading the same 66MB bundle on each
 * reload spends a reader's data for nothing. The note expires, and the retry
 * button clears it, so a fixed disk is picked up without a manual reset.
 */
const FAILED_FILES_KEY = 'sltp_failed_files';
const FAILED_FILES_TTL_MS = 6 * 60 * 60 * 1000;

interface FailedFiles {
  version: string;
  at: number;
  keys: string[];
}

function readFailedFiles(): FailedFiles | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FAILED_FILES_KEY) ?? 'null') as
      | FailedFiles
      | null;
    if (!raw || typeof raw.at !== 'number' || !Array.isArray(raw.keys)) return null;
    if (Date.now() - raw.at > FAILED_FILES_TTL_MS) {
      window.localStorage.removeItem(FAILED_FILES_KEY);
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

/** Adds one key to the note, keeping the ones that already failed. */
function rememberFailedFile(key: string): void {
  try {
    const version = manifestCache?.version ?? '';
    const known = readFailedFiles();
    const keys = new Set(known && known.version === version ? known.keys : []);
    keys.add(key);
    window.localStorage.setItem(
      FAILED_FILES_KEY,
      JSON.stringify({ version, at: Date.now(), keys: [...keys] }),
    );
  } catch {
    // A full quota is no place to write a note about a full quota.
  }
}

/** Drops the note: the reader asked for a retry, or the cache was rebuilt. */
function clearFailedFiles(): void {
  try {
    window.localStorage.removeItem(FAILED_FILES_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** True for the DOMException a full disk or quota raises. */
function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
  );
}

/**
 * WebKit answers a refused large write with a generic `UnknownError`
 * ("unknown transient reason, e.g. out of memory"), which is what a full disk
 * looks like there. Reading it as a network error made the same 66MB bundle
 * download again on every visit, so it is treated as storage pressure: the
 * ceiling is remembered and the retry stops.
 */
function isWriteRefusal(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'UnknownError' && isWebKit();
}

/**
 * Downloads one file into OPFS, streaming progress into the status.
 * Concurrent callers (a run's fetch + an open chart) share the same download
 * instead of fetching the same bytes twice, and the lane limiter below keeps
 * the number of concurrent streams bounded. A failed attempt drops its partial
 * bytes and tries once more before the file is called a failure — a phone that
 * loses a request at 80% used to start the whole bundle again by hand.
 */
async function downloadFile(file: ManifestFile, track = true): Promise<void> {
  const existing = inflight.get(file.key);
  if (existing) {
    await existing;
    return;
  }
  const run = withDownloadLane(async () => {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
      try {
        await storeFile(file, track);
        return;
      } catch (error) {
        lastError = error;
        // Whatever landed is short of the manifest's count; the next attempt
        // must start from nothing rather than append to a broken file.
        if ((await fileSize(file.key)) !== null) await deleteFile(file.key);
        // A full disk fails in the same place every time; stop here and say
        // so instead of pulling the file again for nothing.
        if (error instanceof StorageFullError) break;
        const wait = DOWNLOAD_RETRY_MS[attempt - 1];
        if (attempt < DOWNLOAD_ATTEMPTS && wait) {
          await new Promise((resolve) => setTimeout(resolve, wait));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`Could not download ${file.key}`);
  }).finally(() => {
    inflight.delete(file.key);
  });
  inflight.set(file.key, run);
  await run;
}

/**
 * Downloads one file into OPFS. History chunks join loadedFiles (the
 * "N of M files" count); sidecars pass track=false so the count stays
 * about history.
 */
async function storeFile(file: ManifestFile, track = true): Promise<void> {
  let url = await resolveFileUrl(file.key);
  let received = 0;
  // Every byte this file adds to the progress total goes through here, so a
  // failed attempt can take back exactly its own share and leave the other
  // downloads' progress alone.
  let added = 0;
  // A file kept in memory is not on disk, so the size check below must not
  // judge it and it must not count as loaded.
  let keptInMemory = false;
  const count = (bytes: number): void => {
    received += bytes;
    added += bytes;
    setStatus({ bytesLoaded: status.bytesLoaded + bytes });
  };

  try {
    // WebKit's createWritable() is the path that gives up on a large bundle,
    // and every failure there costs a second full download through the
    // worker. Safari's documented route for big writes is a worker's
    // synchronous handle, so take it first there; every other browser keeps
    // the streaming path it already handles well.
    let stored = false;
    if (file.bytes >= SYNC_ACCESS_FIRST_BYTES && isWebKit()) {
      try {
        await writeWithSyncAccess(file.key, url, count);
        received = file.bytes;
        stored = true;
      } catch {
        // No handle, or the write failed: fall through with a clean count.
        setStatus({ bytesLoaded: Math.max(0, status.bytesLoaded - added) });
        added = 0;
        received = 0;
      }
    }
    if (!stored) {
      let res = await fetch(url, { cache: 'no-store' });
      if (res.status === 404) {
        // A daily update landed since this page booted: the pinned version is
        // gone. Refreshing the manifest also refreshes the plan, so re-resolve
        // this key from the new version instead of failing the download.
        const fresh = await refreshManifest();
        const entry = fresh.files.find((f) => f.key === file.key);
        if (entry) file = entry;
        url = await resolveFileUrl(file.key);
        res = await fetch(url, { cache: 'no-store' });
      }
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${file.key}`);
      // Written straight from the response into OPFS: buffering a 28MB chunk as
      // a Blob is what iOS Safari reports as an out-of-memory `UnknownError`.
      await putFileStream(file.key, res.body, count);
    }
  } catch (error) {
    // A full browser is not a write path problem: report it as itself, so the
    // page can say "free some space" instead of looping on the same bytes.
    if (isQuotaError(error) || isWriteRefusal(error)) {
      await rememberStorageCap();
      throw new StorageFullError(file.key);
    }
    // Any other DOMException means the file system refused the write, not the
    // network: Safari's createWritable() gives up on large files with a
    // generic `UnknownError`. Retry once through a worker's synchronous
    // handle, the OPFS path WebKit is reliable about. A 401 or an aborted
    // fetch is real.
    if (!(error instanceof DOMException)) throw error;
    setStatus({ bytesLoaded: Math.max(0, status.bytesLoaded - added) });
    added = 0;
    received = 0;
    try {
      await writeWithSyncAccess(file.key, url, count);
    } catch (writeError) {
      if (isQuotaError(writeError) || isWriteRefusal(writeError)) {
        await rememberStorageCap();
        throw new StorageFullError(file.key);
      }
      // The WebView refuses OPFS outright. Keep this one file in memory so the
      // chart still opens, and say so: a silent fallback looks like a healthy
      // cache but is re-fetched every visit.
      const retry = await fetch(url, { cache: 'no-store' });
      if (!retry.ok) throw new Error(`Download failed (${retry.status}): ${file.key}`);
      const blob = await retry.blob();
      // A refused write can leave a 0-byte file behind. Delete it first, or
      // the size check below rejects the file the memory copy just answered.
      await deleteFile(file.key);
      await putFileInMemory(file.key, blob);
      keptInMemory = true;
      received = blob.size;
      added = 0;
      setStatus({
        bytesLoaded: status.bytesLoaded + blob.size,
        error: `This browser would not save ${file.key} to disk, so it will download again next visit.`,
      });
    }
  }
  // A write can finish short: a truncated stream, or an edge serving a short
  // body under a versioned URL. Presence is not freshness, so check the length
  // that actually landed. A mismatch used to survive as a silent loop that
  // deleted and re-fetched the same file on every reload.
  if (!keptInMemory) {
    const stored = await fileSize(file.key);
    if (stored !== file.bytes) {
      const message = `${file.key} is ${stored ?? 0} bytes on this device; the dataset publishes ${file.bytes}.`;
      setStatus({ bytesLoaded: Math.max(0, status.bytesLoaded - added), error: message });
      added = 0;
      throw new Error(`Incomplete write: ${message}`);
    }
    // Streams rarely report the manifest's exact byte count; reconcile so the
    // bar lands on 100% instead of hovering near it.
    setStatus({
      bytesLoaded: status.bytesLoaded + Math.max(0, file.bytes - received),
    });
    if (track) markLoaded(file.key);
  }
}

/** True when the file on disk already matches the manifest's byte count. */
async function isCurrent(file: ManifestFile): Promise<boolean> {
  const actual = await fileSize(file.key);
  return actual !== null && actual === file.bytes;
}

/** A downloaded plan file moves the "N of M" count; a sidecar never does. */
function noteDownloaded(file: ManifestFile): void {
  if (activePlan?.includes(file.key)) markLoaded(file.key);
}

/**
 * Fetches a list of files, one GET each. Already-current files are skipped by
 * byte count, and the lane limiter inside downloadFile keeps the number of
 * concurrent streams bounded. One failure does not stop the rest: the first
 * message is reported and the boot continues with what it could fetch.
 */
async function fetchFiles(files: ManifestFile[]): Promise<string[]> {
  const failures: string[] = [];
  await Promise.all(
    files.map(async (file) => {
      // A full disk refused one file already; the rest fail the same way.
      if (storageExhausted) return;
      if (await isCurrent(file)) {
        noteDownloaded(file);
        return;
      }
      try {
        await downloadFile(file);
      } catch (error) {
        // Remember the key so the next visit does not pull the same bytes
        // again. An on-demand read still tries: it asks for one file, not the
        // whole plan.
        rememberFailedFile(file.key);
        failures.push(
          error instanceof Error ? error.message : `Could not fetch ${file.key}`,
        );
      }
    }),
  );
  if (failures.length > 0) setStatus({ error: failures[0]! });
  return failures;
}

/**
 * Fetches one file on demand (a chart asked for a range whose chunk never
 * downloaded). Resolves when the bytes are in OPFS.
 *
 * Presence is not enough. A write the browser abandoned halfway leaves the
 * file at 0 bytes (or short of the manifest's count) and a `.crswap` beside
 * it, and answering "the file is there" from that poisoned a phone's cache:
 * every chart failed until a sign-in happened to re-run the byte-count
 * reconciliation. The manifest's size is the only proof the file is whole, so
 * a mismatch deletes it and downloads it again.
 */
export async function ensureFile(key: string): Promise<void> {
  const manifest = await ensureManifest();
  const entry = manifest.files.find((f) => f.key === key);
  const onDisk = await fileSize(key);
  if (entry && onDisk === entry.bytes) return;
  if (onDisk !== null && entry) await deleteFile(key);
  if (!entry) {
    // A key the manifest does not name is not ours to fetch; if bytes exist
    // for it they are from an older layout, which the sweep removes.
    if (onDisk !== null) return;
    throw new Error(`Unknown market file: ${key}`);
  }
  countBytes(entry);
  // Sidecars (catalog, actions) share this path but are not history files;
  // only plan keys may move the "N of M" count.
  await downloadFile(entry, activePlan?.includes(key) ?? false);
}

/** Starts the background sequence. Safe to call often; runs once per load. */
export function bootMarketSync(): Promise<void> {
  if (!bootPromise) bootPromise = runBoot().catch(handleBootError);
  return bootPromise;
}

function handleBootError(err: unknown): void {
  setStatus({
    phase: 'error',
    error: err instanceof Error ? err.message : 'Market sync failed',
  });
}

async function runBoot(): Promise<void> {
  const supported = opfsSupported();

  // Storage pressure is the only thing that can silently take the cache:
  // ask to be excluded from automatic eviction before downloading hundreds
  // of megabytes the visitor would otherwise fetch again.
  if (supported) await requestPersistentStorage();

  setStatus({ ...INITIAL, phase: 'checking' });

  // The manifest is tiny and every path needs it, including browsers with no
  // OPFS. Fetch it before deciding how much this device can hold.
  const manifest = await ensureManifest();
  // Earlier builds wrote the marker as `__version.txt`, a name sltp's own
  // freshness check never read. One line drops the leftover; the marker now
  // lives at `version.txt`, where both readers look.
  if (supported) {
    await deleteFile('__version.txt');
    await sweepLegacyLayout();
    await sweepInterruptedWrites();
  }
  const stored = supported ? await readVersion() : null;
  const choice = await resolvePlan(manifest);
  const planList = planKeysNewestFirst(manifest.files, choice.plan);
  const plannedBytes = planBytes(manifest.files, choice.plan);
  activePlan = planList;
  setStatus({
    version: manifest.version,
    plan: choice.plan,
    planAuto: choice.auto,
    planFloor: planFloor(manifest.files, choice.plan),
    planBytes: plannedBytes,
    bytesTotal: plannedBytes,
    storageFree: choice.freeBytes,
    totalFiles: planList.length,
  });

  if (!supported) {
    setStatus({
      phase: 'degraded',
      error: 'This browser has no persistent storage; charts fetch one file at a time into memory',
    });
    return;
  }

  counted.clear();
  if (stored !== manifest.version || choice.plan === 'basic') {
    // A rollover can strand files the plan no longer holds: a new block
    // arrives, or the reader switches Back to Basic. Sweep on-disk bars
    // outside the plan so disk strictly equals plan + head + wheels.
    // Sidecars and the catalog get their own byte checks in the head pass
    // below; WHEELS/ is version-stamped and self-cleaning. The Basic sweep
    // runs even when the data version is unchanged, because a block that has
    // just closed is no longer the plan's block.
    // Zero download cost, so this runs on metered links too.
    const planSet = new Set(planList);
    // listFiles walks the tree, so these read "US/1998-2002.bin" and
    // "INTERNATIONAL/2023-2027.bin", one per bundle.
    const onDisk = await listFiles('MARKET_DATA/DAILY');
    const stale = onDisk
      .map((name) => `${DAILY_PREFIX}${name}`)
      .filter((key) => isBarKey(key) && !planSet.has(key));
    await Promise.all(
      stale.map(async (key) => {
        const bytes = await fileSize(key);
        if (bytes !== null) rememberPruned([{ key, bytes }]);
        await deleteFile(key);
      }),
    );
    if (IS_MOBILE && stale.length > 0) {
      // The per-ticker chart sidecars are keyed by era. Clearing them is
      // cheaper than walking year directories and guarantees a dropped era
      // cannot answer a chart from stale bytes.
      await removeDir('BARS');
    }
  }
  // One reconciliation path for every boot, version bump or not. Year files
  // are effectively immutable — a daily update rewrites only the tail (and
  // sometimes the actions sidecar) — so a new version usually refreshes one
  // small file instead of the whole plan. A backfill that rewrote every year
  // still heals, because every changed byte count re-downloads. Presence is
  // not freshness (files are rewritten in place), so the manifest's byte
  // count decides. Only plan files count as loaded: a desktop-sized cache
  // opened in a phone emulator keeps its extra files on disk but out of
  // the count.
  const expectedBytes = new Map(manifest.files.map((f) => [f.key, f.bytes]));
  const present: string[] = [];
  for (const key of planList) {
    const actual = await fileSize(key);
    if (actual === null) continue;
    const expected = expectedBytes.get(key);
    if (expected !== undefined && actual !== expected) {
      await deleteFile(key);
      continue;
    }
    present.push(key);
  }
  const presentBytes = manifest.files
    .filter((f) => present.includes(f.key))
    .reduce((sum, f) => sum + f.bytes, 0);
  for (const key of present) counted.add(key);
  setStatus({ loadedFiles: newestFirst(present), bytesLoaded: presentBytes });

  // The small head goes first: catalog, FX, actions and the recent tails,
  // about 16MB. They are what search, quotes and a chart need, so they land
  // before the plan's bundles, which downloadPlanBundles() fetches next.
  const wanted = new Set<string>();
  const needed: ManifestFile[] = [];
  for (const key of headKeys(manifest.files)) {
    if (wanted.has(key)) continue;
    wanted.add(key);
    const entry = manifest.files.find((f) => f.key === key);
    if (!entry) continue;
    const actual = await fileSize(key);
    if (actual === entry.bytes) {
      noteDownloaded(entry);
      continue;
    }
    if (actual !== null) await deleteFile(key);
    countBytes(entry);
    needed.push(entry);
  }

  // A 404 mid-download refreshes the manifest, so the version to stamp is the
  // one the cache holds now, not the one this boot started with.
  const settledVersion = (): string => manifestCache?.version ?? manifest.version;
  // A plan that is not fully on disk is not a failure yet: the download below
  // has not run. The flag tracks the disk, so it clears when the plan is stored.
  const olderDeferred = planList.some((key) => !status.loadedFiles.includes(key));

  if (needed.length === 0) {
    await settleBoot(settledVersion(), olderDeferred, []);
    await downloadPlanBundles();
    return;
  }

  setStatus({ phase: 'priority' });
  const failed = await fetchFiles(needed);
  await writeVersion(settledVersion());
  await settleBoot(settledVersion(), olderDeferred, failed);
  await downloadPlanBundles();
}

/**
 * Stores the whole plan, both of them, before the boot is called done. Basic
 * holds one five-year block per market (about 370MB) and Full archive holds
 * every block (about 1.4GB); either way a chart or a backtest reads what is
 * already on disk instead of starting a download first.
 *
 * The plan chooser only picks Full archive when the browser reports room for
 * it, and the reader can move to Basic at any time from Settings.
 */
async function downloadPlanBundles(): Promise<void> {
  await prefetchOlder();
}

/**
 * Ends a boot: stamps the version. Only a head file that failed makes the
 * cache degraded — the catalog and FX table are what search and quotes read,
 * and without them those pages have nothing sensible to say. A bundle that is
 * not stored yet is not an error here; the plan download runs next.
 */
async function settleBoot(
  version: string,
  olderDeferred: boolean,
  failed: string[],
): Promise<void> {
  await writeVersion(version);
  if (failed.length > 0) {
    setStatus({
      phase: 'degraded',
      olderDeferred,
      error: `${failed.length} market file${failed.length === 1 ? '' : 's'} could not be downloaded: ${failed
        .map((key) => key.split('/').slice(-2).join('/'))
        .join(', ')}`,
    });
    return;
  }
  setStatus({ phase: 'ready', olderDeferred, error: null });
}

/**
 * Free bytes this browser will let this origin add, or null when unknown.
 * A cap remembered from a refused write wins over the browser's own estimate,
 * because the estimate is what was wrong last time; a usage already past the
 * cap means the disk grew, so the cap is dropped. Used to choose a plan for a
 * device that has not chosen one; the downloads themselves are not refused on
 * this number, because it is only a guess.
 */
async function freeStorageBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (typeof estimate?.quota === 'number' && typeof estimate.usage === 'number') {
      const cap = readStorageCap();
      // A ceiling measured at a refusal is the truth about this disk. Usage a
      // little above it is bookkeeping, not new room; only clear growth past
      // it means the device really has more space now.
      if (cap !== null && estimate.usage <= cap * 1.1 + 5_000_000) {
        return Math.max(0, cap - estimate.usage);
      }
      return Math.max(0, estimate.quota - estimate.usage);
    }
  } catch {
    // A browser that will not estimate is not a reason to refuse.
  }
  return null;
}

/**
 * Makes sure the plan bundles that overlap [start, end] are on disk before a
 * backtest starts. The plan is already stored by the boot, so on a normal
 * visit this finds every file and returns at once, with no download and no
 * wait. It still fetches a file the plan lost (a refused write, a cleared
 * cache), and joins a download the boot already started instead of asking for
 * the same bytes again.
 *
 * Returns the entries that are still missing, so the page can refuse a run
 * with a reason instead of producing a curve with a gap in it.
 */
export async function ensureFilesForRange(
  start: string,
  end?: string | null,
): Promise<ManifestFile[]> {
  const manifest = await ensureManifest();
  const plan = activePlan ?? [];
  const entries = manifest.files.filter((file) => {
    if (!isBarKey(file.key) || !plan.includes(file.key)) return false;
    if (!file.first_session || !file.last_session) return false;
    if (file.last_session < start) return false;
    if (end && file.first_session > end) return false;
    return true;
  });
  const missing: ManifestFile[] = [];
  for (const entry of entries) {
    if ((await fileSize(entry.key)) !== entry.bytes) missing.push(entry);
  }
  if (missing.length === 0) return [];
  setStatus({ phase: 'prefetch' });
  const failed = await fetchFiles(missing);
  setStatus({ phase: 'ready', error: failed[0] ?? null, ...planProgress() });
  return missing.filter((entry) => !status.loadedFiles.includes(entry.key));
}

/**
 * The plan bundles a run over this window needs that this device does not
 * hold. The engine reads whatever bytes are on disk, so a hole is not an
 * error to it; the page asks this before starting a run and refuses instead.
 */
export function missingFilesForRange(
  start: string,
  end?: string | null,
): ManifestFile[] {
  const manifest = manifestCache;
  const plan = activePlan;
  if (!manifest || !plan) return [];
  return manifest.files.filter((file) => {
    if (!plan.includes(file.key)) return false;
    if (status.loadedFiles.includes(file.key)) return false;
    if (!file.first_session || !file.last_session) return false;
    if (file.last_session < start) return false;
    if (end && file.first_session > end) return false;
    return true;
  });
}

/**
 * Empties this browser's market cache and rebuilds it from the published
 * version. The escape hatch for a cache left half-written by interrupted
 * downloads: the only other one was clearing the site's data, which also
 * signs the reader out.
 */
export async function repairMarketData(): Promise<void> {
  await removeDir('MARKET_DATA');
  await removeDir('BARS');
  await deleteFile('version.txt');
  await deleteFile('__version.txt');
  clearFailedFiles();
  await resyncMarketData();
}

/** The plan download in progress, so a second caller waits instead of repeating. */
let planDownload: Promise<void> | null = null;

/**
 * Stores every file the plan holds. The boot calls it, so both plans are on
 * disk before a chart or a backtest asks for data; switching plan calls it
 * through the same boot.
 *
 * It no longer asks the browser for free space first. That estimate was wrong
 * both ways on real devices (it promised 1.7GB where a 209MB write failed), so
 * the only honest test is the write itself: it stops at the first refusal and
 * says what happened. `force` is the reader answering that message after
 * freeing space, and it clears the remembered ceiling.
 */
export function prefetchOlder(force = false): Promise<void> {
  if (force) {
    clearStorageCap();
    clearFailedFiles();
    storageExhausted = false;
  }
  if (planDownload) return planDownload;
  planDownload = downloadPlanFiles().finally(() => {
    planDownload = null;
  });
  return planDownload;
}

async function downloadPlanFiles(): Promise<void> {
  const manifest = manifestCache;
  if (!manifest) return;
  const remaining = planKeysNewestFirst(manifest.files, status.plan).filter(
    (key) => !status.loadedFiles.includes(key),
  );
  if (remaining.length === 0) {
    setStatus({ phase: 'ready', olderDeferred: false });
    return;
  }
  // A refusal in the last hour is a measured answer, not a guess: the bytes do
  // not fit. Trying the same 150MB again on every reload spends a reader's data
  // for nothing, so wait for the ceiling to expire or for the retry button.
  if (readStorageCap() !== null) {
    setStatus({
      phase: 'ready',
      olderDeferred: true,
      error:
        'This browser had no room for the market files an hour ago. Free some space or clear this site\u2019s data, then try again.',
    });
    return;
  }
  // A file that failed to store in the last six hours is not pulled again on
  // this visit: the write fails in the same place, and the reader pays for the
  // same bytes twice. The retry button clears the note.
  const remembered = readFailedFiles();
  const skip =
    remembered && remembered.version === manifest.version
      ? new Set(remembered.keys)
      : new Set<string>();
  const retryable = remaining.filter((key) => !skip.has(key));
  const skipped = remaining.length - retryable.length;
  if (retryable.length === 0) {
    setStatus({
      phase: 'ready',
      olderDeferred: true,
      error: `${skipped} market file${skipped === 1 ? '' : 's'} would not store on this device last time. Free some space, then try again.`,
    });
    return;
  }
  setStatus({ phase: 'prefetch', olderDeferred: false });
  // Smallest file first: on a disk that takes one block but not both, the
  // one that fits is the one that stays, instead of a failed write each boot.
  const entries = retryable
    .map((key) => manifest.files.find((f) => f.key === key))
    .filter((entry): entry is ManifestFile => entry !== undefined)
    .sort((a, b) => a.bytes - b.bytes);
  // No countBytes here: bytesTotal already holds the whole plan, so counting
  // the missing files again made the bar read "514 of 2483 MB".
  try {
    const failed = await fetchFiles(entries);
    setStatus({ phase: 'ready', error: failed[0] ?? null, ...planProgress() });
  } catch (err) {
    setStatus({
      phase: 'ready',
      error: err instanceof Error ? err.message : 'The plan download stopped early',
      ...planProgress(),
    });
  }
}

/** `olderDeferred` must follow the disk, not the tap that started a download. */
function planProgress(): Pick<SyncStatus, 'olderDeferred'> {
  const planList = activePlan ?? [];
  return {
    olderDeferred: planList.some((key) => !status.loadedFiles.includes(key)),
  };
}

/** What a plan change would add or free, before anything is touched. */
export interface DataPlanPreview {
  plan: DataPlan;
  /** Oldest session the new plan can read. */
  floor: string | null;
  remove: { key: string; bytes: number }[];
  add: { key: string; bytes: number }[];
  removeBytes: number;
  addBytes: number;
  keepBytes: number;
}

/** Sizes of bar files this device freed, so a later preview can quote what
    coming back would cost even when the manifest fetch is skipped. Bars are
    immutable for a published year, so a remembered size stays true. */
const PRUNED_SIZES_KEY = 'st_market_pruned_sizes';

function readPrunedSizes(): Record<string, number> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PRUNED_SIZES_KEY) || '{}');
    return raw && typeof raw === 'object' ? (raw as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function rememberPruned(entries: { key: string; bytes: number }[]): void {
  if (entries.length === 0) return;
  try {
    const sizes = { ...readPrunedSizes() };
    for (const entry of entries) sizes[entry.key] = entry.bytes;
    window.localStorage.setItem(PRUNED_SIZES_KEY, JSON.stringify(sizes));
  } catch {
    // A full quota only costs a slightly worse estimate in the dialog.
  }
}

/** Reads disk and manifest to say exactly what switching would do. */
export async function previewDataPlan(plan: DataPlan): Promise<DataPlanPreview> {
  const manifest = await ensureManifest();
  const next = new Set(planKeys(manifest.files, plan));
  const bytesByKey = new Map(manifest.files.map((f) => [f.key, f.bytes]));
  const onDisk = (await listFiles('MARKET_DATA/DAILY').catch(() => [])).map(
    (name) => `${DAILY_PREFIX}${name}`,
  );
  const remove: { key: string; bytes: number }[] = [];
  for (const key of onDisk) {
    if (!isBarKey(key) || next.has(key)) continue;
    const actual = await fileSize(key);
    remove.push({ key, bytes: actual ?? bytesByKey.get(key) ?? 0 });
  }
  const add: { key: string; bytes: number }[] = [];
  let keepBytes = 0;
  for (const key of next) {
    const expected = bytesByKey.get(key) ?? 0;
    const actual = await fileSize(key);
    if (actual === expected && expected > 0) keepBytes += actual ?? 0;
    else add.push({ key, bytes: expected });
  }
  return {
    plan,
    floor: planFloor(manifest.files, plan),
    remove,
    add,
    removeBytes: remove.reduce((sum, entry) => sum + entry.bytes, 0),
    addBytes: add.reduce((sum, entry) => sum + entry.bytes, 0),
    keepBytes,
  };
}

/**
 * Switches this device's market plan and makes the disk match it: bars outside
 * the new window are deleted (their sizes are remembered), bars inside it that
 * are missing are fetched, and the plan count in the UI follows. The boot
 * sequence already does exactly this, so the change is a boot with the new
 * choice written first rather than a second implementation of the sweep.
 */
export async function applyDataPlan(plan: DataPlan): Promise<void> {
  storePlan(plan);
  await resyncMarketData();
  if (status.phase === 'error') {
    throw new Error(status.error ?? 'Market data could not be prepared.');
  }
  // The boot downloads a Basic plan's block on its own; a Full archive is
  // left to fetch what a chart or a run needs, so switching costs nothing.
}

/** Whether this page has already run the boot once. */
export function marketSyncBooted(): boolean {
  return bootPromise !== null;
}

/**
 * Re-runs the boot after a choice that decides what this device holds: the plan
 * window, or the update horizon that decides when the manifest is re-read.
 *
 * The horizon is read once per boot, so a setting that arrives after the first
 * boot (signing in, when the account keeps a tighter horizon than a visitor's
 * default) would otherwise wait for a reload. Reset the boot's memory and run
 * the same reconciliation again; nothing is downloaded twice, because only the
 * files whose byte count changed are fetched.
 */
export async function resyncMarketData(): Promise<void> {
  resetMarketSyncForTests();
  await bootMarketSync();
}

/** For tests and sign-out cleanup: forget the boot so the next call reruns. */
export function resetMarketSyncForTests(): void {
  bootPromise = null;
  manifestCache = null;
  activePlan = null;
  planDownload = null;
  storageExhausted = false;
  counted.clear();
  inflight.clear();
  setStatus({ ...INITIAL });
}

/** Marker: the old per-year layout has been swept from this browser. */
const LEGACY_SWEPT = 'layout-2026.done';

/**
 * Deletes the cache layout sltp 0.1.45 never opens.
 *
 * Builds before the five-year bundles wrote `MARKET_DAILY/market_data_<year>.bin`,
 * `SYMBOL_DATA/symbol_catalog.parquet` and a `BARS/` chart cache. None of it is
 * read now, and together it is most of a gigabyte, so the first boot on the new
 * layout removes it once and drops a marker. A browser that never had the old
 * cache pays three failed directory lookups, which cost nothing.
 */
async function sweepLegacyLayout(): Promise<void> {
  if (await hasFile(LEGACY_SWEPT)) return;
  await removeDir('MARKET_DAILY');
  await removeDir('SYMBOL_DATA');
  await removeDir('BARS');
  try {
    await putFile(LEGACY_SWEPT, new Blob(['2'], { type: 'text/plain' }));
  } catch {
    // Without the marker the sweep simply runs again on the next boot.
  }
}

/** The cache directory, one level up from the per-market bundle folders. */
async function sweepInterruptedWrites(): Promise<void> {
  // A write the browser abandoned (tab closed, disk full, iOS killing the
  // page mid-stream) leaves `<name>.crswap` behind, and those files are as
  // large as the bundle they were writing — 166MB of the quota spent on
  // nothing. The file they belonged to is either absent or the wrong size,
  // which the reconciliation below already re-downloads, so the swap files
  // are safe to delete. Only done at boot, when nothing is in flight.
  const onDisk = await listFiles('MARKET_DATA/DAILY').catch(() => []);
  const swaps = onDisk.filter((name) => name.endsWith('.crswap'));
  await Promise.all(swaps.map((name) => deleteFile(`${DAILY_PREFIX}${name}`)));
}

/** The cached parquet bytes for one chunk (fetches first on a miss). */
export async function getChunkFile(key: string): Promise<File> {
  await ensureFile(key);
  const file = await getFile(key);
  if (!file) throw new Error(`Chunk vanished after download: ${key}`);
  return file;
}
