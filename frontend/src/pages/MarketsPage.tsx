// MarketsPage.tsx — Coming soon on the main site.
//
// The full Markets terminal (tape, stocks, signals, news, follows) lives on
// the dev branch until the nightly jobs land. Here the tab keeps its name
// and address (/markets, with /watchlist redirecting to it) and shows a
// small doodle plus what the page will offer when it launches.

import Button from '../ui/Button';
import './MarketsPage.css';

interface MarketsPageProps {
  onNavigate: (tab: string) => void;
}

const PLANNED: { title: string; text: string }[] = [
  {
    title: 'Your stocks, at a glance',
    text: 'The names you follow with quotes and the day\u2019s movement in one list.',
  },
  {
    title: 'News that follows you',
    text: 'Headlines for your names next to their prices, so the story and the chart sit together.',
  },
  {
    title: 'Signals from strategies you trust',
    text: 'A nudge when a followed strategy issues a signal on your list, with the rules one click away.',
  },
];

/** A small hand-drawn style sprout chart: dashed orbit, bars, arrow, sparkles. */
function Doodle() {
  return (
    <svg
      className="mk-coming-doodle"
      viewBox="0 0 220 160"
      role="img"
      aria-label="A small sprout growing out of a rising chart"
      focusable="false"
    >
      <ellipse cx="110" cy="78" rx="86" ry="62" fill="none" strokeWidth="2" strokeDasharray="7 8" strokeLinecap="round" className="mk-coming-orbit" />
      <line x1="52" y1="128" x2="168" y2="128" strokeWidth="2" strokeLinecap="round" className="mk-coming-axis" />
      <rect x="66" y="102" width="18" height="26" rx="5" className="mk-coming-bar" />
      <rect x="92" y="90" width="18" height="38" rx="5" className="mk-coming-bar" />
      <rect x="118" y="74" width="18" height="54" rx="5" className="mk-coming-bar is-tall" />
      <path
        d="M60 96 C 84 88, 104 78, 128 60 M128 60 l-12 2 M128 60 l-3 12"
        fill="none"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="mk-coming-arrow"
      />
      <path
        d="M144 52 c 0 -8 2 -12 8 -15 c -1 7 -3 11 -8 15 Z M144 52 c -8 0 -12 2 -15 8 c 7 -1 11 -3 15 -8 Z"
        className="mk-coming-leaf"
      />
      <path d="M170 40 l0 10 M165 45 l10 0" strokeWidth="2" strokeLinecap="round" className="mk-coming-spark" />
      <circle cx="48" cy="46" r="2.5" className="mk-coming-spark-dot" />
      <circle cx="182" cy="96" r="2.5" className="mk-coming-spark-dot" />
    </svg>
  );
}

export default function MarketsPage({ onNavigate }: MarketsPageProps) {
  return (
    <div className="mk-coming">
      <Doodle />
      <p className="mk-coming-eyebrow">Coming soon</p>
      <h1 className="mk-coming-title">Markets is sprouting</h1>
      <p className="mk-coming-lede">
        One screen for the market and your book: the names you follow, the
        news around them, and signals from the strategies you trust. We are
        still growing it — here is what it will offer when it launches.
      </p>

      <ul className="mk-coming-list">
        {PLANNED.map((item) => (
          <li key={item.title} className="mk-coming-item">
            <h2 className="mk-coming-item-title">{item.title}</h2>
            <p className="mk-coming-item-text">{item.text}</p>
          </li>
        ))}
      </ul>

      <p className="mk-coming-note">
        For learning and research, not financial advice.
      </p>

      <div className="mk-coming-actions">
        <Button variant="primary" size="lg" onClick={() => onNavigate('strategies')}>
          Browse strategies meanwhile
        </Button>
        <Button variant="ghost" size="md" onClick={() => onNavigate('home')}>
          Back to home
        </Button>
      </div>
    </div>
  );
}
