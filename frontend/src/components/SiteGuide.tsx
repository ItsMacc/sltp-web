// SiteGuide.tsx — "See how SLTP works": a full-screen slideshow with a small
// close button in the corner. The first slide welcomes, the next three go
// page by page (Research, Strategies, Lab) with a small "Take the tour"
// action on each, and a final slide points to help. Plain sentences only:
// no glossary tooltips anywhere in here.
import { useCallback, useEffect, useState } from 'react';
import {
  X,
  LineChart,
  Layers,
  FlaskConical,
  Radar,
  MousePointerClick,
  LifeBuoy,
} from 'lucide-react';
import Button from '../ui/Button';
import { startPageTour, type TourTab } from '../pageTours';
import { IS_MOBILE } from '../store/device';
import './SiteGuide.css';

export interface SiteGuideProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: string) => void;
  /** The slide on screen. Held here so a page tour can return to it. */
  index: number;
  onIndexChange: (index: number) => void;
  /** Reopens the guide on a slide after its page tour ends. */
  onOpenGuideAt: (index: number) => void;
}

/* ============================================================
   Slides 1-4: plain content slides
   ============================================================ */

function SlideWelcome() {
  return (
    <div className="tsg-slide-inner">
      <span className="tsg-kicker">Platform overview</span>
      <h1 className="tsg-title">
        A quantitative research platform.
      </h1>
      <p className="tsg-lede">
        SLTP pairs a daily-bar backtest engine with a published strategy library
        and a Python workspace that runs in the browser. Nearly 20,000 symbols,
        daily history back to 1998, and the cost model applied to every fill.
      </p>
      <p className="tsg-body">
        The name is stop-loss take-profit, the two levels an engine checks on every
        bar. Nothing here places a trade: it replays history on a simulated book and
        reports what the rules did.
      </p>
    </div>
  );
}

interface SlidePageProps {
  icon: typeof LineChart;
  title: string;
  body: string;
  ctaLabel: string;
  onCta?: () => void;
  /** The page is not ready yet, so its tour cannot run */
  disabled?: boolean;
  disabledNote?: string;
}

/* One slide per page: an icon, what the page does, and a small tour action.
   The Research, Strategies and Lab buttons open their page; the Watchlist
   button stays disabled until that page (and its tour) is ready. */
function SlidePage({ icon: Icon, title, body, ctaLabel, onCta, disabled, disabledNote }: SlidePageProps) {
  return (
    <div className="tsg-slide-inner">
      <span className="tsg-kicker">The pages</span>
      <span className="tsg-page-icon"><Icon size={24} strokeWidth={1.75} /></span>
      <h1 className="tsg-title">{title}</h1>
      <p className="tsg-lede">{body}</p>
      <div className="tsg-page-actions">
        <Button variant="primary" size="md" onClick={onCta} disabled={disabled}>
          <MousePointerClick size={16} className="tsg-cta-icon" />
          {ctaLabel}
        </Button>
        {disabled && disabledNote && (
          <p className="tsg-tour-note">{disabledNote}</p>
        )}
      </div>
    </div>
  );
}

function SlideFinal() {
  return (
    <div className="tsg-slide-inner">
      <span className="tsg-kicker">Reference</span>
      <h1 className="tsg-title">Where the details live</h1>
      <span className="tsg-final-icon"><LifeBuoy size={26} strokeWidth={1.75} /></span>
      <p className="tsg-lede">
        The Docs hold the engine reference: the Strategy base class, the data
        layout, fills and costs, and how each metric in a run is calculated.
      </p>
      <p className="tsg-body">
        Terms carry a hover definition wherever they appear in a result. Write to
        support@sltp-app.com for anything the reference does not answer.
      </p>
    </div>
  );
}

/* ============================================================
   Slideshow shell
   ============================================================ */

const CONTENT_SLIDES = 6; // welcome, research, strategies, lab, watchlist, final

export default function SiteGuide({ open, onClose, onNavigate, index, onIndexChange, onOpenGuideAt }: SiteGuideProps) {
  const [leaving, setLeaving] = useState(false);

  /* The slideshow fades out first, then hands over: closing lands on Home,
     a page tour button lands on that page. */
  const dismiss = useCallback((tab: string) => {
    setLeaving(true);
    window.setTimeout(() => {
      setLeaving(false);
      onClose();
      onNavigate(tab);
    }, 200);
  }, [onClose, onNavigate]);

  const close = useCallback(() => dismiss('home'), [dismiss]);

  /* A page tour needs the page on screen, so the slideshow closes first and the
     tour takes over once the page has mounted. The slide it was on is carried
     into the callback: however the tour ends, the reader lands back on that
     slide rather than at the welcome. */
  const takeTour = useCallback(
    (tab: TourTab) => {
      const returnIndex = index;
      setLeaving(true);
      window.setTimeout(() => {
        setLeaving(false);
        onClose();
        onNavigate(tab);
        startPageTour(tab, () => {
          onNavigate('home');
          onOpenGuideAt(returnIndex);
        });
      }, 200);
    },
    [index, onClose, onNavigate, onOpenGuideAt],
  );

  /* Escape closes the slideshow. Body scroll stays locked while it is open. */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, close]);

  if (!open) return null;

  const isFirst = index === 0;
  const isLast = index === CONTENT_SLIDES - 1;

  return (
    <div
      className={`tsg-overlay ${leaving ? 'is-leaving' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="How SLTP works"
    >
      {/* Small close button, top corner */}
      <Button variant="ghost" size="icon" onClick={close} aria-label="Close guide">
        <X size={16} />
      </Button>

      {/* Progress dots */}
      <div className="tsg-progress" aria-hidden="true">
        {Array.from({ length: CONTENT_SLIDES }).map((_, i) => (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            className={`tsg-dot ${i === index ? 'is-active' : ''}`}
            onClick={() => onIndexChange(i)}
          />
        ))}
      </div>

      <div className="tsg-stage" key={index}>
        {index === 0 && <SlideWelcome />}
        {index === 1 && (
          <SlidePage
            icon={LineChart}
            title="Research"
            body={
              IS_MOBILE
                ? "Start with any company you're curious about and pull up its recent market history. Every chart on SLTP is drawn from the same dataset: nearly 20,000 symbols, with the newest five-year block on this device. Choose whatever window matters to you, and when you're ready, run any of our premade strategies across those exact dates to see how it would have handled the markets you actually lived through. Need more history? Switch to the Full archive plan in Settings."
                : "Start with any company you're curious about and pull up decades of its market history. Every chart on SLTP is drawn from the same deep dataset: nearly 20,000 symbols going back 28 years. Choose whatever window matters to you, from a single earnings season to the full history, and when you're ready, run any of our premade strategies across those exact dates to see how it would have handled the markets you actually lived through."
            }
            ctaLabel="Take the tour"
            onCta={() => takeTour('research')}
          />
        )}
        {index === 2 && (
          <SlidePage
            icon={Layers}
            title="Strategies"
            body="The published library: every strategy SLTP ships, written out the same way. Each one states its rules, the case for and against them, the settings the engine runs, and its results against a benchmark across eight market windows. Read one the way you would a research note, then run it yourself on any dates the archive covers."
            ctaLabel="Take the tour"
            onCta={() => takeTour('strategies')}
          />
        )}
        {index === 3 && (
          <SlidePage
            icon={FlaskConical}
            title="Lab"
            body="The Lab is where your own code lives: projects grouped into workspaces, a file explorer, an editor checked as you type, and a terminal beside it. Python runs in the browser, so Run works without a server, and the same interpreter the strategy engine uses is already warm under it."
            ctaLabel="Take the tour"
            onCta={() => takeTour('lab')}
          />
        )}
        {index === 4 && (
          <SlidePage
            icon={Radar}
            title="Watchlist"
            body="The Watchlist is the short list a research session keeps coming back to: the names you follow, their quotes, and the published strategies that hold or signal them. It keeps the names and the state of each one in a single view, so a position and the rule behind it sit together."
            ctaLabel="Take the tour"
            disabled
            disabledNote="The Watchlist tour opens when the Watchlist launches."
          />
        )}
        {index === 5 && <SlideFinal />}
      </div>

      <div className="tsg-footer">
        <Button variant="secondary" size="md" onClick={() => onIndexChange(Math.max(0, index - 1))} disabled={isFirst}>
          Back
        </Button>
        <span className="tsg-counter">{index + 1} / {CONTENT_SLIDES}</span>
        {isLast ? (
          <Button
            variant="primary"
            size="md"
            onClick={() => {
              close();
              onNavigate('home');
            }}
          >
            Back to Home
          </Button>
        ) : (
          <Button variant="primary" size="md" onClick={() => onIndexChange(index + 1)}>
            Next
          </Button>
        )}
      </div>
    </div>
  );
}
