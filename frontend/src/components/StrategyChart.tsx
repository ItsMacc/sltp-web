// StrategyChart.tsx — Strategy runner: strategy list, equity chart, metrics

import React, {
  useState,
  useMemo,
  useCallback,
  useEffect,
  useSyncExternalStore,
} from 'react'
import './StrategyChart.css'
import Chart, { type Bar } from './Chart'
import TradeResults, { type TradeRecord } from './TradeResults'
import DatePicker from '../ui/DatePicker'
import ErrorToast from '../ui/ErrorToast'
import StrategyGuide from './StrategyGuide'
import {
  ENGINE_STRATEGIES,
  ensureFilesForRange,
  missingFilesForRange,
  runStrategy,
  useEngineStatus,
  useMarketSyncStatus,
} from '../store'
import { LoaderRow } from '../ui/Loader'
import Button from '../ui/Button'


export interface BacktestChartPoint {
  date: string
  portfolio_value: number
  active_positions?: number
  transaction_cost?: number
  trading_cost?: number
}

export interface StrategyOption {
  id: string
  name: string
  description?: string
}

interface BacktestApiResponse {
  strategy_id: string
  strategy_name: string
  metrics: Record<string, any>
  chart_data: BacktestChartPoint[]
  trades?: Record<string, TradeRecord[]> | TradeRecord[]
  timings?: Record<string, number>
}

/** One backtest at a time, owned outside React.
 *
 * The run used to live in component state, so leaving Research cancelled the
 * view of it and coming back showed an empty form. This job keeps going while
 * the page is elsewhere: return and you see either the result or the run
 * still ticking. Session-lived on purpose; a reload starts clean.
 */
interface RunJob {
  status: 'idle' | 'running' | 'done' | 'error'
  strategyId: string
  startDate: string
  endDate: string
  result: BacktestApiResponse | null
  error: string | null
  startedAt: number | null
}

let runJob: RunJob = {
  status: 'idle',
  strategyId: '',
  startDate: '',
  endDate: '',
  result: null,
  error: null,
  startedAt: null,
}

const runListeners = new Set<() => void>()

function setRunJob(patch: Partial<RunJob>): void {
  runJob = { ...runJob, ...patch }
  runListeners.forEach((fn) => fn())
}

function subscribeRunJob(fn: () => void): () => void {
  runListeners.add(fn)
  return () => {
    runListeners.delete(fn)
  }
}

function startRunJob(strategyId: string, start: string, end: string): void {
  if (runJob.status === 'running') return
  setRunJob({
    status: 'running',
    strategyId,
    startDate: start,
    endDate: end,
    result: null,
    error: null,
    startedAt: Date.now(),
  })
  void runStrategy(strategyId, start, end || undefined)
    .then((run) => {
      setRunJob({
        status: 'done',
        result: {
          strategy_id: run.key,
          strategy_name: run.name,
          metrics: run.stats as Record<string, any>,
          chart_data: run.equity.map((point) => ({
            date: point.date,
            portfolio_value: point.value,
          })),
          trades: run.trades,
          timings: run.timings as unknown as Record<string, number> | undefined,
        },
      })
    })
    .catch((err: Error) => {
      setRunJob({ status: 'error', error: err?.message || 'Error executing backtest.' })
    })
}

const formatNumber = (val: number) =>
  val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** One line naming where a run spent its time, so a slow phone can be
    diagnosed without a console. */
const timingLine = (t: Record<string, number>): string => {
  const total = t.run_seconds ?? 0
  const io = t.io_seconds ?? 0
  const files = t.bridge_files ?? 0
  const mb = (t.bridge_bytes ?? 0) / 1_048_576
  const warm = t.warm_seconds ?? 0
  const parts: string[] = []
  if (warm >= 0.5) parts.push(`first-run setup ${warm.toFixed(1)}s`)
  parts.push(
    `Run ${total.toFixed(1)}s`,
    `bar reads ${io.toFixed(1)}s`,
    `engine ${Math.max(0, total - io).toFixed(1)}s`,
  )
  parts.push(
    files > 0
      ? `${files} file${files === 1 ? '' : 's'} fetched (${mb.toFixed(1)} MB in ${(t.bridge_seconds ?? 0).toFixed(1)}s)`
      : 'all data local',
  )
  return parts.join(' · ')
}

const formatMetricKey = (key: string) => {
  if (key.toLowerCase() === 'cagr') return 'CAGR'
  if (key.toLowerCase() === 'psr') return 'PSR'
  if (key.toLowerCase() === 'turnover') return 'Turnover (annualized)'
  if (key.toLowerCase() === 'cost_drag') return 'Cost drag (annualized)'
  if (key.toLowerCase() === 'total_trading_cost') return 'Total trading cost'
  return key
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

const formatMetricValue = (val: any, key = ''): string => {
  if (val === null || val === undefined) return '—'
  if (typeof val === 'number') {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (normalized === 'turnover' || normalized === 'costdrag') {
      return `${val.toFixed(2)}%`
    }
    if (normalized === 'totaltradingcost') return `${val.toFixed(2)} pts`
    if (Number.isInteger(val)) return val.toLocaleString()
    return val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  return String(val)
}

const metricTone = (key: string, value: any): string => {
  const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  const isNumeric = typeof value === 'number'
  const isPositive = isNumeric && value > 0
  const isNegative = isNumeric && value < 0

  if (normalizedKey.includes('winrate')) return 'is-positive'
  if (normalizedKey.includes('return') || normalizedKey.includes('cagr')) {
    return isPositive ? 'is-positive' : isNegative ? 'is-negative' : ''
  }
  if (normalizedKey.includes('drawdown') || normalizedKey.includes('lossrate')) {
    return 'is-negative'
  }
  if (normalizedKey.includes('cost')) return 'is-negative'
  return ''
}

interface StrategyChartProps {
  initialStrategyId?: string
  chartStyle?: 'candles' | 'line'
  onChartStyleChange?: (next: 'candles' | 'line') => void
}

export default function StrategyChart({
  initialStrategyId,
  chartStyle,
  onChartStyleChange,
}: StrategyChartProps = {}) {
  const engine = useEngineStatus()
  const [localChartStyle, setLocalChartStyle] = useState<'candles' | 'line'>(
    chartStyle ?? 'candles'
  )
  const activeChartStyle = chartStyle ?? localChartStyle
  const changeChartStyle = (next: 'candles' | 'line') => {
    if (onChartStyleChange) onChartStyleChange(next)
    else setLocalChartStyle(next)
  }
  const engineUnsupported = engine.phase === 'unsupported'
  // The plan decides the earliest day a run can read: the newest block on
  // Basic, 1998 on Full archive. The field, the submit and the note agree.
  const marketSync = useMarketSyncStatus()
  const planFloor = marketSync.planFloor
  const plan = marketSync.plan
  const [strategies, setStrategies] = useState<StrategyOption[]>([])
  // The strategy library is read from the store on mount.
  const [strategiesLoading, setStrategiesLoading] = useState(true)
  // The registry could not be read, which is not the same as it being empty.
  const [strategiesUnavailable, setStrategiesUnavailable] = useState(false)
  const job = useSyncExternalStore(subscribeRunJob, () => runJob, () => runJob)
  const loading = job.status === 'running'
  const backtestResult = job.result
  const runError = job.error

  const [selectedStrategy, setSelectedStrategy] = useState<string>(runJob.strategyId)
  const [startDate, setStartDate] = useState<string>(runJob.startDate)
  const [endDate, setEndDate] = useState<string>(runJob.endDate)
  const [inputError, setInputError] = useState<string | null>(null)

  // Wall-clock seconds since the run started. A run has no engine-reported
  // percentage yet, so the timer is what tells the reader it is moving.
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (!loading) return
    const started = job.startedAt ?? Date.now()
    const update = () => setElapsed(Math.floor((Date.now() - started) / 1000))
    update()
    const tick = setInterval(update, 1000)
    return () => clearInterval(tick)
  }, [loading, job.startedAt])

  // The form keeps its last values for the next visit, but never overwrites
  // the question a run in flight is answering.
  useEffect(() => {
    if (runJob.status === 'running') return
    setRunJob({ strategyId: selectedStrategy, startDate, endDate })
  }, [selectedStrategy, startDate, endDate])


  useEffect(() => {
    let cancelled = false
    // The runnable strategies live in the browser bundle now: the registry
    // above, executed by the engine worker. No server decides what can run.
    Promise.resolve()
      .then(() =>
        ENGINE_STRATEGIES.map(({ id, name, description }) => ({ id, name, description }))
      )
      .then((data: StrategyOption[]) => {
        if (!cancelled && Array.isArray(data) && data.length > 0) {
          setStrategies(data)
          // Open on the strategy the library handed over, then on the first
          // published one, so a run is one click away either way.
          const handed = data.find((entry) => entry.id === initialStrategyId)?.id
          setSelectedStrategy((current) => handed ?? (current || data[0]!.id))
        }
      })
      .catch(() => {
        if (!cancelled) {
          /* No substitute list. The engine decides what can be run, so a
             locally invented entry only offers a strategy the server will
             reject — which is how one deleted from the registry stayed on
             screen here. An unreachable API shows nothing and says so. */
          setStrategiesUnavailable(true)
        }
      })
      .finally(() => {
        if (!cancelled) setStrategiesLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [initialStrategyId])

  const handleCloseErrors = useCallback(() => {
    setInputError(null)
    setRunJob({ error: null })
  }, [])

  const [preparing, setPreparing] = useState(false)

  const handleRunCalculation = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!startDate) {
      setInputError('Please select a valid start date.')
      return
    }
    if (!selectedStrategy) {
      setInputError('Please select a strategy first.')
      return
    }

    // The plan sets how far back a run can read. A run asked to start before
    // that day begins at the earliest day the device holds, not with an error.
    const start = planFloor && startDate < planFloor ? planFloor : startDate
    if (start !== startDate) setStartDate(start)

    // A run needs whole bundles on disk, and this browser gets them only for
    // the dates it asks for. Fetch them here, where the page can say what it
    // is doing, instead of refusing a run because a background download this
    // browser no longer starts has not finished.
    setInputError(null)
    setPreparing(true)
    try {
      await ensureFilesForRange(start, endDate || null)
    } catch (err) {
      setPreparing(false)
      setInputError(
        err instanceof Error ? err.message : 'Market data for this range could not be downloaded.',
      )
      return
    }
    setPreparing(false)

    // The engine reads whatever bundles this device holds and says nothing
    // about a year it never saw, so a run over a hole would answer with a
    // curve that skips it. Refuse and name the file that never landed.
    const absent = missingFilesForRange(start, endDate || null)
    if (absent.length > 0) {
      const labels = absent
        .map((file) =>
          file.first_session && file.last_session
            ? `${file.first_session.slice(0, 4)}\u2013${file.last_session.slice(0, 4)}`
            : file.key.split('/').pop(),
        )
        .join(', ')
      setInputError(
        `Market data for ${labels} could not be downloaded (${absent.length} file${absent.length === 1 ? '' : 's'}). Running now would skip ${absent.length === 1 ? 'that stretch' : 'those stretches'}, so the run is blocked. Check the connection and try again.`,
      )
      return
    }

    // The run belongs to the module store, so leaving this page neither
    // cancels it nor forgets it.
    startRunJob(selectedStrategy, start, endDate)
  }

  const chartData = useMemo(() => backtestResult?.chart_data || [], [backtestResult])
  const rawMetrics = useMemo(() => backtestResult?.metrics || {}, [backtestResult])

  // The chart core is shared with the stock chart. Equity points carry one
  // value per session; the candle view widens that value into a small body
  // and wick, while the line view reads the same closes. `fit` shows the whole
  // run at once in either style.
  const equityBars: Bar[] = useMemo(() => {
    return chartData.map((point, index) => {
      const close = point.portfolio_value
      const open = index > 0 ? chartData[index - 1]!.portfolio_value : close
      const high = Math.max(open, close) * (open === close ? 1.001 : 1.0005)
      const low = Math.min(open, close) * (open === close ? 0.999 : 0.9995)
      return {
        date: point.date,
        open,
        high,
        low,
        close,
        volume: 0,
      }
    })
  }, [chartData])

  const orderedMetricsList = useMemo(() => {
    if (!rawMetrics || Object.keys(rawMetrics).length === 0) return []

    // Hardcoded layout ordering for metrics
    const metricOrder = [
      'starting_value',
      'ending_value',
      'cagr',
      'sharpe',
      'sortino',
      'psr',
      'win_rate',
      'loss_rate',
      'average_win',
      'average_loss',
      'max_drawdown',
      'turnover',
      'cost_drag',
      'total_trading_cost',
      'expectancy',
      'drawdown_recovery',
      'unrealized_profit',
    ]

    const normalizeKey = (str: string) => str.toLowerCase().replace(/[^a-z0-9]/g, '')

    // Map normalized key representations to actual backend keys
    const rawKeyMap = new Map<string, string>()
    Object.keys(rawMetrics).forEach((k) => {
      rawKeyMap.set(normalizeKey(k), k)
    })

    const items: Array<{ key: string; label: string; value: any }> = []
    const usedRawKeys = new Set<string>()

    // 1. Process target ordered keys
    metricOrder.forEach((targetKey) => {
      const normalizedTarget = normalizeKey(targetKey)
      const actualRawKey = rawKeyMap.get(normalizedTarget)

      if (actualRawKey && rawMetrics[actualRawKey] !== undefined && !usedRawKeys.has(actualRawKey)) {
        usedRawKeys.add(actualRawKey)
        items.push({
          key: actualRawKey,
          label: formatMetricKey(actualRawKey),
          value: rawMetrics[actualRawKey],
        })
      }
    })

    // 2. Append any extra flat metrics not defined in metricOrder.
    // Nested payloads (e.g. rejected_orders) are diagnostic data, not a
    // headline metric, so they are skipped rather than stringified.
    const isDisplayable = (val: unknown) =>
      typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean'

    Object.keys(rawMetrics).forEach((rawKey) => {
      if (!usedRawKeys.has(rawKey) && isDisplayable(rawMetrics[rawKey])) {
        items.push({
          key: rawKey,
          label: formatMetricKey(rawKey),
          value: rawMetrics[rawKey],
        })
      }
    })

    return items
  }, [rawMetrics])

  return (
    <div className="strategy-card">
      {(inputError || runError) && (
        <ErrorToast message={inputError || runError!} onClose={handleCloseErrors} />
      )}

      {/* `has-result` is what lets the rail stick: a sticky rail can only
          travel inside its own grid row, and before a run the rail is the
          tallest thing in that row. */}
      <div className={`strategy-workspace${backtestResult ? ' has-result' : ''}`}>
        <aside className="strategy-library" aria-label="Strategy library">
          <div className="strategy-library-head">
            <span className="strategy-library-title">Strategies</span>
            <span className="strategy-library-count">
              {strategiesLoading ? '…' : strategies.length}
            </span>
          </div>

          <div className="strategy-library-scroll">
            {strategiesLoading && (
              <div className="strategy-library-status">
                <LoaderRow label="Loading the strategy library…" />
              </div>
            )}

            {!strategiesLoading && strategiesUnavailable && (
              <p className="strategy-library-status">
                Could not load the strategy library. The backtest engine did not respond.
              </p>
            )}

            {!strategiesLoading && !strategiesUnavailable && strategies.length === 0 && (
              <p className="strategy-library-status">No published strategies yet.</p>
            )}

            {!strategiesLoading && strategies.length > 0 && (
              <ul className="strategy-library-list">
                {strategies.map((strategy) => {
                  const isActive = strategy.id === selectedStrategy
                  return (
                    <li key={strategy.id}>
                      <button
                        type="button"
                        className={`strategy-row ${isActive ? 'is-active' : ''}`}
                        aria-pressed={isActive}
                        // A run is already in flight; switching underneath it
                        // would leave the results under the wrong name.
                        disabled={loading}
                        onClick={() => {
                          setSelectedStrategy(strategy.id)
                          if (inputError) setInputError(null)
                        }}
                      >
                        <span className="strategy-row-name">{strategy.name}</span>
                        {strategy.description && (
                          <span className="strategy-row-desc">{strategy.description}</span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>

        <div className="strategy-detail">
          {engineUnsupported ? (
            <div className="empty-state">
              <p className="empty-state-title">The engine could not start here</p>
              <p className="empty-state-body">
                Backtests run in this browser against the market cache, and this
                browser did not start the engine. The library still reads; reload
                to try the numbers again.
              </p>
            </div>
          ) : (
          <>
          <div className="strategy-controls-bar">
            <form className="strategy-date-form" onSubmit={handleRunCalculation}>
              <DatePicker
                id="start-date"
                label="Start date"
                value={startDate}
                onChange={(dateStr) => {
                  setStartDate(dateStr)
                  if (inputError) setInputError(null)
                }}
                placeholder="eg: 2024-11-16"
                min={planFloor ?? undefined}
                onBlocked={
                  planFloor
                    ? () => setInputError(`This device holds history from ${planFloor}. Change the plan in Settings for older dates.`)
                    : undefined
                }
              />

              <DatePicker
                id="end-date"
                label="End date (optional)"
                value={endDate}
                onChange={(dateStr) => setEndDate(dateStr)}
                placeholder="Select end date"
              />

              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={loading || preparing || strategiesLoading}
              >
                {preparing ? 'Preparing data…' : loading ? 'Running…' : 'Run backtest'}
              </Button>
            </form>
          </div>

          {planFloor && plan === 'basic' && (
            <p className="strategy-mobile-note">
              * The Basic plan holds history from {planFloor}. Switch to Full archive
              in Settings to run older dates.
            </p>
          )}

          {loading && (
            <div className="run-progress" role="status" aria-live="polite">
              <div className="run-progress-head">
                <span className="run-progress-title">
                  Running {strategies.find((s) => s.id === selectedStrategy)?.name || 'strategy'}…
                </span>
                <span className="run-progress-clock">
                  {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
                </span>
              </div>
              <div className="run-progress-track" aria-hidden="true">
                <span className="run-progress-fill" />
              </div>
              <p className="run-progress-note">
                {engine.phase === 'loading'
                  ? engine.detail || 'Loading the engine. The first run of a visit takes a few extra seconds.'
                  : 'The first run can take a while — the engine is warming and the data is being read. Later runs are much quicker. You can leave this tab and come back; the run keeps going.'}
              </p>
            </div>
          )}

          {!loading && !runError && !backtestResult && !strategiesLoading && (
            <div className="empty-state">
              <p className="empty-state-title">No backtest yet</p>
              <p className="empty-state-body">
                Choose a strategy, set a start date and run it.
              </p>
            </div>
          )}

          {!loading && !runError && backtestResult && (
            <>
              <article className="strategy-chart-container">
                <div className="strategy-chart-header">
                  <div className="strategy-chart-title-row">
                    <h3 className="strategy-title">{backtestResult.strategy_name}</h3>
                    {chartData.length > 0 && (
                      <span className="strategy-subtext">
                        {chartData[0].date} to {chartData[chartData.length - 1].date}
                      </span>
                    )}
                  </div>
                  <div className="strategy-chart-style" role="group" aria-label="Equity chart style">
                    <button
                      type="button"
                      className={activeChartStyle === 'candles' ? 'is-active' : ''}
                      aria-pressed={activeChartStyle === 'candles'}
                      onClick={() => changeChartStyle('candles')}
                    >
                      Candles
                    </button>
                    <button
                      type="button"
                      className={activeChartStyle === 'line' ? 'is-active' : ''}
                      aria-pressed={activeChartStyle === 'line'}
                      onClick={() => changeChartStyle('line')}
                    >
                      Line
                    </button>
                  </div>
                </div>

                <Chart
                  bars={equityBars}
                  ticker={backtestResult.strategy_id}
                  chartStyle={activeChartStyle}
                  variant="equity"
                  valueFormatter={formatNumber}
                  showVolume={false}
                  controls={false}
                  fit
                  flat
                  maxVisible={Infinity}
                />
              </article>

              {orderedMetricsList.length > 0 && (
                <article className="strategy-metrics-card">
                  <h4 className="strategy-metrics-title">Performance metrics</h4>
                  {backtestResult.timings && (
                    <p className="run-timing">{timingLine(backtestResult.timings)}</p>
                  )}
                  <div className="strategy-metrics-table-wrap">
                    <table className="strategy-metrics-table">
                      <thead>
                        <tr>
                          <th scope="col">Metric</th>
                          <th scope="col">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orderedMetricsList.map(({ key, label, value }) => (
                          <tr key={key}>
                            <th scope="row">{label}</th>
                            <td className={metricTone(key, value)}>{formatMetricValue(value, key)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="strategy-metrics-grid">
                    {orderedMetricsList.map(({ key, label, value }) => (
                      <div className="strategy-metric" key={key}>
                        <span className="strategy-metric-label">{label}</span>
                        <span className={`strategy-metric-value ${metricTone(key, value)}`}>
                          {formatMetricValue(value, key)}
                        </span>
                      </div>
                    ))}
                  </div>
                </article>
              )}
            </>
          )}
          </>
          )}
        </div>
      </div>

      {backtestResult && <TradeResults trades={backtestResult.trades ?? null} />}

      <StrategyGuide />
    </div>
  )
}
