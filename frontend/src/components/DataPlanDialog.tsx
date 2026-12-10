// DataPlanDialog.tsx — the confirmation step for changing this device's
// market data plan. It states what the switch costs in disk and in data
// before a byte moves, then applies it: bars outside the new plan are
// deleted, bars inside it are fetched, and the pages follow the new floor
// without a reload.

import { useEffect, useState } from 'react';
import { AlertTriangle, Database, HardDriveDownload, Trash2, X } from 'lucide-react';
import Button from '../ui/Button';
import {
  applyDataPlan,
  previewDataPlan,
  useMarketSyncStatus,
  type DataPlanPreview,
} from '../store/sync';
import { PLAN_LABEL, type DataPlan } from '../store/plan';
import './DataPlanDialog.css';

interface DataPlanDialogProps {
  plan: DataPlan;
  currentPlan: DataPlan;
  onClose: () => void;
}

const mb = (bytes: number): string =>
  bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1)} GB`
    : `${Math.round(bytes / 1_000_000)} MB`;

const PLAN_ABOUT: Record<DataPlan, string> = {
  basic: 'the newest five-year block of each market',
  complete: 'every block back to 1998',
};

export default function DataPlanDialog({ plan, currentPlan, onClose }: DataPlanDialogProps) {
  const [preview, setPreview] = useState<DataPlanPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const sync = useMarketSyncStatus();

  useEffect(() => {
    let cancelled = false;
    previewDataPlan(plan)
      .then((next) => {
        if (!cancelled) setPreview(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not read the data plan.');
      });
    return () => {
      cancelled = true;
    };
  }, [plan]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !applying) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, applying]);

  const confirm = async () => {
    setApplying(true);
    setError(null);
    try {
      await applyDataPlan(plan);
      // Every page reads the plan from the sync store, so it follows on its
      // own: no reload, no flash, and a chart left open keeps its place.
      onClose();
    } catch (err) {
      setApplying(false);
      setError(err instanceof Error ? err.message : 'The plan could not be changed.');
    }
  };

  const shrinking = plan === 'basic' && currentPlan === 'complete';
  const addText = preview ? `${preview.add.length} files · ${mb(preview.addBytes)}` : 'Reading the manifest…';
  const removeText = preview ? `${preview.remove.length} files · ${mb(preview.removeBytes)}` : 'Reading the manifest…';
  const keepText = preview ? mb(preview.keepBytes) : '…';
  const fromYear = preview?.floor ? preview.floor.slice(0, 4) : null;

  return (
    <div
      className="data-plan-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !applying) onClose();
      }}
    >
      <div className="data-plan" role="dialog" aria-modal="true" aria-labelledby="data-plan-title">
        <header className="data-plan-head">
          <span className="data-plan-icon" aria-hidden="true">
            <Database size={16} />
          </span>
          <div>
            <h2 id="data-plan-title" className="data-plan-title">
              {PLAN_LABEL[plan]} data plan
            </h2>
            <p className="data-plan-sub">
              Keeps {PLAN_ABOUT[plan]} on this device. Your account and your other devices are
              not affected.
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={onClose}
            disabled={applying}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </header>

        <div className="data-plan-body">
          <dl className="data-plan-facts">
            <div>
              <dt>History covered</dt>
              <dd>{fromYear ? `${fromYear} to today` : 'Reading the manifest…'}</dd>
            </div>
            <div>
              <dt>
                <HardDriveDownload size={14} aria-hidden="true" /> To download
              </dt>
              <dd>{addText}</dd>
            </div>
            <div>
              <dt>
                <Trash2 size={14} aria-hidden="true" /> Freed on this device
              </dt>
              <dd>{removeText}</dd>
            </div>
            <div>
              <dt>Already stored</dt>
              <dd>{keepText}</dd>
            </div>
          </dl>

          {plan === 'basic' ? (
            <p className="data-plan-note">
              Basic keeps one five-year block per market, so the disk use stays flat. When a new
              block is published, the old one is deleted. Dates before {fromYear ?? 'the block'} are
              not available until you switch back to Full archive.
            </p>
          ) : (
            <p className="data-plan-note">
              Full archive can reach 1998. Older years are not all downloaded now: a chart reads
              just its ticker, and a backtest downloads only the years its dates cover.
            </p>
          )}

          <div className="data-plan-risk">
            <AlertTriangle size={15} aria-hidden="true" />
            <p>
              About {mb((preview?.keepBytes ?? 0) + (preview?.addBytes ?? 0))} on disk after the
              switch, against {mb(preview?.keepBytes ?? 0)} now.
              {shrinking
                ? ' The files this frees cannot be read again until you switch back.'
                : plan === 'basic'
                  ? ' The newest block downloads as soon as you switch.'
                  : ' Nothing downloads until a chart or a run asks for it.'}
            </p>
          </div>

          {error && (
            <p className="data-plan-error" role="alert">
              {error}
            </p>
          )}
          {applying && (
            <p className="data-plan-progress" role="status">
              {sync.phase === 'priority'
                ? 'Downloading the files a chart needs first…'
                : sync.phase === 'prefetch'
                  ? 'Downloading the new plan…'
                  : sync.phase === 'checking'
                    ? 'Reading the manifest…'
                    : 'Preparing this device…'}
            </p>
          )}
          {applying && sync.totalFiles > 0 && (
            <p className="data-plan-progress-sub">
              {sync.loadedFiles.length} of {sync.totalFiles} history files
            </p>
          )}
        </div>

        <footer className="data-plan-foot">
          <Button variant="secondary" size="md" onClick={onClose} disabled={applying}>
            Keep {PLAN_LABEL[currentPlan]}
          </Button>
          <Button variant="primary" size="md" onClick={() => void confirm()} disabled={applying}>
            {applying ? 'Applying…' : 'Switch plan'}
          </Button>
        </footer>
      </div>
    </div>
  );
}
