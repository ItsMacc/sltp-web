// App.tsx — Root shell: auth session, tab routing, legal pages
import { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import Header from './components/Header';
import { AuthCard } from './components/AuthCard';
import Footer from './components/Footer';
import HomePage from './pages/HomePage';
import SiteGuide from './components/SiteGuide';
import 'driver.js/dist/driver.css';
import SettingsPage from './pages/SettingsPage';
import {
  applyAndStoreUserSettings,
  clearUserSettingsCache,
  readSessionUserSettings,
  readStoredUserSettings,
} from '../lib/settings';
import LegalPage, { type LegalPageKind } from './pages/LegalPage';
import { clearLabCache } from './lab/store';

// Every page past Home is split out of the first download and fetched on the
// click that needs it. Home stays eager: it is what a cold visit paints.
// Without this, opening Strategies or the Lab meant staring at nothing while a
// large chunk parsed.
const DocsPage = lazy(() => import('./pages/DocsPage'));
const ResearchPage = lazy(() => import('./pages/ResearchPage'));
const StrategiesPage = lazy(() => import('./pages/StrategiesPage'));
const LabPage = lazy(() => import('./pages/LabPage'));
const LearnPage = lazy(() => import('./pages/LearnPage'));
const MarketsPage = lazy(() => import('./pages/MarketsPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
import ErrorToast from './ui/ErrorToast';
import SuccessToast from './ui/SuccessToast';
import { carryGuestLab } from './lab/carryGuest';
import { Loader, LoaderOverlay } from './ui/Loader';
import { clearRememberedLogin, sessionExpired, supabase } from '../lib/supabase';
import {
  bootMarketSync,
  marketSyncBooted,
  resyncMarketData,
  useMarketSyncStatus,
} from './store';
import { invalidatePortfolio, provisionAccount } from '../lib/api';
import { seedUserAwards } from '../lib/learnApi';
import { pageTitleFor, usePageTitle } from './usePageTitle';
import {
  DOCS_PREFIX,
  LEARN_PREFIX,
  LEARN_ROOT,
  ROUTE_EVENT,
  adoptHashAddress,
  cleanPath,
  navigate,
  pathForLegal,
  pathForTab,
  readLocation,
} from './routing';
import './index.css';

export interface UserProfile {
  id?: string;
  email: string;
  name?: string | null;
  settings?: { theme?: string; [key: string]: any };
}

/** How long the session check may hold the app before it paints without one. */
const SESSION_WAIT_MS = 2500;

/** The tabs whose charts read local bars, so the download earns its bandwidth. */
// Pages whose first paint is worth the 66 MB background sync. The Lab belongs
// here: its Python runs read the same OPFS bars, and the engine never fetches
// them itself, so a Lab-only visit on a cold browser had nothing to read and
// failed with sltp's "no bars cached" error. Settings belongs here too: it is
// the page that reports what this browser holds, so opening it should start the
// download it is describing rather than show "nothing yet" forever.
const MARKET_DATA_TABS = new Set<string>(['research', 'strategies', 'markets', 'lab', 'settings']);

const LEGAL_TITLES: Record<LegalPageKind, string> = {
  privacy: 'Privacy Policy — SLTP',
  terms: 'Terms of Service — SLTP',
};

const AUTH_TITLES = {
  login: 'Sign in — SLTP',
  signup: 'Create an account — SLTP',
};

/* The address bar is the source of truth: /research, /lab, /docs/<slug>,
   /legal/privacy. A reload, a shared link and the Back button all land on the
   page they name instead of dropping the visitor on Home. An old "#/..."
   address is rewritten to its path before it is read. */
adoptHashAddress();
const initialRoute = readLocation();

export default function App() {
  const [activeTab, setActiveTab] = useState<string>(initialRoute.tab);
  const [authMode, setAuthMode] = useState<'login' | 'signup' | null>(null);
  const [legalPage, setLegalPage] = useState<LegalPageKind | null>(initialRoute.legal);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  // A strategy handed to Research from the library. It only chooses the opening
  // selection there, so a later visit keeps whatever the reader last picked.
  const [researchStrategy, setResearchStrategy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideIndex, setGuideIndex] = useState(0);
  // A dismissed gate message stays dismissed for this message; a later refusal
  // (a new day, a new month) says its piece once more.
  const [dismissedPause, setDismissedPause] = useState<string | null>(null);
  const marketSync = useMarketSyncStatus();
  const pauseNotice =
    marketSync.paused && marketSync.paused.message !== dismissedPause
      ? marketSync.paused.message
      : null;

  // One account sync per user at a time. The sign-in card and the auth
  // listener both ask for it, and the Turso write must only happen once.
  const syncsRef = useRef(new Map<string, Promise<void>>());

  // The hash listener is registered once, so it reads the signed-in user from a
  // ref rather than a stale closure.
  const userRef = useRef(user);

  // Who the session check named, which is known before the account row is:
  // undefined while it is still checking, null when signed out, an id when
  // signed in. The Settings gate reads this rather than the profile, because
  // the profile is a second read that lands after the loader lifts — gating on
  // it told a signed-in visitor reloading #/settings to sign in.
  const sessionUserIdRef = useRef<string | null | undefined>(undefined);
  // Where a legal page goes back to when its Back button is pressed.
  const legalReturnRef = useRef<string>(initialRoute.tab);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  /** Applies whatever the address bar says — on first load and on Back/Forward. */
  const syncFromLocation = useCallback(() => {
    const route = readLocation();

    if (route.legal) {
      // Keep the tab the visitor came from: the legal page replaces the body, so
      // the nav should still show where Back will take them.
      setLegalPage(route.legal);
      setAuthMode(null);
      setAuthNotice(null);
      return;
    }

    setLegalPage(null);
    // Only Settings is behind the wall: it edits the account row itself. The
    // Lab, the course and Research all work signed out, keeping their work in
    // this browser until the visitor decides to sign in.
    // A session that has not answered yet is not a signed-out visit: the gate
    // stays open and the route is applied again once the answer lands.
    const gated =
      route.tab === 'settings' &&
      sessionUserIdRef.current !== undefined &&
      !sessionUserIdRef.current &&
      !userRef.current?.id;

    setActiveTab(route.tab);
    if (gated) {
      setAuthMode('signup');
      setAuthNotice('You must be logged in to use these features');
      return;
    }
    setAuthMode(null);
    setAuthNotice(null);
    // Docs lands on its own section heading, so it keeps its scroll. Every
    // other route opens at the top: a lesson must start at its title, not
    // wherever the index was left.
    if (route.tab !== 'docs') window.scrollTo(0, 0);
  }, []);

  // Pages can ask for the sign-in card without owning the auth state: the Lab
  // banner does, since signing in there is optional.
  useEffect(() => {
    const open = () => setAuthMode('login');
    window.addEventListener('sltp:open-signin', open);
    return () => window.removeEventListener('sltp:open-signin', open);
  }, []);

  // A visit to "/" gets a real address (/home), so a history entry is never
  // bare. The old /watchlist address moved to /markets and is rewritten here.
  // Any other address is left as it is: an unknown one shows the 404 page
  // at the address that was asked for, which is what a stale docs link needs.
  useEffect(() => {
    const here = cleanPath();
    if (here === '/watchlist') {
      navigate(pathForTab('markets'), true);
    }
    // A retired course address lands on Home with Home's own address, so the
    // bar never names a page the visitor is not looking at.
    if (here === '/' || here === LEARN_ROOT || here.startsWith(LEARN_PREFIX)) {
      navigate(pathForTab('home'), true);
    }
    const apply = () => syncFromLocation();
    window.addEventListener('popstate', apply);
    window.addEventListener(ROUTE_EVENT, apply);
    return () => {
      window.removeEventListener('popstate', apply);
      window.removeEventListener(ROUTE_EVENT, apply);
    };
  }, [syncFromLocation]);

  // The session check decides whether a deep link needs the sign-in card.
  useEffect(() => {
    if (!loading) syncFromLocation();
  }, [loading, syncFromLocation]);

  // The session read may have timed out (SESSION_WAIT_MS) before it answered,
  // leaving a deep link to Settings decided without it. Applying the address
  // again once the account lands puts Settings back on screen instead of the
  // Home fallback or a sign-in card the visitor does not need.
  useEffect(() => {
    if (!loading && user?.id && activeTab === 'settings') syncFromLocation();
  }, [loading, user?.id, activeTab, syncFromLocation]);

  /**
   * Loads the profile and writes the account row in Turso.
   *
   * The Turso write is the slow part of a sign-in, so the caller waits for
   * it: the sign-in loader stays up until the account row has landed.
   * Concurrent callers share one run, so the row is written once.
   */
  const syncUser = useCallback(async (userId: string, email: string) => {
    const running = syncsRef.current.get(userId);
    if (running) return running;

    const run = (async () => {
      // maybeSingle, not single: a brand-new user has no profile row yet, and
      // single() reports that as an error rather than an empty result.
      const { data } = await supabase
        .from('users')
        .select('name, settings')
        .eq('id', userId)
        .maybeSingle();
      const name = data?.name || email;
      // Supabase is the source of truth, but the cached copy fills in when the
      // profile cannot be read, so the user keeps their chart style offline
      // instead of silently dropping back to the defaults.
      const settings = { ...readSessionUserSettings(userId), ...readStoredUserSettings(userId), ...(data?.settings || {}) };

      applyAndStoreUserSettings(settings, name, userId);
      setUser({ id: userId, email, name, settings });

      // Ensure the user exists in BOTH stores with the shared defaults
      // (Turso users row + Supabase profile). Idempotent, so safe every login.
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (token) await provisionAccount(token, name);
      } catch {
        // Provisioning is best-effort; never block the UI on it
      }

      // Older accounts can predate the current badge catalog. Seeding is
      // idempotent and only adds locked rows, so it is safe on every sign-in.
      void seedUserAwards(userId).catch(() => {});
    })();

    syncsRef.current.set(userId, run);
    return run;
  }, []);

  /** Names what moved when a visitor's Lab work lands in their new account. */
  const [carryNotice, setCarryNotice] = useState<string | null>(null);

  // Work done in the Lab before signing in belongs to the account from now on.
  // This runs from an effect, not from inside the auth callback: requesting the
  // session there can wait on the client's own lock and never settle. The copy
  // is dropped only after every piece has landed.
  useEffect(() => {
    if (!user?.id) return;
    void carryGuestLab()
      .then((carried) => {
        if (!carried || carried.workspaces + carried.backtests === 0) return;
        const parts = [
          `${carried.workspaces} workspace${carried.workspaces === 1 ? '' : 's'}`,
          carried.backtests > 0
            ? `${carried.backtests} backtest${carried.backtests === 1 ? '' : 's'}`
            : null,
        ].filter(Boolean);
        setCarryNotice(`${parts.join(' and ')} moved into your account.`);
        // The Lab may already be on screen with the list it had a moment ago.
        window.dispatchEvent(new Event('sltp:lab-carry'));
      })
      .catch(() => undefined);
  }, [user?.id]);

  // Market data downloads itself in the background from the first visit: the
  // recent eras land in OPFS while the visitor reads, so charts open warm.
  // Fire-and-forget on purpose — progress lives in the sync status store.
  // The first sync pulls the whole history into OPFS: about 66 MB over two
  // years of files. Started on every visit it shared the connection with the
  // bundle and every API call, so pages that read no bars (home, docs, learn)
  // waited behind it. It now starts when a page that draws charts is opened.
  useEffect(() => {
    if (!MARKET_DATA_TABS.has(activeTab)) return;
    const timer = window.setTimeout(() => void bootMarketSync(), 400);
    return () => window.clearTimeout(timer);
  }, [activeTab]);

  // The update horizon is read once per boot. A visitor starts on the weekly
  // default, and an account may keep a daily one, so signing in has to ask the
  // sync again instead of leaving yesterday's data in place until a reload.
  // Only when a boot already happened: a page that never started one reads the
  // account's horizon on its own first run.
  const seenUserIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const id = user?.id ?? null;
    if (seenUserIdRef.current === undefined) {
      seenUserIdRef.current = id;
      return;
    }
    if (seenUserIdRef.current === id) return;
    seenUserIdRef.current = id;
    if (!marketSyncBooted()) return;
    void resyncMarketData().catch(() => undefined);
  }, [user?.id]);

  // Navigation is manual here (tabs, the docs route, anchor jumps). Leaving the
  // browser's own scroll restoration on lets it yank a new page back to a saved
  // offset, which is how a docs link could open halfway down.
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  }, []);

  // Signing out closes the session and clears what this browser kept.
  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    try {
      syncsRef.current.clear();
      navigate(pathForTab('home'), true);
      setActiveTab('home');
      setUser(null);
      sessionUserIdRef.current = null;
      invalidatePortfolio();
      setAuthMode(null);
      setLegalPage(null);
      clearRememberedLogin();
      // Preferences are cached to paint the next page instantly; leaving the
      // cache behind would show the next sign-in this account's choices. The
      // Lab snapshots hold this account's file trees, so they go too.
      clearUserSettingsCache();
      await clearLabCache().catch(() => undefined);
      await supabase.auth.signOut();
    } finally {
      setSigningOut(false);
    }
  }, []);

  /** Navigates to a page. The address bar leads and the hash listener applies
      the change — including the sign-in gate — so Back/Forward take that same
      path rather than a second, divergent one. */
  /** Opens the site guide. Home always starts at the welcome; a page tour
      passes the slide it came from. */
  const openGuide = useCallback((index = 0) => {
    setGuideIndex(index);
    setGuideOpen(true);
  }, []);

  const handleTabChange = (tab: string) => {
    // The library's handover is for the trip it starts. Leaving Research clears
    // it, so a later visit from the nav opens on the stock chart as it always
    // did instead of resuming a strategy nobody asked for this time.
    if (tab !== 'research') setResearchStrategy(null);

    // Docs keeps its current page in the path; asking for "docs" must not drop
    // it back to the introduction.
    if (tab === 'docs' && window.location.pathname.startsWith(DOCS_PREFIX)) {
      syncFromLocation();
      return;
    }

    // Learn keeps the current level, lesson or reference view in the path.
    if (
      tab === 'learn' &&
      (window.location.pathname === LEARN_ROOT || window.location.pathname.startsWith(LEARN_PREFIX))
    ) {
      syncFromLocation();
      return;
    }

    setLegalPage(null);
    const target = pathForTab(tab);
    if (window.location.pathname === target) {
      syncFromLocation();
      return;
    }
    navigate(target);
  };

  /** Legal pages are addresses too, so Back leaves one the way it left a tab. */
  const openLegalPage = (page: LegalPageKind) => {
    legalReturnRef.current = activeTab;
    setAuthMode(null);
    const target = pathForLegal(page);
    if (window.location.pathname === target) setLegalPage(page);
    else navigate(target);
  };

  useEffect(() => {
    // A session read that never answers must not hold the loader over the page.
    let alive = true;
    const release = () => {
      if (alive) setLoading(false);
    };
    const timer = window.setTimeout(release, SESSION_WAIT_MS);

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      window.clearTimeout(timer);
      if (!alive) return;
      // A visitor who did not ask to be remembered gets one day; the token is
      // still valid, so this is where that promise is kept.
      if (session?.user && sessionExpired()) {
        sessionUserIdRef.current = null;
        await supabase.auth.signOut();
        release();
        return;
      }
      // The gate can answer from the session alone, so record it before the
      // profile read starts rather than after it.
      sessionUserIdRef.current = session?.user?.id ?? null;
      // Paint first, fill the account in behind it. Waiting for the profile row
      // and the provision call put a Supabase read and a Render round trip in
      // front of every first frame, which is most of what "slow to load" meant.
      release();
      if (session?.user) void syncUser(session.user.id, session.user.email || '');
    }).catch(() => {
      // A refused session read is a signed-out visit, not a hung boot.
      window.clearTimeout(timer);
      sessionUserIdRef.current = null;
      release();
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_, session) => {
      sessionUserIdRef.current = session?.user?.id ?? null;
      if (session?.user) {
        // A different account must never inherit the cached portfolio.
        setUser((prev) => {
          if (prev?.id && prev.id !== session.user.id) invalidatePortfolio();
          return prev;
        });
        await syncUser(session.user.id, session.user.email || '');
      } else {
        setUser(null);
        invalidatePortfolio();
        for (const key of Object.keys(sessionStorage)) sessionStorage.removeItem(key);
        document.documentElement.removeAttribute('data-theme');
      }
    });

    return () => {
      alive = false;
      window.clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [syncUser]);

  // Opening Terms / Privacy swaps the whole page body but leaves the window
  // scroll offset untouched, so arriving from the middle of a long page
  // dropped you into the middle of the legal text instead of its title.
  // Smooth on the way in, instant on the way back out.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: legalPage ? 'smooth' : 'auto' });
  }, [legalPage]);

  // One title for whatever is on screen: the legal page wins over the tab,
  // then the auth card, then the page itself.
  const title = legalPage
    ? LEGAL_TITLES[legalPage]
    : authMode
      ? AUTH_TITLES[authMode]
      : pageTitleFor(activeTab);
  usePageTitle(title);

  // The session check is the first thing that talks to the network, so it
  // gets the stock loader instead of a blank page.
  if (loading) {
    return (
      <div className="app-boot">
        <Loader label="Loading SLTP…" sub="Restoring your session." />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Header 
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onAuthClick={(mode) => { setAuthMode(mode); setLegalPage(null); }}
        sessionUserName={user?.name}
        sessionUserEmail={user?.email}
        onSignOut={() => { void handleSignOut(); }}
        onSettingsClick={() => { handleTabChange('settings'); }}
      />

      {/* Site guide slideshow lives at app level so it can navigate tabs
          mid-tour (Driver.js spotlights real elements on real pages). */}
      <SiteGuide
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        onNavigate={handleTabChange}
        index={guideIndex}
        onIndexChange={setGuideIndex}
        onOpenGuideAt={openGuide}
      />

      <main className="app-main">
        {legalPage ? (
          <LegalPage page={legalPage} onBack={() => { handleTabChange(legalReturnRef.current); }} />
        ) : (
          <div key={authMode || activeTab} className="page-transition">
            <Suspense
              fallback={
                <div className="app-page-loading">
                  <Loader label="Opening…" sub="Loading this page." />
                </div>
              }
            >
            {authMode ? (
              <AuthCard initialMode={authMode} onSuccess={async (u) => {
                setUser((prev) => ({
                  id: u.id ?? prev?.id,
                  email: u.email,
                  name: u.name,
                  settings: prev?.settings,
                }));
                // The account row in Turso is written before the card goes
                // away, so the sign-in loader stays up until it lands.
                if (u.id) await syncUser(u.id, u.email);
                setAuthMode(null);
              }} />
            ) : activeTab === 'settings' && user?.id ? (
              <SettingsPage 
                userId={user.id}
                userEmail={user.email}
                initialName={user.name}
                onProfileUpdated={(newName, newSettings) => setUser((prev) => (
                  prev ? { ...prev, name: newName, settings: newSettings ?? prev.settings } : null
                ))}
                onAccountDeleted={async () => {
                  await handleSignOut();
                }}
              />
            ) : activeTab === 'docs' ? (
              <DocsPage userId={user?.id} />
            ) : activeTab === 'markets' ? (
              // Markets is the overview: market state, followed names, and
              // signals from followed strategies, in one place.
              <MarketsPage
                onNavigate={handleTabChange}
                userId={user?.id}
                initialSettings={user?.settings}
              />
            ) : activeTab === 'research' ? (
              // Price history reads the browser's OPFS market cache, so no
              // server round-trip stands between a tap and the chart.
              <ResearchPage
                userId={user?.id}
                initialSettings={user?.settings}
                initialStrategyId={researchStrategy ?? undefined}
              />
            ) : activeTab === 'strategies' ? (
              // The library reads data/strategies.ts, so it needs no request
              // of its own; the run-it buttons hand the visitor to Research.
              <StrategiesPage
                onNavigate={handleTabChange}
                onRunStrategy={(strategyId) => {
                  setResearchStrategy(strategyId);
                  handleTabChange('research');
                }}
              />
            ) : activeTab === 'lab' ? (
              // Projects are read from Turso for the signed-in account; Python
              // itself runs in the browser worker.
              <LabPage onNavigate={handleTabChange} />
            ) : activeTab === 'learn' ? (
              // The course is no longer linked from anywhere and /learn reads as
              // Home, so this branch is kept for the code, not for visitors.
              <LearnPage />
            ) : activeTab === 'notfound' ? (
              <NotFoundPage onNavigate={handleTabChange} />
            ) : (
              // Home and the guide share this page.
              <HomePage onNavigate={handleTabChange} onOpenGuide={() => openGuide()} />
            )}
            </Suspense>
          </div>
        )}
      </main>

      {authNotice && (
        <ErrorToast message={authNotice} onClose={() => setAuthNotice(null)} />
      )}

      {carryNotice && (
        <SuccessToast message={carryNotice} onClose={() => setCarryNotice(null)} />
      )}

      {/* The gate closed the month (or the day). Its words are the same ones
          the help page answers under, so a reader who searches the toast finds
          the explanation. */}
      {pauseNotice && (
        <ErrorToast message={pauseNotice} onClose={() => setDismissedPause(pauseNotice)} />
      )}

      {/* Signing out closes the session on the server, so the page waits
          behind the stock loader rather than looking like nothing happened. */}
      {signingOut && (
        <LoaderOverlay
          label="Signing out…"
          sub="Closing your session and clearing this browser's copy of your data."
        />
      )}

      <Footer
        activeTab={activeTab}
        onNavigate={handleTabChange}
        onLegalPage={openLegalPage}
      />
    </div>
  );
}