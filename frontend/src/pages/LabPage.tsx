// LabPage.tsx: Lab home with a selling hero, the workspace panel, and the
// reasons to test here. Workspaces are the only thing the reader sees;
// their files sit inside and open together.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Database,
  FileCode,
  Folder,
  GitCompare,
  Receipt,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  createLabStrategy,
  createLabWorkspace,
  deleteLabWorkspace,
  listLabWorkspaces,
  prefetchLabProjects,
  type LabWorkspace,
} from '../lab/store';
import { getTemplate, type LabTemplateId } from '../lab/templates';
import { accountLabDefaults } from '../lab/runSettings';
import type { LabCreateMode, NewWorkspaceInput } from './LabNewProject';
import Button from '../ui/Button';
import Select from '../ui/Select';
import ConfirmDeleteDialog from '../ui/ConfirmDeleteDialog';
import SuccessToast from '../ui/SuccessToast';
import { LoaderScreen } from '../ui/Loader';
import { ROUTE_EVENT, labWorkspaceIdFromPath, navigate, pathForLabWorkspace } from '../routing';
import './LabPage.css';

const LabEditorPage = lazy(() => import('./LabEditorPage'));
const LabNewProject = lazy(() => import('./LabNewProject'));

/** Wraps the first case-insensitive match of `query` in a highlighted mark. */
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="lab-mark">{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

/**
 * A browser network failure says nothing a reader can act on, so it is
 * dropped. A message the API wrote itself is shown as it came.
 */
function apiErrorMessage(message: string): string | null {
  const raw = message.trim();
  if (!raw) return null;
  const browserLevel = ['failed to fetch', 'load failed', 'networkerror', 'network error', 'fetch failed'];
  return browserLevel.some((phrase) => raw.toLowerCase().includes(phrase)) ? null : raw;
}

/** "Oct 21, 2026" from the ISO timestamps the store keeps. */
function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "1 file" / "3 files". */
function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** The reader-facing name of a file inside its workspace folder. */
function fileLabel(path: string): string {
  return path.replace(/^workspace\//, '');
}

/* ---------- Why test here ----------
   Sell the outcome, not the machinery. A reader should finish knowing what
   they get, how fast, and why they can trust the answer. */

/* The three steps from idea to answer, in order. */
const FLOW: { title: string; text: string }[] = [
  {
    title: 'Define the universe',
    text: 'Select US equities and ETFs, include international exchanges, or restrict to a custom ticker list. Securities are filtered by historical availability on the simulation start date.',
  },
  {
    title: 'Implement strategy logic',
    text: 'Write signal and sizing rules in Python, or modify existing reference implementations for momentum, trend, and mean-reversion models.',
  },
  {
    title: 'Evaluate and compare runs',
    text: 'Inspect net returns, risk metrics, and individual fills with commissions and slippage applied. Benchmark multiple iterations side by side across identical date ranges.',
  },
];

/* What testing here buys the reader. */
const FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'Trade long and short',
    icon: <TrendingUp size={16} aria-hidden="true" />,
    text: 'Go long or short with position limits. This keeps one large position from deciding the whole result.',
  },
  {
    title: 'Trading costs included',
    icon: <Receipt size={16} aria-hidden="true" />,
    text: 'Fees and slippage come out of every trade automatically. The result reflects trading as it happens.',
  },
  {
    title: 'Corporate actions handled',
    icon: <Database size={16} aria-hidden="true" />,
    text: 'Splits and dividends are handled for you. Prices stay consistent over time, and payouts are added while you hold.',
  },
  {
    title: 'Runs you can compare',
    icon: <GitCompare size={16} aria-hidden="true" />,
    text: 'Each run keeps its trades and metrics. Compare curves against the benchmark in the same view.',
  },
];

/* Stated briefly, in plain words. The full detail lives in the docs. */
const HONESTY: string[] = [
  'Daily bars only. No intraday prices.',
  'Orders fill whole or not at all.',
  'Fixed slippage stands in for market impact.',
  'No borrow fees or interest on cash.',
];

/* ---------- Docs pages in reading order ---------- */
/* ---------- Sort ---------- */
type SortOrder = 'newest' | 'name';

const SORT_OPTIONS: { label: string; value: SortOrder }[] = [
  { label: 'Newest', value: 'newest' },
  { label: 'Name', value: 'name' },
];

/** What a pending delete will remove. */
type DeleteTarget = {
  id: string;
  name: string;
};

interface LabPageProps {
  onNavigate?: (tab: string) => void;
}

export default function LabPage({ onNavigate }: LabPageProps) {
  const queryClient = useQueryClient();
  // The address owns which workspace is open: /lab/<workspace-id> opens it
  // directly, and Back returns to the workspace list instead of leaving Lab.
  const [urlWorkspaceId, setUrlWorkspaceId] = useState<string | null>(() => labWorkspaceIdFromPath());
  const [wizard, setWizard] = useState<{
    open: boolean;
    mode: LabCreateMode;
    template: LabTemplateId;
    target: 'existing' | 'new';
  }>({
    open: false,
    mode: 'strategy',
    template: 'blank',
    target: 'existing',
  });
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [toast, setToast] = useState<string | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const closeWizard = useCallback(() => setWizard((w) => ({ ...w, open: false })), []);

  // Workspace panel state
  const [workspaces, setWorkspaces] = useState<LabWorkspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortOrder>('newest');
  const searchRef = useRef<HTMLInputElement>(null);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const onMove = () => setUrlWorkspaceId(labWorkspaceIdFromPath());
    window.addEventListener('popstate', onMove);
    window.addEventListener(ROUTE_EVENT, onMove);
    return () => {
      window.removeEventListener('popstate', onMove);
      window.removeEventListener(ROUTE_EVENT, onMove);
    };
  }, []);

  // Press "/" anywhere (outside inputs) to focus search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      if (e.key === '/' && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Reads the signed-in account's workspaces and their files.
  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listLabWorkspaces();
      setWorkspaces(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load your workspaces.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Fetch on the landing page, on a cold direct workspace link, and again
    // when the reader comes back with possibly newer file counts.
    if (!urlWorkspaceId || workspaces.length === 0) void loadWorkspaces();
  }, [urlWorkspaceId, loadWorkspaces, workspaces.length]);

  // A visitor's work is copied into the account just after sign-in, which can
  // land after this list was drawn. Re-reading then is what makes the work
  // appear, instead of looking like it was left behind.
  useEffect(() => {
    const reload = () => void loadWorkspaces();
    window.addEventListener('sltp:lab-carry', reload);
    return () => window.removeEventListener('sltp:lab-carry', reload);
  }, [loadWorkspaces]);

  // Warm every project while the reader is still on the Lab home: the file
  // tree and backtest list land in the snapshot cache before a workspace is
  // opened, so the editor opens without another API wait.
  useEffect(() => {
    const projectIds = workspaces
      .map((workspace) => workspace.project_id)
      .filter((id): id is string => Boolean(id));
    if (projectIds.length > 0) void prefetchLabProjects(projectIds);
  }, [workspaces]);

  const q = query.trim().toLowerCase();

  const orderedWorkspaces = useMemo(() => {
    const next = [...workspaces];
    next.sort((a, b) =>
      sort === 'name'
        ? a.name.localeCompare(b.name)
        : new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
    return next;
  }, [workspaces, sort]);

  const visibleWorkspaces = useMemo(() => {
    if (!q) return orderedWorkspaces;
    return orderedWorkspaces.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        w.files.some((file) => fileLabel(file.path).toLowerCase().includes(q)),
    );
  }, [orderedWorkspaces, q]);

  const fileCount = workspaces.reduce((n, w) => n + w.file_count, 0);
  const panelState = loading ? 'loading' : loadError ? 'error' : 'ready';

  const openWorkspace = (workspace: LabWorkspace) => {
    if (!workspace.project_id) return;
    navigate(pathForLabWorkspace(workspace.id));
    setUrlWorkspaceId(workspace.id);
  };

  const openTarget = useMemo(() => {
    if (!urlWorkspaceId) return null;
    return workspaces.find((workspace) => workspace.id === urlWorkspaceId)
      // Old shared links used the hidden project id; still open the workspace.
      ?? workspaces.find((workspace) => workspace.project_id === urlWorkspaceId)
      ?? null;
  }, [urlWorkspaceId, workspaces]);

  const startWizard = (
    mode: LabCreateMode = 'strategy',
    template: LabTemplateId = 'blank',
    target: 'existing' | 'new' = mode === 'workspace' ? 'new' : 'existing',
  ) => {
    setWizard({ open: true, mode, template, target });
  };

  const toggleExpanded = (workspaceId: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      return next;
    });
  };

  /* Docs keeps its current page in the hash, so setting it before switching
     tabs is what opens a specific page rather than the first one. */
  const goToDocs = (slug?: string) => {
    if (slug) navigate(`/docs/${slug}`);
    else onNavigate?.('docs');
  };

  const goToStrategies = () => {
    onNavigate?.('strategies');
  };

  // The wizard adds a strategy file to an existing workspace, or creates a
  // workspace and its first file. The workspace is the only thing we open.
  const handleCreateFromWizard = async (input: NewWorkspaceInput) => {
    // Send the code the wizard showed, so the file the user opens is exactly
    // the template they picked.
    const code = getTemplate(input.template).code;
    // A new workspace starts on the account's Settings → Lab backtests values;
    // from then on its settings travel with the workspace in Turso.
    const settings = accountLabDefaults();
    const workspace = input.workspaceId
      ? await createLabStrategy(
          input.workspaceId,
          input.strategyName,
          input.template,
          code,
          { ...settings },
        )
      : await createLabWorkspace({
          workspace_name: input.workspaceName,
          strategy_name: input.strategyName,
          template: input.template,
          code,
          settings: { ...settings },
        });
    setWizard((w) => ({ ...w, open: false }));
    setWorkspaces((current) => {
      const rest = current.filter((item) => item.id !== workspace.id);
      return [...rest, workspace];
    });
    if (workspace.project_id) {
      await queryClient.invalidateQueries({
        queryKey: ['lab', 'project-files', workspace.project_id],
      });
    }
    openWorkspace(workspace);
    await loadWorkspaces();
  };

  const askDelete = (target: DeleteTarget) => {
    setDeleteError(null);
    setDeleteTarget(target);
  };

  const cancelDelete = () => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  // Runs only after the user typed CONFIRM in the dialog.
  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteLabWorkspace(deleteTarget.id);
      setDeleteTarget(null);
      await loadWorkspaces();
      setToast(`Workspace “${deleteTarget.name}” deleted`);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Could not delete.');
    } finally {
      setDeleting(false);
    }
  };

  if (urlWorkspaceId && loading) {
    return (
      <div className="lab-opening">
        <LoaderScreen label="Opening workspace…" sub="Finding it in your account." />
      </div>
    );
  }

  if (urlWorkspaceId && !loading && (!openTarget || !openTarget.project_id)) {
    return (
      <div className="lab-opening lab-opening-missing">
        <p className="lab-ws-state-title">That workspace is not in this account.</p>
        <p>It may have been deleted, or the link belongs to someone else.</p>
        <Button variant="secondary" size="sm" onClick={() => { navigate('/lab'); }}>
          Back to workspaces
        </Button>
      </div>
    );
  }

  if (openTarget && openTarget.project_id) {
    return (
      <Suspense
        fallback={
          <div className="lab-opening">
            <LoaderScreen label="Opening workspace…" sub="Loading the editor." />
          </div>
        }
      >
        <LabEditorPage
          key={openTarget.id}
          project={{ id: openTarget.project_id, name: openTarget.name, created_at: openTarget.created_at }}
          workspaceName={openTarget.name}
          onBack={() => {
            navigate('/lab');
            setUrlWorkspaceId(null);
            void loadWorkspaces();
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="lab-root">
      <div className="lab-page">
        <section className="lab-hero" aria-labelledby="lab-hero-title">
          <p className="lab-hero-eyebrow">SLTP Lab</p>
          <h1 id="lab-hero-title" className="lab-hero-title">
            Python research environment for your strategies.
          </h1>

          <p className="lab-hero-lede">
            Develop and evaluate trading strategies against nearly three decades of
            historical data, and analyze performance metrics against market benchmarks.
          </p>

          <div className="lab-hero-actions">
            <Button variant="primary" size="lg" className="lab-hero-new" onClick={() => startWizard()}>
              Create project
              <ArrowRight size={18} className="lab-btn-icon" />
            </Button>
            <Button variant="link" size="sm" className="lab-hero-link" onClick={goToStrategies}>
              See example strategies
              <ArrowRight size={14} className="lab-btn-icon" />
            </Button>
          </div>
        </section>

        <section className="lab-ws" aria-labelledby="workspace-title">
          <div className="lab-ws-header">
            <div>
              <p className="lab-eyebrow">Your work</p>
              <h2 id="workspace-title" className="lab-ws-title">Your strategies, ready to pick up</h2>
              <p className="lab-ws-lede">
                Everything you start lives here. Open a workspace to keep working,
                or start fresh when you want a clean slate.
              </p>
            </div>
            <span className="lab-ws-count">
              {plural(workspaces.length, 'workspace')}, {plural(fileCount, 'file')}
            </span>
          </div>

          <div className="lab-ws-stats" aria-label="Your Lab totals">
            <div className="lab-ws-stat">
              <strong>{workspaces.length}</strong>
              <span>{workspaces.length === 1 ? 'Workspace' : 'Workspaces'}</span>
            </div>
            <div className="lab-ws-stat">
              <strong>{fileCount}</strong>
              <span>{fileCount === 1 ? 'File' : 'Files'}</span>
            </div>
          </div>

          <div className="lab-ws-panel">
            <div className="lab-ws-toolbar">
              <label className="lab-ws-search">
                <Search size={14} aria-hidden="true" className="lab-ws-search-icon" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search workspaces and files"
                  aria-label="Search workspaces and files"
                />
                <kbd className="lab-ws-kbd" aria-hidden="true">/</kbd>
              </label>

              <div className="lab-ws-toolbar-end">
                <div className="lab-ws-sort">
                  <Select
                    options={SORT_OPTIONS}
                    value={sort}
                    onChange={(value) => setSort(value as SortOrder)}
                  />
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="lab-ws-new"
                  onClick={() => startWizard('workspace', 'blank', 'new')}
                >
                  New workspace
                </Button>
              </div>
            </div>

            <div className="lab-ws-scroll">
              <ul className="lab-ws-cards" data-lab-state={panelState} aria-busy={loading}>
                {loading &&
                  [0, 1].map((row) => (
                    <li key={row} className="lab-ws-card is-skeleton" aria-hidden="true">
                      <span className="lab-skel is-icon" />
                      <div className="lab-ws-card-skeleton-copy">
                        <span className="lab-skel is-name" />
                        <span className="lab-skel is-line" />
                      </div>
                    </li>
                  ))}

                {loading && <li className="lab-sr-only" role="status">Loading workspaces…</li>}

                {!loading && loadError && (
                  <li className="lab-ws-state">
                    <span className="lab-ws-state-title">Could not load your workspaces</span>
                    <span>{apiErrorMessage(loadError) ?? 'Check your connection and try again.'}</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="lab-ws-state-action"
                      onClick={() => void loadWorkspaces()}
                    >
                      Try again
                    </Button>
                  </li>
                )}

                {!loading && !loadError && workspaces.length === 0 && (
                  <li className="lab-ws-state">
                    <span className="lab-ws-state-title">No workspaces yet</span>
                    <span>Create a strategy, or start an empty workspace.</span>
                    <Button
                      variant="primary"
                      size="sm"
                      className="lab-ws-state-action"
                      onClick={() => startWizard()}
                    >
                      Create project
                    </Button>
                  </li>
                )}

                {!loading && !loadError && workspaces.length > 0 && visibleWorkspaces.length === 0 && (
                  <li className="lab-ws-nomatch">
                    <span>No workspaces match “{query.trim()}”.</span>
                    <button type="button" className="lab-ws-clear" onClick={() => setQuery('')}>
                      Clear search
                    </button>
                  </li>
                )}

                {!loading &&
                  !loadError &&
                  visibleWorkspaces.map((ws) => {
                    const fileMatches = Boolean(
                      q && ws.files.some((file) => fileLabel(file.path).toLowerCase().includes(q)),
                    );
                    const isExpanded = expanded.has(ws.id) || fileMatches;
                    return (
                      <li key={ws.id} className={`lab-ws-card ${isExpanded ? 'is-expanded' : ''}`}>
                        <header className="lab-ws-card-head">
                          <span className="lab-ws-card-icon" aria-hidden="true">
                            <Folder size={18} />
                          </span>
                          <div className="lab-ws-card-copy">
                            <h3 className="lab-ws-card-name">
                              <Highlight text={ws.name} query={q} />
                            </h3>
                            <p className="lab-ws-card-meta">
                              Created {formatDate(ws.created_at)} · {plural(ws.file_count, 'file')}
                            </p>
                          </div>
                          <div className="lab-ws-card-side">
                            <button
                              type="button"
                              className="lab-ws-expand"
                              aria-expanded={isExpanded}
                              aria-controls={`workspace-files-${ws.id}`}
                              onClick={() => toggleExpanded(ws.id)}
                            >
                              <ChevronDown className={isExpanded ? 'is-expanded' : ''} size={14} aria-hidden="true" />
                              {ws.file_count} {ws.file_count === 1 ? 'file' : 'files'}
                            </button>
                            <Button
                              variant="danger"
                              size="icon"
                              className="lab-icon-button lab-icon-button-danger"
                              aria-label={`Delete workspace ${ws.name}`}
                              title={`Delete workspace ${ws.name}`}
                              onClick={() => askDelete({ id: ws.id, name: ws.name })}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </Button>
                            <button
                              type="button"
                              className="lab-ws-open"
                              disabled={!ws.project_id}
                              onClick={() => openWorkspace(ws)}
                            >
                              Open workspace
                              <ArrowRight size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </header>

                        {isExpanded && (
                          <ul className="lab-ws-files" id={`workspace-files-${ws.id}`}>
                            {ws.files.length === 0 && (
                              <li className="lab-ws-state is-inline">No files in this workspace yet.</li>
                            )}
                            {ws.files.map((file) => (
                              <li key={file.path} className="lab-ws-file">
                                <FileCode size={14} aria-hidden="true" />
                                <span className="lab-ws-file-name">
                                  <Highlight text={fileLabel(file.path)} query={q} />
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
              </ul>
            </div>

            <div className="lab-ws-footer">
              {q
                ? `Showing ${visibleWorkspaces.length} of ${plural(workspaces.length, 'workspace')}`
                : `${plural(workspaces.length, 'workspace')} · ${plural(fileCount, 'file')}`}
            </div>
          </div>
        </section>

        <section className="lab-section lab-about" aria-labelledby="lab-about-title">
          <header className="lab-about-head">
            <h2 id="lab-about-title" className="lab-about-title">Backtests that show the full trade history</h2>
            <p className="lab-about-lede">
              Every backtest generates a detailed results page comparing your strategy against the broader market. SLTP allows you to inspect individual buy and sell orders, verify the exact fees and slippage applied to each position, and download the underlying numbers to review outside the browser.
            </p>
          </header>

          <p className="lab-about-sub lab-flow-kicker">Research workflow</p>
          <ol className="lab-flow">
            {FLOW.map((step, index) => (
              <li key={step.title} className="lab-flow-step">
                <span className="lab-flow-num" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <h3 className="lab-flow-title">{step.title}</h3>
                <p className="lab-flow-text">{step.text}</p>
              </li>
            ))}
          </ol>

          <div className="lab-about-grid">
            <div>
              <h3 className="lab-about-sub">What you get</h3>
              <ul className="lab-features">
                {FEATURES.map((feature) => (
                  <li key={feature.title} className="lab-feature">
                    <span className="lab-feature-icon">{feature.icon}</span>
                    <div>
                      <h4 className="lab-feature-title">{feature.title}</h4>
                      <p className="lab-feature-text">{feature.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h3 className="lab-about-sub">Honest about limits</h3>
              <p className="lab-honesty-lede">
                Lab does not model everything. Here is where it draws the line:
              </p>
              <ul className="lab-limits">
                {HONESTY.map((limit) => (
                  <li key={limit} className="lab-limit">
                    {limit}
                  </li>
                ))}
              </ul>

              <div className="lab-bias">
                <h4 className="lab-bias-title">
                  <ShieldCheck size={16} aria-hidden="true" />
                  A note on history
                </h4>
                <p className="lab-bias-text">
                  Our data covers companies that still trade. Names that left the market
                  leave the data too, which can flatter long tests. Compare against the
                  benchmark and check if the edge still holds.
                </p>
                <button type="button" className="lab-inline-link" onClick={() => goToDocs()}>
                  Read how results are calculated
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="lab-cta" aria-labelledby="lab-cta-title">
          <div className="lab-cta-copy">
            <p className="lab-cta-eyebrow">Get started</p>
            <h2 id="lab-cta-title" className="lab-cta-title">
              Open a project and run your first backtest.
            </h2>
            <p className="lab-cta-text">
              Start from a Python template with market data wired in. Edit the rules
              and check the trades.
            </p>
          </div>
          <div className="lab-cta-actions">
            <Button variant="primary" size="md" onClick={() => startWizard()}>
              Create project
              <ArrowRight size={16} className="lab-btn-icon" />
            </Button>
            <Button variant="secondary" size="md" onClick={goToStrategies}>
              Browse strategies
            </Button>
          </div>
        </section>
      </div>

      {wizard.open && (
        <Suspense fallback={null}>
          <LabNewProject
            workspaces={workspaces}
            mode={wizard.mode}
            initialTemplate={wizard.template}
            initialTarget={wizard.target}
            onClose={closeWizard}
            onCreate={handleCreateFromWizard}
          />
        </Suspense>
      )}

      {deleteTarget && (
        <ConfirmDeleteDialog
          title="Delete workspace"
          description={
            <>
              This deletes the workspace <strong>{deleteTarget.name}</strong> and every file inside it.
              This cannot be undone.
            </>
          }
          confirmLabel="Delete workspace"
          busy={deleting}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={cancelDelete}
        />
      )}

      {toast && <SuccessToast message={toast} onClose={dismissToast} />}
    </div>
  );
}
