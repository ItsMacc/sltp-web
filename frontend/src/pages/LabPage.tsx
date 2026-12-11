// LabPage.tsx — Lab home: a hero in the Home page's voice, the workspace
// panel, and the notes that explain what a run returns. Workspaces are the
// only thing the reader sees; their files sit inside and open together.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  Coins,
  EyeOff,
  FileCode,
  Folder,
  Percent,
  Search,
  Trash2,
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
  if (Number.isNaN(date.getTime())) return '—';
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

/* ---------- About the engine ----------
   A short lesson, not a feature wall. A reader should finish it knowing what
   the engine does, in what order, and where it is wrong about the market. */

/* The four things that happen in a run, in the order they happen. */
const FLOW: { title: string; text: string }[] = [
  {
    title: 'Build the universe',
    text: 'Before the first session the engine calls initialize_universe with the market as it stood on the start date. Your code names the tickers. If it needs history it does not have, the engine walks forward until the call succeeds.',
  },
  {
    title: 'Run the day',
    text: 'run_daily fires once, before any ticker, for work that must look the same to all of them: a ranking, a market filter, a shortlist. Then each ticker in the universe gets its signal in turn.',
  },
  {
    title: 'Fill the order',
    text: 'An order written yesterday fills at today\u2019s open, whole or not at all. The risk manager checks the position, lot and allocation caps first, then slippage and the fee go into the price it records.',
  },
  {
    title: 'Close the lot',
    text: 'Stops, targets and your own exit rule are checked against the day\u2019s high and low. If one bar touches both levels the stop is the one that happened, and a gap through a level fills at the open.',
  },
];

/* Four things a reader would otherwise expect to code themselves. */
const FEATURES: { title: string; text: string; icon: ReactNode }[] = [
  {
    title: 'No lookahead',
    icon: <EyeOff size={16} aria-hidden="true" />,
    text: 'Every hook sees bars up to the current day and no further. An indicator at day N is built from days 1 to N, so a result cannot lean on a price the strategy had not seen.',
  },
  {
    title: 'Costs on both sides',
    icon: <Percent size={16} aria-hidden="true" />,
    text: 'Each entry and each exit pays 0.05% slippage against your direction and a 0.1% fee. Both sit inside the recorded fill price, so the equity curve already paid them.',
  },
  {
    title: 'Long and short',
    icon: <ArrowLeftRight size={16} aria-hidden="true" />,
    text: 'You set the maximum number of positions, lots per ticker and allocation per ticker. Exposure cannot exceed equity, so an order that would need borrowed money is refused and counted.',
  },
  {
    title: 'Splits and dividends',
    icon: <Coins size={16} aria-hidden="true" />,
    text: 'Bars are split-adjusted, so a split does not look like a crash. Cash dividends are paid into equity, which matters for any strategy that holds for months.',
  },
];

/* What the model does not do. Each line is a reader's possible assumption. */
const LIMITS: string[] = [
  'Intraday prices. Every decision uses the daily bar.',
  'Partial fills. An order fills whole or not at all.',
  'Market impact. The fixed slippage is the only cost of size.',
  'Borrow fees on a short, and interest on idle cash.',
  'Corporate actions other than dividends.',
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
          <h1 id="lab-hero-title" className="lab-hero-title">
            A Python workspace for your own strategies.
            {/* The sentence break is the natural one at this size: without it the
                balance puts "Test" at the end of the first line. Hidden on narrow
                screens, where the headline wraps on its own. */}
            <br className="lab-hero-break" />{' '}
          </h1>

          <p className="lab-hero-lede">
            Write the strategy in Python, run it on daily bars back to 1998, and read the result
            in this tab.
          </p>

          <div className="lab-hero-actions">
            <Button variant="primary" size="lg" className="lab-hero-new" onClick={() => startWizard()}>
              New strategy
              <ArrowRight size={18} className="lab-btn-icon" />
            </Button>
            <Button variant="link" size="sm" className="lab-hero-link" onClick={() => goToDocs()}>
              Read the docs
              <ArrowRight size={14} className="lab-btn-icon" />
            </Button>
          </div>
        </section>

        <section className="lab-ws" aria-labelledby="workspace-title">
          <div className="lab-ws-header">
            <div>
              <h2 id="workspace-title" className="lab-ws-title">Workspaces</h2>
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
                      New strategy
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
            <p className="lab-eyebrow">The engine</p>
            <h2 id="lab-about-title" className="lab-about-title">About the engine</h2>
            <p className="lab-about-lede">
              A backtest here is a daily simulation that walks the calendar one session at a time.
              It calls your code with the bars that have already closed and keeps the books itself:
              cash, lots, stops, dividends and costs. You write the idea. It does the accounting,
              and it refuses the shortcuts that make a bad idea look good.
            </p>
          </header>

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
              <h3 className="lab-about-sub">What it does for you</h3>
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
              <h3 className="lab-about-sub">What it leaves out</h3>
              <ul className="lab-limits">
                {LIMITS.map((limit) => (
                  <li key={limit} className="lab-limit">
                    {limit}
                  </li>
                ))}
              </ul>

              <div className="lab-bias">
                <h4 className="lab-bias-title">Read the result as a best case</h4>
                <p className="lab-bias-text">
                  The universe holds the listings that still trade. When a company stops trading,
                  its ticker is confirmed and archived out of the data, so no run can buy it, not
                  even a run that would have bought it before it failed. The failures leave the
                  sample, which lifts returns a little: barely in a short test, more over decades.
                  The engine is honest about price and cost, but it cannot test a company that no
                  longer exists.
                </p>
                <p className="lab-bias-text">
                  So read a curve next to the benchmark and ask whether the edge survives the
                  names that are missing. A strategy that only works by owning the winners that
                  survived was never really tested.
                </p>
              </div>
            </div>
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
