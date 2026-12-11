// NotFoundPage.tsx — Shown at any address that names no page of this site.
//
// It is a real page, not a redirect: the address the visitor asked for stays
// in the bar, the document title says "Page not found", and the page offers
// the four destinations a research session actually starts from.
import { ArrowRight, Compass, FileQuestion } from 'lucide-react'
import Button from '../ui/Button'
import './NotFoundPage.css'

interface NotFoundPageProps {
  onNavigate: (tab: string) => void
}

const DESTINATIONS: { id: string; label: string; text: string }[] = [
  {
    id: 'research',
    label: 'Research',
    text: 'Daily bars, charts and quotes for nearly 20,000 symbols back to 1998.',
  },
  {
    id: 'strategies',
    label: 'Strategies',
    text: 'The published library: the rules, the case for and against, and the results in eight market windows.',
  },
  {
    id: 'lab',
    label: 'Lab',
    text: 'A Python workspace with the backtest engine already running in the browser.',
  },
  {
    id: 'docs',
    label: 'Docs',
    text: 'The engine reference: Strategy base class, data layout, fills, costs and metrics.',
  },
]

export default function NotFoundPage({ onNavigate }: NotFoundPageProps) {
  const path = typeof window === 'undefined' ? '' : window.location.pathname

  return (
    <div className="nf-page">
      <section className="nf-head">
        <p className="nf-eyebrow">
          <FileQuestion size={14} aria-hidden="true" />
          404 · No page here
        </p>
        <h1 className="nf-title">This address does not name a page.</h1>
        <p className="nf-lede">
          Nothing on SLTP lives at <code className="nf-path">{path || '/'}</code>. The link may be
          old, or the page may have moved. Pick a destination below, or open the docs index for the
          full reference.
        </p>
        <div className="nf-actions">
          <Button variant="primary" size="lg" onClick={() => onNavigate('home')}>
            Back to Home
            <ArrowRight size={18} className="nf-btn-icon" />
          </Button>
          <Button variant="ghost" size="md" onClick={() => onNavigate('docs')}>
            Open the docs
          </Button>
        </div>
      </section>

      <section className="nf-body" aria-labelledby="nf-destinations">
        <header className="nf-body-head">
          <h2 id="nf-destinations" className="nf-body-title">
            <Compass size={16} aria-hidden="true" />
            Start somewhere
          </h2>
          <p className="nf-body-lede">The four pages most sessions begin from.</p>
        </header>

        <div className="nf-grid">
          {DESTINATIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nf-card"
              onClick={() => onNavigate(item.id)}
            >
              <span className="nf-card-label">{item.label}</span>
              <span className="nf-card-text">{item.text}</span>
              <span className="nf-card-cta">
                Open
                <ArrowRight size={14} aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
