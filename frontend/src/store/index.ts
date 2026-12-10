// store/index.ts — the browser-side data layer: one folder, one way to read.
//
// OPFS is the browser's ~/.sltp/cache: era files download once per dataset
// version and are read locally afterwards. sync owns the background
// sequence and the plan (full history on desktop, the five-year window on
// phones), query answers one ticker out of the cache, and useMarketSyncStatus
// paints progress anywhere. pool runs the parquet decodes off the main
// thread; pyodide warms the strategy engine only when a page asks for it.
//
// Every page reads through here — Research charts, the future Lab runs,
// the watchlist — never the files directly.
export {
  bootMarketSync,
  resyncMarketData,
  marketSyncBooted,
  prefetchOlder,
  useMarketSyncStatus,
  getSyncStatus,
  getManifest,
  getActivePlan,
  missingFilesForRange,
  ensureFilesForRange,
  repairMarketData,
} from './sync';
export type { SyncPause, SyncPhase, SyncPlan, SyncStatus } from './sync';
export {
  queryMarketData,
  queryMarketDataProgressively,
  queryFile,
  queryQuotes,
  getTickerDirectory,
  getFxTable,
  chunkKeysForRange,
} from './query';
export type { Quote, TickerInfo } from './query';
export { isMobileDevice, IS_MOBILE, MOBILE_HISTORY_START } from './device';
export {
  warmEngine,
  useEngineStatus,
  getEngineStatus,
  runStrategy,
  ENGINE_STRATEGIES,
  resetEngineForTests,
} from './pyodide';
export type { EnginePhase, EngineStatus, EngineRun, EngineStrategy } from './pyodide';
