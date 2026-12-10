// store/index.ts — the browser-side data layer: one folder, one way to read.
//
// OPFS is the browser's ~/.sltp/cache: bar files download once per dataset
// version and are read locally afterwards. sync owns the background
// sequence and the plan (Basic keeps the newest block, Full archive keeps
// every block — see plan.ts), query answers one ticker out of the cache, and
// useMarketSyncStatus paints progress anywhere. pool runs the parquet decodes
// off the main thread; pyodide warms the strategy engine only when a page
// asks for it.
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
  getDataPlan,
  getPlanFloor,
  applyDataPlan,
  previewDataPlan,
  getManifest,
  getActivePlan,
  missingFilesForRange,
  ensureFilesForRange,
  repairMarketData,
} from './sync';
export type { SyncPause, SyncPhase, SyncStatus, DataPlanPreview } from './sync';
export { PLAN_LABEL } from './plan';
export type { DataPlan } from './plan';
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
export { isMobileDevice, IS_MOBILE } from './device';
export {
  warmEngine,
  useEngineStatus,
  getEngineStatus,
  runStrategy,
  ENGINE_STRATEGIES,
  resetEngineForTests,
} from './pyodide';
export type { EnginePhase, EngineStatus, EngineRun, EngineStrategy } from './pyodide';
