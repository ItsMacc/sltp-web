// WatchlistPage.tsx — Placeholder for the Watchlist page: a "coming soon"
// block that says what the page will offer when it launches.
//
// Still a stub (no real content behind it), but richer than the shared 404:
// it names the planned features so the Home card, the header and the footer
// can already link here.
import { useState } from 'react';
import Button from '../ui/Button';
import DataPlanDialog from '../components/DataPlanDialog';
import { PLAN_LABEL, type DataPlan } from '../store/plan';
import { prefetchOlder, useMarketSyncStatus } from '../store';
import './WatchlistPage.css';

interface WatchlistPageProps {
  onNavigate: (tab: string) => void;
}

const OFFERINGS: { title: string; text: string }[] = [
  {
    title: 'Your stocks, at a glance',
    text: 'Follow any ticker and see live quotes and the day\u2019s movement in one list, instead of hunting across tabs.',
  },
  {
    title: 'Market news that follows you',
    text: 'Headlines for the names you watch, gathered next to their prices so the story and the chart sit together.',
  },
  {
    title: 'Signal alerts from strategies you trust',
    text: 'Get a nudge when a strategy you follow issues a new signal on a stock on your list, with the rules behind it one click away.',
  },
  {
    title: 'Small insights for new investors',
    text: 'Short educational notes that build good habits: what a signal actually means, why spreading across names matters, how to read the rules before acting on a backtest.',
  },
];


/** What the background download has staged so far, in plain words. */
function SyncStatusBlock() {
  const sync = useMarketSyncStatus();
  // A plan this reader picked but has not confirmed yet.
  const [pendingPlan, setPendingPlan] = useState<DataPlan | null>(null);

  if (sync.phase === 'idle' || sync.phase === 'checking') {
    return (
      <div className="watch-sync">
        <h2 className="watch-offer-title">Market data</h2>
        <p className="watch-offer-text">Checking for the latest market data…</p>
      </div>
    );
  }

  if (sync.phase === 'degraded' || sync.phase === 'error') {
    return (
      <div className="watch-sync">
        <h2 className="watch-offer-title">Market data</h2>
        <p className="watch-offer-text">
          This browser could not keep a local copy ({sync.error ?? 'storage unavailable'}).
          Charts will fetch what they need when you open them.
        </p>
      </div>
    );
  }

  const pct = sync.bytesTotal > 0
    ? Math.min(100, Math.round((sync.bytesLoaded / sync.bytesTotal) * 100))
    : 0;
  const busy = sync.phase === 'priority' || sync.phase === 'prefetch';
  const plan = PLAN_LABEL[sync.plan];

  return (
    <div className="watch-sync">
      <h2 className="watch-offer-title">Market data</h2>
      <p className="watch-offer-text">
        {busy
          ? `Downloading the ${plan} plan… Charts already work — the rest fills in behind them.`
          : sync.plan === 'basic'
            ? `Basic keeps the newest five-year block of each market${sync.planFloor ? `, from ${sync.planFloor}` : ''}. It downloads once and stays here, so a backtest starts at once. A new block replaces the old one, so the disk use stays flat.`
            : 'Full archive keeps every block back to 1998 on this device. It downloads once, so any backtest starts at once.'}
      </p>
      {busy && (
        <div className="watch-sync-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="watch-sync-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
      {!busy && sync.error && (
        <p className="watch-offer-text" role="status">
          {sync.error} Charts still work: they read the published archive.
        </p>
      )}
      <div className="watch-sync-actions">
        {!busy && sync.olderDeferred && (
          <Button variant="secondary" size="md" onClick={() => { void prefetchOlder(true); }}>
            Try the download again
          </Button>
        )}
        {(['basic', 'complete'] as DataPlan[])
          .filter((option) => option !== sync.plan)
          .map((option) => (
            <Button
              key={option}
              variant="ghost"
              size="md"
              onClick={() => setPendingPlan(option)}
            >
              Switch to {PLAN_LABEL[option]}
            </Button>
          ))}
      </div>
      {pendingPlan && (
        <DataPlanDialog
          plan={pendingPlan}
          currentPlan={sync.plan}
          onClose={() => setPendingPlan(null)}
        />
      )}
    </div>
  );
}

export default function WatchlistPage({ onNavigate }: WatchlistPageProps) {
  return (
    <div className="watch-page">
      <p className="watch-eyebrow">Coming soon!!!</p>
      <h1 className="watch-title">Watchlist</h1>
      <p className="watch-lede">
        Your market radar is on its way: the stocks you follow, the news around
        them, and signals from the strategies you trust, all in one place.
        Here is what it will offer when it launches.
      </p>

      <ul className="watch-offers">
        {OFFERINGS.map((offer) => (
          <li key={offer.title} className="watch-offer">
            <h2 className="watch-offer-title">{offer.title}</h2>
            <p className="watch-offer-text">{offer.text}</p>
          </li>
        ))}
      </ul>

      <SyncStatusBlock />

      <p className="watch-note">
        Everything here is for learning and research, not financial advice.
      </p>

      <Button variant="primary" size="lg" onClick={() => onNavigate('home')}>
        Back to home
      </Button>
    </div>
  );
}
