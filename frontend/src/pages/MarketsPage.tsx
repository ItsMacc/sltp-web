// MarketsPage.tsx — Markets terminal: a Bloomberg-style mosaic of panels.
//
// Same Phase 1 data as before (OPFS quotes, local follows, static Learn copy).
// Only the composition changed: a full-width Today tape, a tall My stocks
// panel beside Signals and News, a wide My strategies panel beside Learn,
// and a full-width research desk strip.

import { useEffect, useMemo, useRef, useState } from 'react';
import Button from '../ui/Button';
import {
  getTickerDirectory,
  queryMarketData,
  queryQuotes,
  useMarketSyncStatus,
  type Quote,
  type TickerInfo,
} from '../store';
import {
  loadWatchlistItems,
  normalizeTickers,
  saveWatchlistItems,
} from '../../lib/watchlistStore';
import {
  DEFAULT_FOLLOW_SETTINGS,
  loadMarketsFollows,
  saveMarketsFollows,
  type MarketsFollowSettings,
} from '../../lib/marketsFollows';
import { STRATEGIES } from '../data/strategies';
import { OUTLOOK } from '../data/strategyOutlook';
import './MarketsPage.css';

interface MarketsPageProps {
  onNavigate: (tab: string) => void;
  userId?: string;
  initialSettings?: unknown;
}

const TODAY_SYMBOLS = ['SPY', 'QQQ', 'DIA', 'GLD', 'TLT', 'UUP'];
const TODAY_LABELS: Record<string, string> = {
  SPY: 'US large cap',
  QQQ: 'US tech 100',
  DIA: 'US blue chip',
  GLD: 'Gold',
  TLT: 'Long Treasury',
  UUP: 'US dollar',
};

const BEGINNER_TIPS: string[] = [
  'A signal is a rule output, not a buy order. Read the rule before you act on it.',
  'Spread risk across names. One position should never decide the month.',
  'Costs compound too. Fees and spread come out of every round trip.',
  'A backtest shows what rules did in past data. It does not predict the next year.',
  'Write the exit before the entry. Know what would make you sell.',
  'Cash is a position. Sitting out a bad stretch is a valid outcome.',
  'Check the trend first, then the story. Price pays no attention to headlines.',
  'Rebalance on a schedule, not on a feeling. Quarterly beats daily for most books.',
];

function dayOfYear(now = new Date()): number {
  const start = new Date(now.getFullYear(), 0, 0).getTime();
  return Math.floor((now.getTime() - start) / 86_400_000);
}

function formatPrice(value: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSigned(value: number): string {
  const rounded = Number(value.toFixed(2));
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  if (safe === 0) return '0.00%';
  return `${safe > 0 ? '+' : ''}${safe.toFixed(2)}%`;
}

function extraSymbolsOf(settings: MarketsFollowSettings): string[] {
  return normalizeTickers(settings.extra_symbols.split(/[^a-zA-Z.]+/));
}

interface PriceCheckRow {
  symbol: string;
  price: number | null;
  change20: number | null;
}

export default function MarketsPage({ onNavigate, userId }: MarketsPageProps) {
  const sync = useMarketSyncStatus();
  const [todayQuotes, setTodayQuotes] = useState<Record<string, Quote>>({});
  const [todayState, setTodayState] = useState<'loading' | 'ready' | 'empty'>('loading');

  const [items, setItems] = useState<string[]>(() => loadWatchlistItems(userId));
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [directory, setDirectory] = useState<TickerInfo[]>([]);
  const [stockQuotes, setStockQuotes] = useState<Record<string, Quote>>({});
  const [saving, setSaving] = useState(false);

  const [follows, setFollows] = useState<Record<string, MarketsFollowSettings>>(() =>
    loadMarketsFollows(userId),
  );
  const [checks, setChecks] = useState<Record<string, PriceCheckRow[]>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [learnMode, setLearnMode] = useState<'beginner' | 'advanced'>('beginner');
  const [copied, setCopied] = useState(false);
  const accountRef = useRef(userId);
  accountRef.current = userId;

  useEffect(() => {
    setItems(loadWatchlistItems(userId));
    setFollows(loadMarketsFollows(userId));
    setChecks({});
  }, [userId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim().toUpperCase()), 140);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    setTodayState('loading');
    void queryQuotes(TODAY_SYMBOLS)
      .then((quotes) => {
        if (cancelled) return;
        const found = TODAY_SYMBOLS.filter((s) => quotes[s]);
        setTodayQuotes(quotes);
        setTodayState(found.length > 0 ? 'ready' : 'empty');
      })
      .catch(() => {
        if (!cancelled) setTodayState('empty');
      });
    return () => {
      cancelled = true;
    };
  }, [sync.version]);

  useEffect(() => {
    let cancelled = false;
    void getTickerDirectory()
      .then((list) => {
        if (!cancelled) setDirectory(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setDirectory([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (items.length === 0) {
      setStockQuotes({});
      return;
    }
    let cancelled = false;
    void queryQuotes(items)
      .then((quotes) => {
        if (!cancelled) setStockQuotes(quotes);
      })
      .catch(() => {
        // Rows keep their placeholders; the list still works.
      });
    return () => {
      cancelled = true;
    };
  }, [items, sync.version]);

  const matches = useMemo(() => {
    const q = debouncedQuery.trim();
    if (!q || directory.length === 0) return [];
    const starts: TickerInfo[] = [];
    const contains: TickerInfo[] = [];
    for (const row of directory) {
      const symbol = row.ticker.toUpperCase();
      if (symbol.startsWith(q)) starts.push(row);
      else if (symbol.includes(q)) contains.push(row);
      if (starts.length >= 8) break;
    }
    return [...starts, ...contains.filter((r) => !starts.includes(r))].slice(0, 8);
  }, [debouncedQuery, directory]);

  function persistItems(next: string[]): void {
    setItems(next);
    setSaving(true);
    try {
      saveWatchlistItems(accountRef.current, next);
    } finally {
      window.setTimeout(() => setSaving(false), 250);
    }
  }

  function addSymbol(symbol: string): void {
    const clean = symbol.trim().toUpperCase();
    if (!clean || items.includes(clean)) return;
    persistItems([...items, clean].slice(0, 200));
    setQuery('');
    setDebouncedQuery('');
  }

  function removeSymbol(symbol: string): void {
    persistItems(items.filter((s) => s !== symbol));
  }

  function updateFollow(id: string, patch: Partial<MarketsFollowSettings>): void {
    setFollows((prev) => {
      const current = prev[id] ?? { ...DEFAULT_FOLLOW_SETTINGS };
      const next = { ...prev, [id]: { ...current, ...patch } };
      saveMarketsFollows(accountRef.current, next);
      return next;
    });
  }

  function toggleFollow(id: string): void {
    setFollows((prev) => {
      const current = prev[id] ?? { ...DEFAULT_FOLLOW_SETTINGS };
      const next = { ...prev, [id]: { ...current, enabled: !current.enabled } };
      saveMarketsFollows(accountRef.current, next);
      return next;
    });
  }

  async function checkListNow(strategyId: string): Promise<void> {
    const settings = follows[strategyId] ?? DEFAULT_FOLLOW_SETTINGS;
    const symbols = [...items, ...extraSymbolsOf(settings)].slice(0, 8);
    if (symbols.length === 0 || checkingId) return;
    setCheckingId(strategyId);
    try {
      const rows = await Promise.all(
        symbols.map(async (symbol): Promise<PriceCheckRow> => {
          try {
            const bars = await queryMarketData(symbol);
            if (bars.length === 0) return { symbol, price: null, change20: null };
            const last = bars[bars.length - 1]!;
            const ref = bars.length > 20 ? bars[bars.length - 21]! : bars[0]!;
            const change20 =
              ref.close !== 0 ? ((last.close - ref.close) / ref.close) * 100 : null;
            return { symbol, price: last.close, change20 };
          } catch {
            return { symbol, price: null, change20: null };
          }
        }),
      );
      setChecks((prev) => ({ ...prev, [strategyId]: rows }));
    } finally {
      setCheckingId(null);
    }
  }

  const mover = useMemo(() => {
    let best: { symbol: string; change: number } | null = null;
    let worst: { symbol: string; change: number } | null = null;
    for (const symbol of TODAY_SYMBOLS) {
      const quote = todayQuotes[symbol];
      if (!quote) continue;
      if (!best || quote.changePct > best.change) best = { symbol, change: quote.changePct };
      if (!worst || quote.changePct < worst.change) worst = { symbol, change: quote.changePct };
    }
    return { best, worst };
  }, [todayQuotes]);

  const tipIndex = dayOfYear() % BEGINNER_TIPS.length;
  const beginnerTip = BEGINNER_TIPS[tipIndex] ?? BEGINNER_TIPS[0]!;
  const strategyOrder = STRATEGIES.map((s) => s.id);
  const advancedId = strategyOrder[dayOfYear() % strategyOrder.length] ?? strategyOrder[0]!;
  const advancedName = STRATEGIES.find((s) => s.id === advancedId)?.name ?? advancedId;
  const advancedText = OUTLOOK[advancedId]?.expectation ?? '';
  const learnText = learnMode === 'beginner' ? beginnerTip : advancedText;
  const followCount = STRATEGIES.filter((s) => follows[s.id]?.enabled).length;

  async function copyLearn(): Promise<void> {
    try {
      await navigator.clipboard.writeText(learnText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="markets-page">
      <header className="markets-head">
        <div>
          <p className="markets-eyebrow">Markets</p>
          <h1 className="markets-title">One screen for the market and your book</h1>
          <p className="markets-lede">
            The shared tape first, then your names, your signals, and what to learn next.
          </p>
        </div>
        <p className="markets-sync" role="status">
          <span className="markets-dot" aria-hidden="true" />
          {sync.version ? `Cached session ${sync.version}` : 'Cached prices'}
          {saving ? ' · saving' : ''}
        </p>
      </header>

      <div className="mk-grid">
        <section className="mk-panel mk-today" aria-label="Today">
          <div className="mk-panel-head">
            <p className="mk-kicker">Today · shared tape</p>
            <p className="mk-head-note">
              {mover.best && mover.worst
                ? `Top ${mover.best.symbol} ${formatSigned(mover.best.change)} · Low ${mover.worst.symbol} ${formatSigned(mover.worst.change)}`
                : 'Price moves only'}
            </p>
          </div>
          {todayState === 'loading' && <p className="mk-muted">Loading market quotes.</p>}
          {todayState === 'empty' && (
            <p className="mk-muted">No cached quotes yet. Open Research once to warm the local data.</p>
          )}
          {todayState === 'ready' && (
            <ul className="mk-tape">
              {TODAY_SYMBOLS.map((symbol) => {
                const quote = todayQuotes[symbol];
                if (!quote) return null;
                const up = quote.changePct >= 0;
                return (
                  <li key={symbol} className="mk-cell">
                    <span className="mk-cell-top">
                      <b>{symbol}</b>
                      <span className={`mk-pill ${up ? 'is-up' : 'is-down'}`}>
                        {formatSigned(quote.changePct)}
                      </span>
                    </span>
                    <span className="mk-cell-price">{formatPrice(quote.price)}</span>
                    <span className="mk-cell-label">{TODAY_LABELS[symbol]}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mk-fine">Not a call to buy or sell.</p>
        </section>

        <section className="mk-panel mk-stocks" aria-label="My stocks">
          <div className="mk-panel-head">
            <p className="mk-kicker">My stocks · {items.length}</p>
            <p className="mk-head-note">Lives in this browser</p>
          </div>
          <div className="mk-search">
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value.toUpperCase())}
              placeholder="Add a ticker, for example AAPL"
              aria-label="Add a ticker"
              className="mk-input"
            />
          </div>
          {debouncedQuery && (
            <ul className="mk-matches">
              {matches.length === 0 && <li className="mk-muted">No match for {debouncedQuery}.</li>}
              {matches.map((row) => (
                <li key={row.ticker} className="mk-match-row">
                  <span>
                    <b>{row.ticker}</b> <span className="mk-muted">{row.name}</span>
                  </span>
                  <Button variant="secondary" size="md" onClick={() => addSymbol(row.ticker)}>
                    Add
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {items.length === 0 ? (
            <p className="mk-muted">Your list is empty. Add your first ticker above.</p>
          ) : (
            <ul className="mk-stock-list">
              {items.map((symbol) => {
                const quote = stockQuotes[symbol];
                const up = (quote?.changePct ?? 0) >= 0;
                return (
                  <li key={symbol} className="mk-stock-row">
                    <span className="mk-stock-id">
                      <b>{symbol}</b>
                      <span className="mk-stock-price">{quote ? formatPrice(quote.price) : '--'}</span>
                    </span>
                    <span className="mk-stock-right">
                      <span className={`mk-pill ${quote ? (up ? 'is-up' : 'is-down') : ''}`}>
                        {quote ? formatSigned(quote.changePct) : '·'}
                      </span>
                      <Button variant="ghost" size="md" onClick={() => removeSymbol(symbol)}>
                        Remove
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="mk-panel mk-signals" aria-label="Signals for today">
          <div className="mk-panel-head">
            <p className="mk-kicker">Signals · {followCount} following</p>
          </div>
          <p className="mk-big">No stored signals yet.</p>
          <p className="mk-muted">
            Follow a strategy below. The nightly precompute lands here each morning.
          </p>
          <div className="mk-actions">
            <Button variant="secondary" size="md" onClick={() => onNavigate('strategies')}>
              Open the strategy library
            </Button>
          </div>
        </section>

        <section className="mk-panel mk-news" aria-label="News for your names">
          <div className="mk-panel-head">
            <p className="mk-kicker">News · your names</p>
          </div>
          <p className="mk-big">Quiet for now.</p>
          <p className="mk-muted">No stored news for these names yet. The desk feed lands here.</p>
        </section>

        <section className="mk-panel mk-strats" aria-label="My strategies">
          <div className="mk-panel-head">
            <p className="mk-kicker">My strategies · a follow is a watch, not an order</p>
            <p className="mk-head-note">Up to five</p>
          </div>
          <ul className="mk-follows">
            {STRATEGIES.map((strategy) => {
              const settings = follows[strategy.id] ?? DEFAULT_FOLLOW_SETTINGS;
              const rows = checks[strategy.id] ?? [];
              return (
                <li key={strategy.id} className={`mk-follow ${settings.enabled ? 'is-on' : ''}`}>
                  <div className="mk-follow-head">
                    <div>
                      <b>{strategy.name}</b>
                      <p className="mk-muted">{strategy.summary}</p>
                    </div>
                    <Button
                      variant={settings.enabled ? 'secondary' : 'primary'}
                      size="md"
                      onClick={() => toggleFollow(strategy.id)}
                    >
                      {settings.enabled ? 'Following' : 'Follow'}
                    </Button>
                  </div>
                  {settings.enabled && (
                    <div className="mk-follow-grid">
                      <label className="mk-field">
                        <span>Universe</span>
                        <select
                          value={settings.universe_mode}
                          onChange={(event) =>
                            updateFollow(strategy.id, {
                              universe_mode: event.target.value as MarketsFollowSettings['universe_mode'],
                            })
                          }
                        >
                          <option value="watchlist_only">My stocks only</option>
                          <option value="strategy_universe">Strategy universe</option>
                          <option value="union">Both together</option>
                        </select>
                      </label>
                      <label className="mk-field">
                        <span>Rebalance scope</span>
                        <select
                          value={settings.rebalance_scope}
                          onChange={(event) =>
                            updateFollow(strategy.id, {
                              rebalance_scope: event.target.value as MarketsFollowSettings['rebalance_scope'],
                            })
                          }
                        >
                          <option value="strategy_only">Strategy names only</option>
                          <option value="all">Review everything</option>
                        </select>
                      </label>
                      <label className="mk-check">
                        <input
                          type="checkbox"
                          checked={settings.rebalance_on}
                          onChange={(event) =>
                            updateFollow(strategy.id, { rebalance_on: event.target.checked })
                          }
                        />
                        <span>Rebalance on</span>
                      </label>
                      <label className="mk-check">
                        <input
                          type="checkbox"
                          checked={settings.protect_watchlist}
                          onChange={(event) =>
                            updateFollow(strategy.id, { protect_watchlist: event.target.checked })
                          }
                        />
                        <span>Protect my stocks</span>
                      </label>
                      <label className="mk-field mk-wide">
                        <span>Extra symbols</span>
                        <input
                          type="text"
                          value={settings.extra_symbols}
                          onChange={(event) =>
                            updateFollow(strategy.id, { extra_symbols: event.target.value.toUpperCase() })
                          }
                          placeholder="MSFT, NVDA"
                        />
                      </label>
                      <div className="mk-check-actions">
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={() => void checkListNow(strategy.id)}
                        >
                          {checkingId === strategy.id ? 'Checking.' : 'Check my list now'}
                        </Button>
                        <span className="mk-muted">Price check only.</span>
                      </div>
                      {rows.length > 0 && (
                        <ul className="mk-check-rows">
                          {rows.map((row) => (
                            <li key={row.symbol}>
                              <b>{row.symbol}</b>{' '}
                              {row.price == null ? (
                                <span className="mk-muted">no cached bars</span>
                              ) : (
                                <span className="mk-nums">
                                  {formatPrice(row.price)}
                                  {row.change20 != null ? ` (${formatSigned(row.change20)} / 20d)` : ''}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="mk-panel mk-learn" aria-label="Learn">
          <div className="mk-panel-head">
            <p className="mk-kicker">Learn · {learnMode === 'beginner' ? 'tip' : 'idea'}</p>
          </div>
          <div className="mk-learn-tabs" role="group" aria-label="Learn level">
            <Button
              variant={learnMode === 'beginner' ? 'primary' : 'ghost'}
              size="md"
              onClick={() => setLearnMode('beginner')}
            >
              Tip of the day
            </Button>
            <Button
              variant={learnMode === 'advanced' ? 'primary' : 'ghost'}
              size="md"
              onClick={() => setLearnMode('advanced')}
            >
              Idea
            </Button>
          </div>
          <p className="mk-learn-text">{learnText}</p>
          {learnMode === 'advanced' && (
            <p className="mk-muted">From {advancedName}. Source: the strategy library notes.</p>
          )}
          <div className="mk-actions">
            <Button variant="secondary" size="md" onClick={() => void copyLearn()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button variant="ghost" size="md" onClick={() => onNavigate('strategies')}>
              Read the notes
            </Button>
          </div>
        </section>

        <section className="mk-panel mk-desk" aria-label="Research desk">
          <div className="mk-panel-head">
            <p className="mk-kicker">From the research desk</p>
            <p className="mk-head-note">Factual notes · no community feed</p>
          </div>
          <ul className="mk-desk-strip">
            <li className="mk-desk-cell">
              <b>Pinned engine</b>
              <span>Runs on the SLTP engine used by Research and the Lab.</span>
            </li>
            {STRATEGIES.slice(0, 3).map((strategy) => (
              <li key={strategy.id} className="mk-desk-cell">
                <b>{strategy.name}</b>
                <span>{strategy.rebalance}</span>
              </li>
            ))}
          </ul>
          <div className="mk-actions">
            <Button variant="secondary" size="md" onClick={() => onNavigate('docs')}>
              Read the docs
            </Button>
            <a
              className="mk-link"
              href="https://github.com/ItsMacc/SLTP-Engine"
              target="_blank"
              rel="noreferrer"
            >
              View on GitHub
            </a>
          </div>
        </section>
      </div>

      <p className="markets-note">For learning and research, not financial advice.</p>
    </div>
  );
}
