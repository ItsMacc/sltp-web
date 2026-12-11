// ResearchPage.tsx — Price history workspace: ticker list, chart, stats
//
// Bars come from the browser's OPFS market cache (queryMarketDataProgressively /
// queryQuotes) instead of the Python API server. The Strategies tab runs the
// same sltp engine in a worker over that same cache: it mounts the OPFS
// directory at sltp's own cache path and reads only the history a run asks
// for, so a backtest never downloads a file the sync already holds.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent,
} from 'react'
import { Search, X } from 'lucide-react'
import Chart, { type Bar } from '../components/Chart'
import StrategyChart from '../components/StrategyChart'
import { LoaderRow } from '../ui/Loader'
import { GlossaryText } from '../components/GlossaryText'
import { STRATEGY_GLOSSARY } from '../../lib/glossary'
import './ResearchPage.css'
import {
  chartMaxBarsToNumber,
  readChartMaxBars,
  readPriceCurrency,
  readStrategyChartStyle,
  type ResearchTimeframe,
  type StrategyChartStyle,
} from '../../lib/settings'
import {
  convertBars,
  currencySymbol,
  formatMoney,
  formatNumber,
  resolveCurrency,
} from '../../lib/currency'
import {
  getFxTable,
  getTickerDirectory,
  queryMarketDataProgressively,
  queryQuotes,
  useMarketSyncStatus,
  type Quote,
  type TickerInfo,
} from '../store'
import type { FxTable } from '../store/parquet'

/**
 * The stretches this device can read, from the plan's floor: the plan is what
 * decides how far back a chart may look, not the kind of device.
 *
 * A year is 365.25 days; a length is offered only when the floor reaches it.
 * 'all' is always offered and means "from the floor", so the button never
 * promises a date the device cannot show.
 */
function timeframesFor(floor: string | null): ResearchTimeframe[] {
  if (!floor) return ['1y', '2y']
  const years = (Date.now() - new Date(floor).getTime()) / 31_557_600_000
  const list: ResearchTimeframe[] = ['1y', '2y']
  if (years >= 5) list.push('5y')
  if (years >= 10) list.push('10y')
  list.push('all')
  return list
}

const TIMEFRAME_LABEL: Record<ResearchTimeframe, string> = {
  '1y': '1Y',
  '2y': '2Y',
  '5y': '5Y',
  '10y': '10Y',
  all: 'all history',
}

// The watchlist quotes itself as it scrolls: each scroll near the end pulls
// in another batch, and one batched OPFS read covers the whole batch.
const QUOTE_BATCH = 24

/* Stable empty series so the derived stats below do not recompute per render. */
const NO_BARS: Bar[] = []


type Mode = 'stocks' | 'strategies'
type ChartStyle = 'candles' | 'line'

interface StockHistory {
  ticker: string
  name?: string
  data: Bar[]
}

interface ResearchPageProps {
  userId?: string
  initialSettings?: { defaultTimeframe?: string; [key: string]: any }
  /** Opens straight into strategy mode with this strategy picked. */
  initialStrategyId?: string
}

// Prices sit on today's share basis, so an old bar in a fund that reverse-split reads as
// a six-figure number. Past five digits a short suffix keeps the table and the strip from
// overflowing; below that, two decimals are what a quote needs.
const priceText = (value: number) => {
  const abs = Math.abs(value)
  if (abs >= 1_000_000_000_000) return `${(value / 1_000_000_000_000).toFixed(1)}T`
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// A value that rounds to zero loses its sign, so the list never shows "-0.00%".
const signedText = (value: number, digits = 2) => {
  const rounded = Number(value.toFixed(digits));
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return safe === 0 ? safe.toFixed(digits) : `${safe > 0 ? '+' : ''}${safe.toFixed(digits)}`;
};

const compactVolume = (value: number) => {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toFixed(0)
}

const dateText = (iso: string) => {
  if (!iso) return ''
  const parsed = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleDateString(undefined, { month: 'short', day: '2-digit', year: 'numeric' })
}

// A timeframe is a start date for the OPFS query. The end stays open so the
// chart always reaches the latest cached session. 'all' starts at the plan's
// floor, so a Basic device shows its whole block and Full archive shows 1998.
const timeframeStart = (
  timeframe: ResearchTimeframe,
  floor: string | null,
): string | undefined => {
  if (timeframe === 'all') return floor ?? undefined
  const years = timeframe === '1y' ? 1 : timeframe === '2y' ? 2 : timeframe === '5y' ? 5 : 10
  const date = new Date()
  date.setFullYear(date.getFullYear() - years)
  return date.toISOString().slice(0, 10)
}

// Range return, extremes, yearly volatility, deepest drawdown, and the
// average day's volume — all read off the bars already on screen.
const computeStats = (bars: Bar[]) => {
  if (bars.length < 2) return null

  const first = bars[0]!
  const last = bars[bars.length - 1]!
  let high = -Infinity
  let low = Infinity
  let volumeSum = 0
  let peak = first.close
  let maxDrawdown = 0
  const returns: number[] = []

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]!
    high = Math.max(high, bar.high)
    low = Math.min(low, bar.low)
    volumeSum += bar.volume
    peak = Math.max(peak, bar.close)
    const drawdown = peak !== 0 ? ((bar.close - peak) / peak) * 100 : 0
    maxDrawdown = Math.min(maxDrawdown, drawdown)
    if (i > 0) {
      const previous = bars[i - 1]!.close
      if (previous !== 0) returns.push((bar.close - previous) / previous)
    }
  }

  const mean = returns.reduce((sum, value) => sum + value, 0) / Math.max(1, returns.length)
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, returns.length - 1)
  const volatility = Math.sqrt(variance) * Math.sqrt(252) * 100

  return {
    rangePct: first.close !== 0 ? ((last.close - first.close) / first.close) * 100 : 0,
    high,
    low,
    volatility,
    maxDrawdown,
    avgVolume: volumeSum / bars.length,
  }
}


/* ---------- Segmented control ---------- */

interface SegmentedOption<T extends string> {
  id: T
  label: string
}

/**
 * One control renders both the page's tab pair and the two option groups in
 * the chart panel. Tabs move with the arrow keys and expose aria-selected;
 * the smaller groups are plain pressed buttons, which is what they are.
 */
function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  kind = 'group',
  size = 'sm',
  className = '',
}: {
  options: SegmentedOption<T>[]
  value: T
  onChange: (next: T) => void
  ariaLabel: string
  kind?: 'tabs' | 'group'
  size?: 'sm' | 'md'
  className?: string
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([])

  const move = (from: number, step: number) => {
    const next = (from + step + options.length) % options.length
    const option = options[next]
    if (!option) return
    onChange(option.id)
    buttons.current[next]?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      move(index, 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(index, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      onChange(options[0]!.id)
      buttons.current[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      onChange(options[options.length - 1]!.id)
      buttons.current[options.length - 1]?.focus()
    }
  }

  return (
    <div
      className={`seg-control is-${size} ${className}`.trim()}
      role={kind === 'tabs' ? 'tablist' : 'group'}
      aria-label={ariaLabel}
    >
      {options.map((option, index) => {
        const active = option.id === value
        return (
          <button
            key={option.id}
            ref={(element) => {
              buttons.current[index] = element
            }}
            type="button"
            role={kind === 'tabs' ? 'tab' : undefined}
            aria-selected={kind === 'tabs' ? active : undefined}
            aria-pressed={kind === 'tabs' ? undefined : active}
            tabIndex={kind === 'tabs' && !active ? -1 : undefined}
            className={`seg-option${active ? ' is-active' : ''}`}
            onClick={() => onChange(option.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

const MODE_OPTIONS: SegmentedOption<Mode>[] = [
  { id: 'stocks', label: 'Stocks' },
  { id: 'strategies', label: 'Strategies' },
]

const STYLE_OPTIONS: SegmentedOption<ChartStyle>[] = [
  { id: 'candles', label: 'Candles' },
  { id: 'line', label: 'Line' },
]

const timeframeOptionsFor = (
  timeframes: ResearchTimeframe[],
): SegmentedOption<ResearchTimeframe>[] =>
  timeframes.map((tf) => ({ id: tf, label: tf.toUpperCase() }))

export default function ResearchPage({ initialSettings, initialStrategyId }: ResearchPageProps) {
  // The plan's floor decides the offered lengths; the buttons follow it live
  // when the plan changes, with no reload.
  const marketSync = useMarketSyncStatus()
  const timeframes = useMemo(
    () => timeframesFor(marketSync.planFloor),
    [marketSync.planFloor],
  )
  const timeframeOptions = useMemo(() => timeframeOptionsFor(timeframes), [timeframes])
  // A run handed over from the strategy library skips the stock chart entirely:
  // the reader asked for one strategy over a date range, not a ticker.
  const [mode, setMode] = useState<Mode>(initialStrategyId ? 'strategies' : 'stocks')
  // Which side the view slides in from after a switch. Empty on first paint, so
  // opening the page does not animate.
  const [swap, setSwap] = useState<'' | 'forward' | 'back'>('')
  const [allTickers, setAllTickers] = useState<TickerInfo[]>([])
  // The ticker list is read from the OPFS catalog on mount.
  const [tickersLoading, setTickersLoading] = useState(true)
  const [query, setQuery] = useState('')
  // The list filter and its quote prefetch react to a settled query, not
  // every keystroke: without this, typing "AAPL" launches four separate
  // worker quote scans (one per letter) that queue behind the chart's own
  // parses. The field itself stays immediate; only the work waits.
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null)

  const [timeframe, setTimeframe] = useState<ResearchTimeframe>(() => {
    const savedTf = initialSettings?.defaultTimeframe?.toLowerCase() as ResearchTimeframe
    return timeframes.includes(savedTf) ? savedTf : '1y'
  })
  const [chartStyle, setChartStyle] = useState<ChartStyle>(
    initialSettings?.chartStyle === 'line' ? 'line' : 'candles'
  )
  const [strategyChartStyle, setStrategyChartStyle] = useState<StrategyChartStyle>(
    readStrategyChartStyle(initialSettings)
  )

  const [stockData, setStockData] = useState<StockHistory | null>(null)
  // A foreign listing opens in its own currency; this is the reader asking to
  // see the same quote in theirs. Reset whenever the symbol changes, so one
  // converted chart never makes the next ticker look converted too.
  const [showConverted, setShowConverted] = useState(false)
  const [fx, setFx] = useState<FxTable | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Bumped by "Try again" so the fetch effect runs again for the same ticker.
  const [reloadKey, setReloadKey] = useState(0)

  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [quoteLimit, setQuoteLimit] = useState(QUOTE_BATCH)
  const quotesRef = useRef<Record<string, Quote>>({})
  // The chart has already read the last two bars by the time it paints, so the
  // row of the symbol on screen can show its price straight away. Without this
  // the active row sat on a dash until the batched quote read returned, which
  // is the one row the reader is looking at.
  const rememberQuote = useCallback((symbol: string, bars: Bar[]) => {
    if (bars.length < 2) return
    const last = bars[bars.length - 1]!
    const previous = bars[bars.length - 2]!
    if (!last.close || !previous.close) return
    const known = quotesRef.current[symbol]
    if (known && known.price === last.close) return
    const quote: Quote = {
      price: last.close,
      changePct: ((last.close - previous.close) / previous.close) * 100,
    }
    quotesRef.current = { ...quotesRef.current, [symbol]: quote }
    setQuotes(quotesRef.current)
  }, [])
  // The engine boots on the first actual backtest, never on page load and
  // never through a silent benchmark run. Stocks read parquet, not Pyodide,
  // and must never wait on it.

  // On phones the list is a sheet over the chart, opened from the search bar.
  const [listOpen, setListOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!listOpen) return
    searchRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setListOpen(false)
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    // Searching takes over the screen: the header is hidden for as long as the
    // sheet is open, so no part of the page frame draws over it.
    document.body.classList.add('ticker-sheet-open')
    // The sheet is sized from the visual viewport, not from `dvh`. A keyboard
    // that resizes the page shrinks the visual viewport, and one that paints
    // over it (iOS Safari) shrinks it too while moving its offset down; reading
    // both numbers means the sheet always occupies exactly the part of the
    // screen the browser is showing, so the search field cannot end up under
    // the status bar and the footer cannot end up under the keyboard.
    const viewport = window.visualViewport
    const root = document.documentElement.style
    const syncViewport = () => {
      const height = viewport?.height ?? window.innerHeight
      // How much of the window the visible area does not cover: the keyboard,
      // and the browser's own bars. Only that much pan can be the keyboard
      // moving the page; a larger offset is the page's own scroll, and shifting
      // the sheet by it would drag the sheet off the bottom of the screen.
      const covered = Math.max(0, window.innerHeight - height)
      const top = Math.min(Math.max(0, viewport?.offsetTop ?? 0), covered)
      root.setProperty('--ticker-shell-top', `${Math.round(top)}px`)
      root.setProperty('--ticker-shell-height', `${Math.round(height)}px`)
    }
    syncViewport()
    // The browser settles the viewport a moment after the sheet mounts and the
    // field takes focus, so the numbers get one more read once that is done.
    const settle = window.setTimeout(syncViewport, 250)
    viewport?.addEventListener('resize', syncViewport)
    viewport?.addEventListener('scroll', syncViewport)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(settle)
      document.body.style.overflow = ''
      document.body.classList.remove('ticker-sheet-open')
      viewport?.removeEventListener('resize', syncViewport)
      viewport?.removeEventListener('scroll', syncViewport)
      root.removeProperty('--ticker-shell-top')
      root.removeProperty('--ticker-shell-height')
    }
  }, [listOpen])

  useEffect(() => {
    if (initialSettings?.defaultTimeframe) {
      const savedTf = initialSettings.defaultTimeframe.toLowerCase() as ResearchTimeframe
      if (timeframes.includes(savedTf)) {
        setTimeframe(savedTf)
      }
    }
    if (initialSettings?.chartStyle === 'line' || initialSettings?.chartStyle === 'candles') {
      setChartStyle(initialSettings.chartStyle as ChartStyle)
    }
    if (initialSettings?.strategyChartStyle === 'line' || initialSettings?.strategyChartStyle === 'candles') {
      setStrategyChartStyle(initialSettings.strategyChartStyle)
    }
  }, [initialSettings?.defaultTimeframe, initialSettings?.chartStyle, initialSettings?.strategyChartStyle, timeframes])

  // A plan change can remove the length on screen (a 10Y view after a drop to
  // Basic). The chart falls back to 1Y at once, without an extra render.
  const visibleTimeframe: ResearchTimeframe = timeframes.includes(timeframe)
    ? timeframe
    : '1y'

  useEffect(() => {
    let cancelled = false
    getTickerDirectory()
      .then((data: TickerInfo[]) => {
        if (cancelled) return
        const list = Array.isArray(data) ? data : []
        setAllTickers(list)
        // Open on a chart rather than an empty frame: Apple when it is in the
        // universe, otherwise whatever the list starts with.
        const symbols = list.map(({ ticker }) => ticker)
        setSelectedTicker((current) => current ?? (symbols.includes('AAPL') ? 'AAPL' : (symbols[0] ?? null)))
      })
      .catch(() => {
        if (!cancelled) setAllTickers([])
      })
      .finally(() => {
        if (!cancelled) setTickersLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 120)
    return () => clearTimeout(timer)
  }, [query])

  // Typing narrows the list in place; the matches stay in the same scroll
  // area instead of hanging under the field.
  const filteredTickers = useMemo(() => {
    const q = debouncedQuery.trim().toLocaleLowerCase()
    if (!q) return allTickers

    const startsWithMatches: TickerInfo[] = []
    const containsMatches: TickerInfo[] = []
    const nameMatches: TickerInfo[] = []

    for (const item of allTickers) {
      const symbol = item.ticker.toLocaleLowerCase()
      const name = item.name.toLocaleLowerCase()
      if (symbol.startsWith(q)) {
        startsWithMatches.push(item)
      } else if (symbol.includes(q)) {
        containsMatches.push(item)
      } else if (name.includes(q)) {
        nameMatches.push(item)
      }
    }

    return [...startsWithMatches, ...containsMatches, ...nameMatches]
  }, [debouncedQuery, allTickers])

  const visibleTickers = useMemo(
    () => filteredTickers.slice(0, quoteLimit),
    [filteredTickers, quoteLimit]
  )

  // One batched OPFS read covers the newly visible tickers: the quote strip
  // never parses a file per row. Overlapping runs merge idempotently, so a
  // fast scroll cannot lose or duplicate a quote.
  useEffect(() => {
    if (mode !== 'stocks') return

    const needed = visibleTickers
      .map(({ ticker }) => ticker)
      .filter((ticker) => !quotesRef.current[ticker])
    if (needed.length === 0) return
    // The symbol on screen is read first. Its row is the one the reader just
    // picked, and the batch behind it can wait.
    if (selectedTicker) {
      const at = needed.indexOf(selectedTicker)
      if (at > 0) {
        needed.splice(at, 1)
        needed.unshift(selectedTicker)
      }
    }

    let cancelled = false
    void queryQuotes(needed)
      .then((fresh) => {
        if (cancelled) return
        const entries = Object.entries(fresh).filter(([ticker]) => !quotesRef.current[ticker])
        if (entries.length === 0) return
        quotesRef.current = { ...quotesRef.current, ...Object.fromEntries(entries) }
        setQuotes(quotesRef.current)
      })
      .catch(() => {
        // A row without a quote keeps its symbol and a placeholder; the chart
        // for that ticker still loads normally when it is picked.
      })
    return () => {
      cancelled = true
    }
    // A quote read that ran before the manifest landed comes back empty, so the
    // list kept its dashes until the reader scrolled. The dataset version is a
    // dependency, which makes the read run again as soon as there is data.
  }, [visibleTickers, mode, selectedTicker, marketSync.version])

  // Bars come from OPFS, newest file first, so the chart can paint the recent
  // years while deeper history is still parsing. The cancelled flag drops a
  // late response when the ticker changes mid-parse.
  useEffect(() => {
    if (!selectedTicker || mode !== 'stocks') return

    let cancelled = false
    let painted = false
    const symbol = selectedTicker
    setLoading(true)
    setError(null)

    // Paint from the first file that lands (the 2MB tail on a new device),
    // then extend the same chart as older years arrive. The spinner is gone
    // the moment there is something to draw.
    queryMarketDataProgressively(symbol, timeframeStart(visibleTimeframe, marketSync.planFloor), undefined, (bars) => {
      if (cancelled || bars.length === 0) return
      painted = true
      rememberQuote(symbol, bars)
      setStockData({
        ticker: symbol,
        name: allTickers.find((item) => item.ticker === symbol)?.name,
        data: bars,
      })
      setLoading(false)
    })
      .then((bars) => {
        if (cancelled) return
        // OPFS resolves instead of rejecting when a symbol simply has no
        // bars, so an empty series becomes the same error card as a failed
        // fetch rather than a blank panel.
        if (bars.length === 0) {
          setError(`No price history found for ${symbol}.`)
          setStockData(null)
          return
        }
        rememberQuote(symbol, bars)
        setStockData({
          ticker: symbol,
          name: allTickers.find((item) => item.ticker === symbol)?.name,
          data: bars,
        })
      })
      .catch((err: Error) => {
        if (!cancelled && !painted) setError(err.message || 'Something went wrong fetching that ticker.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [selectedTicker, visibleTimeframe, mode, reloadKey, allTickers, rememberQuote])

  const handleSelectTicker = (symbol: string) => {
    setSelectedTicker(symbol)
    setListOpen(false)
  }

  const handleSearch = (value: string) => {
    setQuery(value.toUpperCase())
    setQuoteLimit(QUOTE_BATCH)
  }

  const handleWatchlistScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    if (element.scrollTop + element.clientHeight < element.scrollHeight - 120) return
    setQuoteLimit((limit) => (limit >= filteredTickers.length ? limit : limit + QUOTE_BATCH))
  }

  const switchMode = useCallback((next: Mode) => {
    if (next === mode) return

    // The view arrives from the side of the tab that was picked: right for
    // Strategies, left for Stocks.
    const movingRight =
      MODE_OPTIONS.findIndex((option) => option.id === next) >
      MODE_OPTIONS.findIndex((option) => option.id === mode)
    setSwap(movingRight ? 'forward' : 'back')

    // The chosen ticker survives a trip to the other view and back; only
    // the loaded bars are dropped so they are fetched fresh on return.
    setMode(next)
    setStockData(null)
    setError(null)
    setQuery('')
    setQuoteLimit(QUOTE_BATCH)
  }, [mode])

  const bars = stockData?.data ?? NO_BARS

  // -------- Currency --------
  // The catalogue knows the venue and the quote currency of every listing.
  // "My currency" is the Settings choice, or the region when it is on auto.
  const tickerInfo = useMemo(
    () => allTickers.find((item) => item.ticker === selectedTicker) ?? null,
    [allTickers, selectedTicker],
  )
  const localCurrency = tickerInfo?.currency || 'USD'
  const myCurrency = resolveCurrency(readPriceCurrency(initialSettings))
  const foreign = (tickerInfo?.universe ?? 'US') !== 'US'
  const converting = showConverted && foreign && localCurrency !== myCurrency

  useEffect(() => {
    setShowConverted(false)
  }, [selectedTicker])

  useEffect(() => {
    if (!converting || fx) return
    let cancelled = false
    getFxTable()
      .then((table) => {
        if (!cancelled) setFx(table)
      })
      .catch(() => {
        // No FX table means the quote stays in its own currency; a silent
        // fallback beats an error card over a chart that did load.
      })
    return () => {
      cancelled = true
    }
  }, [converting, fx])

  const shownCurrency = converting && fx ? myCurrency : localCurrency
  const displayBars = useMemo(
    () => (converting && fx ? convertBars(bars, localCurrency, myCurrency, fx) : bars),
    [bars, converting, fx, localCurrency, myCurrency],
  )

  const lastBar = displayBars.length > 0 ? displayBars[displayBars.length - 1] : null
  const firstBar = displayBars.length > 0 ? displayBars[0] : null
  // The percentage only. The dollar difference between the first and last bar is
  // not a real gain or loss for a fund that split inside the range: every price
  // before the split has been restated, so the two ends are not comparable dollars.
  const rangePct =
    firstBar && lastBar && firstBar.close !== 0
      ? ((lastBar.close - firstBar.close) / firstBar.close) * 100
      : 0
  const stats = useMemo(() => computeStats(displayBars), [displayBars])

  // The chart gets every bar in the timeframe, in the currency the header is
  // showing, so the axis and the quote cannot disagree.
  const chartBars = displayBars

  const searching = debouncedQuery.trim().length > 0
  const quoteName =
    stockData?.name || allTickers.find((item) => item.ticker === selectedTicker)?.name
  // What the panel can say before the history lands: the symbol's name and its
  // last price, both already in memory from the list.
  const pendingName = allTickers.find((item) => item.ticker === selectedTicker)?.name
  const pendingQuote = selectedTicker ? quotes[selectedTicker] : undefined

  return (
    <div className="research-page">
      <div className="research-top">
        <h1 className="research-sr-only">Research</h1>
        <Segmented
          options={MODE_OPTIONS}
          value={mode}
          onChange={switchMode}
          ariaLabel="Research view"
          kind="tabs"
          size="md"
          className="mode-switch"
        />
      </div>

      <div className={`research-view${swap ? ` is-${swap}` : ''}`} key={mode}>
        <div className="research-workspace">
          {mode === 'stocks' && (
            <>
              <button
                type="button"
                className="ticker-trigger"
                onClick={() => setListOpen(true)}
                aria-expanded={listOpen}
              >
                <Search size={14} aria-hidden="true" />
                Search ticker or company
              </button>

              {listOpen && (
                <button
                  type="button"
                  className="ticker-backdrop"
                  aria-label="Close ticker list"
                  onClick={() => setListOpen(false)}
                />
              )}

              <aside className={`ticker-panel${listOpen ? ' is-open' : ''}`} aria-label="Tickers">
                <div className="ticker-search">
                  <Search size={14} aria-hidden="true" className="ticker-search-icon" />
                  <input
                    ref={searchRef}
                    type="text"
                    value={query}
                    onChange={(event) => handleSearch(event.target.value)}
                    placeholder="Search ticker or company"
                    className="ticker-search-input"
                    aria-label="Search ticker or company"
                  />
                  {query && (
                    <button
                      type="button"
                      className="ticker-search-clear"
                      onClick={() => handleSearch('')}
                      aria-label="Clear search"
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ticker-close"
                    onClick={() => setListOpen(false)}
                    aria-label="Close ticker list"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                <div className="ticker-head" aria-hidden="true">
                  <span>Symbol</span>
                  <span className="is-last">Last</span>
                </div>

                <div className="ticker-scroll" onScroll={handleWatchlistScroll}>
                  {tickersLoading && (
                    <div className="ticker-status">
                      <LoaderRow label="Loading tickers…" />
                    </div>
                  )}

                  {!tickersLoading && filteredTickers.length === 0 && (
                    <p className="ticker-status">No ticker matches “{debouncedQuery}”.</p>
                  )}

                  {!tickersLoading && filteredTickers.length > 0 && (
                    <ul className="ticker-list">
                      {visibleTickers.map(({ ticker: symbol, name }) => {
                        const quote = quotes[symbol]
                        const isActive = symbol === selectedTicker
                        const up = quote ? quote.changePct >= 0 : true

                        return (
                          <li key={symbol} className="ticker-item">
                            <button
                              type="button"
                              className={`ticker-row${isActive ? ' is-active' : ''}`}
                              aria-pressed={isActive}
                              onClick={() => handleSelectTicker(symbol)}
                            >
                              <span className="ticker-identity">
                                <span className="ticker-symbol">{symbol}</span>
                                <span className="ticker-name">{name}</span>
                              </span>
                              <span className="ticker-figures">
                                <span className="ticker-price">
                                  {quote ? priceText(quote.price) : '—'}
                                </span>
                                <span
                                  className={`ticker-change ${
                                    quote ? (up ? 'is-up' : 'is-down') : ''
                                  }`}
                                >
                                  {quote ? `${signedText(quote.changePct)}%` : '·'}
                                </span>
                              </span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>

                <div className="ticker-foot">
                  {searching
                    ? `${filteredTickers.length.toLocaleString()} match${filteredTickers.length === 1 ? '' : 'es'}`
                    : `Showing ${visibleTickers.length.toLocaleString()} of ${filteredTickers.length.toLocaleString()} tickers`}
                </div>
              </aside>

              {loading && selectedTicker && (
                <section className="quote-panel is-busy" aria-busy="true">
                  {/* The price is already known from the list quote, so the
                      panel shows the symbol and its last price at once and
                      only the history waits. A blank panel made a switch feel
                      slower than it is. */}
                  <header className="quote-head">
                    <div className="quote-identity">
                      <div className="quote-naming">
                        <h2 className="quote-symbol">{selectedTicker}</h2>
                        {pendingName && <span className="quote-name">{pendingName}</span>}
                      </div>
                      {pendingQuote && (
                        <p className="quote-price-row">
                          <span className="quote-price">
                            {formatMoney(pendingQuote.price, localCurrency)}
                          </span>
                          <span
                            className={`quote-change ${pendingQuote.changePct >= 0 ? 'is-up' : 'is-down'}`}
                          >
                            {signedText(pendingQuote.changePct)}%
                          </span>
                          <span className="quote-span">vs previous close</span>
                        </p>
                      )}
                    </div>
                  </header>
                  <LoaderRow label={`Loading ${selectedTicker} history…`} />
                </section>
              )}

              {!loading && error && selectedTicker && (
                <section className="quote-panel">
                  <div className="research-state">
                    <p className="research-state-title">
                      Could not load price history for {selectedTicker}.
                    </p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setReloadKey((key) => key + 1)}
                    >
                      Try again
                    </button>
                  </div>
                </section>
              )}

              {!loading && !error && lastBar && (
                <section className="quote-panel" aria-label={`${selectedTicker} price history`}>
                  <header className="quote-head">
                    <div className="quote-identity">
                      <div className="quote-naming">
                        <h2 className="quote-symbol">{stockData?.ticker ?? selectedTicker}</h2>
                        {quoteName && <span className="quote-name">{quoteName}</span>}
                        {tickerInfo && (
                          <span className="quote-venue">
                            {[tickerInfo.exchange, tickerInfo.country || tickerInfo.market]
                              .filter(Boolean)
                              .join(' \u00b7 ')}
                          </span>
                        )}
                      </div>
                      <p className="quote-price-row">
                        <span className="quote-price">
                          {formatMoney(lastBar.close, shownCurrency)}
                        </span>
                        <span className={`quote-change ${rangePct >= 0 ? 'is-up' : 'is-down'}`}>
                          {signedText(rangePct)}%
                        </span>
                        <span className="quote-span">over {TIMEFRAME_LABEL[visibleTimeframe]}</span>
                      </p>
                      {converting && fx && (
                        <p className="quote-conversion-note">
                          Converted from {localCurrency} at the day&apos;s rate. The chart moves with it.
                        </p>
                      )}
                    </div>

                    <div className="quote-controls">
                      {foreign && localCurrency !== myCurrency && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm quote-currency-toggle"
                          onClick={() => setShowConverted((value) => !value)}
                        >
                          {showConverted
                            ? `Show in ${currencySymbol(localCurrency)} ${localCurrency}`
                            : `Show in ${currencySymbol(myCurrency)} ${myCurrency}`}
                        </button>
                      )}
                      <Segmented
                        options={STYLE_OPTIONS}
                        value={chartStyle}
                        onChange={setChartStyle}
                        ariaLabel="Chart style"
                      />
                      <Segmented
                        options={timeframeOptions}
                        value={visibleTimeframe}
                        onChange={setTimeframe}
                        ariaLabel="Timeframe"
                        className="is-timeframe"
                      />
                    </div>
                  </header>

                  <p className="quote-ohlc">
                    <span className="quote-date">
                      {dateText(lastBar.date)} {'\u00b7'} {shownCurrency}
                    </span>
                    <span><span className="quote-ohlc-label">Open</span> <b>{formatNumber(lastBar.open, shownCurrency)}</b></span>
                    <span><span className="quote-ohlc-label">High</span> <b>{formatNumber(lastBar.high, shownCurrency)}</b></span>
                    <span><span className="quote-ohlc-label">Low</span> <b>{formatNumber(lastBar.low, shownCurrency)}</b></span>
                    <span><span className="quote-ohlc-label">Close</span> <b>{formatNumber(lastBar.close, shownCurrency)}</b></span>
                    <span><span className="quote-ohlc-label">Volume</span> <b>{compactVolume(lastBar.volume)}</b></span>
                  </p>

                  <Chart
                    bars={chartBars}
                    ticker={stockData?.ticker ?? selectedTicker ?? ''}
                    chartStyle={chartStyle}
                    showAll={visibleTimeframe === 'all'}
                    maxVisible={chartMaxBarsToNumber(readChartMaxBars(initialSettings))}
                    defaultZoom={
                      typeof initialSettings?.defaultZoom === 'number'
                        ? initialSettings.defaultZoom
                        : undefined
                    }
                    showQuote={false}
                  />

                  {stats && (
                    <div className="quote-stats">
                      <div className="quote-stat">
                        <span className="quote-stat-label">Range return</span>
                        <span
                          className={`quote-stat-value ${stats.rangePct >= 0 ? 'is-up' : 'is-down'}`}
                        >
                          {signedText(stats.rangePct)}%
                        </span>
                        <span className="quote-stat-note">Over {TIMEFRAME_LABEL[visibleTimeframe]}</span>
                      </div>
                      <div className="quote-stat">
                        <span className="quote-stat-label">High</span>
                        <span className="quote-stat-value">{formatMoney(stats.high, shownCurrency)}</span>
                        <span className="quote-stat-note">Highest price</span>
                      </div>
                      <div className="quote-stat">
                        <span className="quote-stat-label">Low</span>
                        <span className="quote-stat-value">{formatMoney(stats.low, shownCurrency)}</span>
                        <span className="quote-stat-note">Lowest price</span>
                      </div>
                      <div className="quote-stat">
                        <span className="quote-stat-label">
                          <GlossaryText text="Volatility" glossary={STRATEGY_GLOSSARY} />
                        </span>
                        <span className="quote-stat-value">{stats.volatility.toFixed(1)}%</span>
                        <span className="quote-stat-note">Yearly, from daily moves</span>
                      </div>
                      <div className="quote-stat">
                        <span className="quote-stat-label">
                          <GlossaryText text="Max drawdown" glossary={STRATEGY_GLOSSARY} />
                        </span>
                        <span className="quote-stat-value is-down">
                          {stats.maxDrawdown.toFixed(1)}%
                        </span>
                        <span className="quote-stat-note">Peak to trough</span>
                      </div>
                      <div className="quote-stat">
                        <span className="quote-stat-label">Avg volume</span>
                        <span className="quote-stat-value">{compactVolume(stats.avgVolume)}</span>
                        <span className="quote-stat-note">Shares traded per day</span>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {!loading && !error && !lastBar && !selectedTicker && (
                <section className="quote-panel">
                  <div className="research-state">
                    <p className="research-state-title">No ticker selected</p>
                    <p className="research-state-body">
                      Pick a symbol from the list to load its price history.
                    </p>
                  </div>
                </section>
              )}
            </>
          )}

          {mode === 'strategies' && (
            <StrategyChart
              initialStrategyId={initialStrategyId}
              chartStyle={strategyChartStyle}
              onChartStyleChange={setStrategyChartStyle}
            />
          )}
        </div>

      </div>
    </div>
  )
}
