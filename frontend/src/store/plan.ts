// plan.ts — how much market history this device keeps.
//
// Two plans, chosen by the device and changeable by the reader:
//
//   Basic         the newest five-year block of each market, plus the recent
//                 tail and the small index files. When a new block is
//                 published the old one is deleted, so disk use stays flat.
//   Full archive  every block, so a chart or a backtest can reach 1998.
//
// A plan is downloaded whole at boot (see sync.prefetchOlder), so a chart or a
// backtest reads what is already on disk and never waits for a file. The
// plan's floor is the oldest session it allows, and every date control uses
// that floor.

export type DataPlan = 'basic' | 'complete';

export interface PlanFile {
  key: string;
  bytes: number;
  first_session: string | null;
  last_session: string | null;
}

/** The names the interface shows. One table, so they never disagree. */
export const PLAN_LABEL: Record<DataPlan, string> = {
  basic: 'Basic',
  complete: 'Full archive',
};

const STORAGE_KEY = 'sltp_data_plan';
const DAILY_PREFIX = 'MARKET_DATA/DAILY/';
const MARKETS = ['US', 'INTERNATIONAL'] as const;
const TAIL_NAME = 'recent.bin';

const isBar = (key: string): boolean =>
  key.startsWith(DAILY_PREFIX) && key.endsWith('.bin');

const marketOf = (key: string): string | null => {
  if (!key.startsWith(DAILY_PREFIX)) return null;
  return key.slice(DAILY_PREFIX.length).split('/')[0] ?? null;
};

const isTail = (key: string): boolean => isBar(key) && key.endsWith(`/${TAIL_NAME}`);

/** The newest closed block of one market (the tail is not a block). */
function newestBlock(files: PlanFile[], market: string): PlanFile | null {
  const blocks = files.filter(
    (file) => isBar(file.key) && !isTail(file.key) && marketOf(file.key) === market,
  );
  if (blocks.length === 0) return null;
  return blocks.reduce((newest, file) =>
    (file.last_session ?? '') > (newest.last_session ?? '') ? file : newest,
  );
}

/** The bar files a plan holds once everything in it has been fetched. */
export function planFiles(files: PlanFile[], plan: DataPlan): PlanFile[] {
  if (plan === 'complete') return files.filter((file) => isBar(file.key));
  const held: PlanFile[] = [];
  for (const market of MARKETS) {
    const block = newestBlock(files, market);
    if (block) held.push(block);
  }
  held.push(...files.filter((file) => isTail(file.key)));
  return held;
}

export function planKeys(files: PlanFile[], plan: DataPlan): string[] {
  return planFiles(files, plan).map((file) => file.key);
}

/** The oldest session a plan can read, or null before the manifest lands. */
export function planFloor(files: PlanFile[], plan: DataPlan): string | null {
  let floor: string | null = null;
  for (const file of planFiles(files, plan)) {
    const first = file.first_session;
    if (!first) continue;
    if (floor === null || first < floor) floor = first;
  }
  return floor;
}

/** Bytes the plan stores when all of it is on disk. */
export function planBytes(files: PlanFile[], plan: DataPlan): number {
  return planFiles(files, plan).reduce((sum, file) => sum + file.bytes, 0);
}

/** The plan this person chose, or null while the device still decides. */
export function readStoredPlan(): DataPlan | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'basic' || value === 'complete' ? value : null;
  } catch {
    return null;
  }
}

export function storePlan(plan: DataPlan): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, plan);
  } catch {
    // Private browsing: the choice holds for this visit only.
  }
}

/**
 * The plan a device should start on.
 *
 * A phone gets Basic: its memory, quota and link are the narrowest, and one
 * block still covers a backtest. A desktop gets Full archive only when the
 * browser reports room for the whole set plus a working margin; a small disk
 * or a browser that will not say falls back to Basic. The reader can change
 * this at any time in Settings.
 */
export function choosePlan(input: {
  mobile: boolean;
  freeBytes: number | null;
  archiveBytes: number;
}): DataPlan {
  if (input.mobile) return 'basic';
  if (input.freeBytes === null || input.archiveBytes <= 0) return 'basic';
  // Writing a bundle needs room for the file and the browser's own copy of
  // it, so the bar is the archive times 1.5 plus a little headroom.
  return input.freeBytes >= input.archiveBytes * 1.5 + 100_000_000 ? 'complete' : 'basic';
}

/** "2023-01-02" — the year a plan starts, for short UI copy. */
export function planStartYear(floor: string | null): string | null {
  return floor ? floor.slice(0, 4) : null;
}

/** True when a start date is inside the plan's reach. */
export function withinPlan(start: string, floor: string | null): boolean {
  return floor === null || start >= floor;
}
