// pageTours.ts — the interactive tours behind "Take the tour" on the Research,
// Strategies and Lab slides of the site guide.
//
// Each tour spotlights the real page: driver.js dims everything, then walks the
// page section by section with a small popover. No copies of the UI, no mock
// screenshots, so a step can never drift away from the page it describes.
//
// The page has to be on screen before the first step runs, and the mode switch in
// Research has to finish rendering before the later steps point at anything, so
// both tours wait for their anchors instead of assuming the DOM is ready.

import { driver, type DriveStep, type Driver } from 'driver.js';
import { IS_MOBILE } from './store/device';

export type TourTab = 'strategies' | 'research' | 'lab';

/* ---------- Waiting ---------- */

/** Resolves with the element once it exists, or null when the wait runs out. */
function waitForElement(selector: string, timeout = 5000): Promise<Element | null> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeout;
    const check = () => {
      const found = document.querySelector(selector);
      if (found) {
        resolve(found);
        return;
      }
      if (Date.now() > deadline) {
        resolve(null);
        return;
      }
      window.setTimeout(check, 80);
    };
    check();
  });
}

/** Clicks one of the two view buttons in the Research bar by its label. */
function clickModeSwitch(label: 'Stocks' | 'Strategies'): boolean {
  const options = Array.from(
    document.querySelectorAll<HTMLElement>('.mode-switch .seg-option'),
  );
  const target = options.find((option) => option.textContent?.trim() === label);
  if (!target) return false;
  target.click();
  return true;
}

/** Clicks the Backtests tab in the strategy card. */
function clickBacktestsTab(): boolean {
  const tabs = Array.from(document.querySelectorAll<HTMLElement>('.strat-tabs [role="tab"]'));
  const target = tabs.find((tab) => tab.textContent?.trim() === 'Backtests');
  if (!target) return false;
  target.click();
  return true;
}

/* ---------- Strategies ---------- */

const STRATEGY_STEPS = (): DriveStep[] => [
  {
    element: '.strat-head',
    popover: {
      title: 'The strategy library',
      description:
        'Every strategy SLTP publishes, written out the same way: the idea, the case for it, the case against it, and the settings the engine runs.',
    },
  },
  {
    element: '.strat-index',
    popover: {
      title: 'One strategy at a time',
      description:
        'This list holds all five. Choosing a row opens that strategy on the right and brings you back to the top of it, so you never land in the middle of an argument.',
    },
  },
  {
    element: '.strat-detail',
    popover: {
      title: 'The short version first',
      description:
        'The name, what it buys, and four facts: the horizon it needs, how busy it is, how many positions it holds, and how often it rebalances.',
    },
  },
  {
    element: '.strat-tabs',
    popover: {
      title: 'Three tabs',
      description:
        'Overview makes the case for the rules and against them. Mechanics lists what the engine actually runs. Backtests shows what those rules did, which is where we are going next.',
      onNextClick: (_element, _step, { driver: instance }) => {
        clickBacktestsTab();
        void waitForElement('.strat-window-cards').then(() => instance.moveNext());
      },
    },
  },
  {
    element: '.strat-window-cards',
    popover: {
      title: 'Eight fixed windows',
      description:
        'Four declines and four recoveries, the same eight for every strategy. Each chart starts both lines at 100 on the first session, so the strategy and the market are read on one scale.',
    },
  },
  {
    element: '.strat-window-card',
    popover: {
      title: 'Read the figures as a pair',
      description:
        'Under each chart the figures are shown for the strategy and, wherever there is a benchmark, for buy and hold as well, with the better of the two in green. Winning one row is not a verdict: a strategy can lead on return and still carry the deeper fall.',
    },
  },
  {
    element: '.strat-detail-foot',
    popover: {
      title: 'Then run it yourself',
      description: IS_MOBILE
        ? 'This button opens Research with the strategy already picked, so you can put it over any dates this phone holds and watch the equity curve build.'
        : 'This button opens Research with the strategy already picked, so you can put it over any dates you like and watch the equity curve build.',
    },
  },
];

/* ---------- Research ---------- */

const RESEARCH_STEPS = (): DriveStep[] => [
  {
    element: '.research-top',
    popover: {
      title: 'One page, two views',
      description:
        'Look up a single company, or put a whole strategy over a date range. Both run on the same market data and the same engine.',
    },
  },
  {
    element: '.ticker-search',
    popover: {
      title: 'Find a company',
      description:
        'Search by ticker or by name. The list underneath keeps the price beside each symbol, so you can scan before you commit.',
    },
  },
  {
    element: '.quote-panel',
    popover: {
      title: 'The numbers for the day',
      description:
        'Last price, the open and close, the day range and the volume. Everything here is read from the same daily history the chart draws.',
    },
  },
  {
    element: '.is-timeframe',
    popover: {
      title: 'How much history',
      // The buttons follow the data plan: a phone's Basic plan holds the newest
      // block, where a desktop's Full archive reaches 1998.
      description: IS_MOBILE
        ? 'A year, two years, or every bar this device holds. The window you pick is the window the chart and every figure under it use.'
        : 'A year, five years, or the full record going back nearly three decades. The window you pick is the window the chart and every figure under it use.',
    },
  },
  {
    element: '.mode-switch',
    popover: {
      title: 'Now the other view',
      description:
        'The strategies view runs a published strategy over the dates you choose and reports every figure the engine records. We will switch to it.',
      onNextClick: (_element, _step, { driver: instance }) => {
        clickModeSwitch('Strategies');
        void waitForElement('.strategy-library').then(() => instance.moveNext());
      },
    },
  },
  {
    element: '.strategy-library',
    popover: {
      title: 'Pick a strategy',
      description:
        'The same five from the library. Choosing one sets what the engine will run, and the description says what it holds in one line.',
    },
  },
  {
    element: '.strategy-controls-bar',
    popover: {
      title: 'Set the dates, then run',
      description:
        'The range decides the test. A long run shows a full cycle, a short one shows how the rules behaved in a single stretch. Press run when the dates look right.',
    },
  },
  {
    element: '.strategy-workspace',
    popover: {
      title: 'What comes back',
      description:
        'The equity curve, the benchmark beside it, every recorded metric, and the trade list. A buy-and-hold rule reports a win rate of zero while its curve climbs, because trade statistics only count closed lots: read the curve and the trades together.',
    },
  },
];

/* ---------- Lab ---------- */

/** Opens the first workspace. Files are never the open control. */
function openFirstWorkspace(): boolean {
  const workspace = document.querySelector<HTMLElement>('.lab-ws-open');
  if (!workspace) return false;
  workspace.click();
  return true;
}

const LAB_STEPS = (): DriveStep[] => {
  // A new account has no workspaces, so the editor steps have nothing to point
  // at. The home steps still make sense, and the first workspace the reader
  // creates has its own guide in the editor itself.
  const hasWorkspaces = document.querySelector('.lab-ws-card:not(.is-skeleton)') !== null;
  const steps: DriveStep[] = [
  {
    element: '.lab-hero',
    popover: {
      title: 'The Lab',
      description:
        'A Python workspace for your strategies. Every workspace keeps its files, an editor and logs together, and the code runs in this browser rather than on a server.',
    },
  },
  {
    element: '.lab-ws-panel',
    popover: {
      title: 'Workspaces',
      description:
        'A workspace is the folder that holds your strategy and helper files. Expand one to see its files; open the workspace when you want to edit them.',
    },
  },
  {
    element: '.lab-ws-toolbar',
    popover: {
      title: 'Find one, or start another',
      // A phone has no slash key to press, so the tour only names the controls
      // the reader can actually reach with a finger.
      description: IS_MOBILE
        ? 'Search workspaces and files by name, or change the sort. New workspace sets up an empty workspace for your next idea.'
        : 'Search workspaces and files by name, press the slash key from anywhere on the page to jump here, or change the sort. New workspace sets up an empty workspace for your next idea.',
    },
  },
  {
    element: '.lab-hero-new',
    popover: {
      title: 'Start a strategy',
      description:
        'New strategy asks which workspace it belongs to, what the file is called, and what code to start from. The templates are small Python strategies: a moving average, a breakout, a function, or an empty file.',
    },
  },
  ];

  if (!hasWorkspaces) return steps;

  steps.push(
  {
    element: '.lab-ws-card',
    popover: {
      title: 'One workspace',
      description:
        'A workspace holds every file for one line of research. It shows how many files it has, and expanding it lists them without opening anything.',
    },
  },
  {
    element: '.lab-ws-open',
    popover: {
      title: 'Open a workspace',
      description:
        'Open workspace is the only way in; clicking a file in the list does not open it. We will open the first workspace.',
      onNextClick: (_element, _step, { driver: instance }) => {
        const opened = openFirstWorkspace();
        if (!opened) {
          instance.destroy();
          return;
        }
        void waitForElement('.lab-explorer', 6000).then(() => instance.moveNext());
      },
    },
  },
  {
    element: '.lab-explorer',
    popover: {
      title: 'The workspace files',
      description:
        'Folders are built from the files themselves, so the tree never shows an empty folder. core is read-only engine code to read; workspace is where your files live. The icons at the top import a folder from this computer or create a file.',
    },
  },
  {
    element: '.lab-editor-surface',
    popover: {
      title: 'An editor that checks as you type',
      description: IS_MOBILE
        ? 'The checker runs in the browser: names complete, hovers explain types, and mistakes are underlined before the file is run. The save button sits beside the file tabs; unsaved files show a dot on the tab.'
        : 'The checker runs in the browser: names complete, hovers explain types, and mistakes are underlined before the file is run. Cmd or Ctrl and S saves; unsaved files show a dot on the tab.',
    },
  },
  {
    element: '.lab-terminal',
    popover: {
      title: 'Logs and runs',
      description: IS_MOBILE
        ? 'Run executes the open file and prints into Logs, with the interpreter status beside the tab. A Strategy opens a backtest report; a plain script just prints here.'
        : 'Run executes the open file and prints into Logs, with the interpreter status beside the tab. A Strategy opens a backtest report; a plain script just prints here. Cmd or Ctrl and Enter runs from inside the editor as well.',
    },
  },
  );

  return steps;
};

/* ---------- Running ---------- */

const STEPS: Record<TourTab, () => DriveStep[]> = {
  strategies: STRATEGY_STEPS,
  research: RESEARCH_STEPS,
  lab: LAB_STEPS,
};

/**
 * Opens the tour for one page. The caller navigates first; this waits for the
 * page's opening anchor, then hands control to driver.js. `onExit` runs when
 * the tour ends — Done, the close button, Escape or an overlay click — so the
 * caller can bring the reader back to where the tour started.
 */
/* One tour at a time. A second driver would draw its own overlay on top of the
   first and both would answer the same clicks, so the running one is torn down
   before another starts. */
let activeTour: Driver | null = null;

export function startPageTour(tab: TourTab, onExit?: () => void): void {
  const anchor = (() => {
    const first = STEPS[tab]()[0]?.element;
    return typeof first === 'string' ? first : null;
  })();

  // Clear first so replacing a tour does not look like the reader finished it.
  const previous = activeTour;
  activeTour = null;
  previous?.destroy();

  void (async () => {
    // A gated page (the sign-in card stands where the Lab would be) has no
    // anchor, so there is nothing to point at and no tour to start.
    if (anchor && !(await waitForElement(anchor, 6000))) {
      // The page never offered the tour its first anchor. Put the reader back
      // in the guide rather than leaving them on a stop that did nothing.
      onExit?.();
      return;
    }
    // Built after the page is on screen: the Lab's steps depend on whether
    // the account already has a workspace to open.
    const steps = STEPS[tab]();
    const instance = driver({
      showProgress: true,
      progressText: '{{current}} of {{total}}',
      nextBtnText: 'Next',
      prevBtnText: 'Back',
      doneBtnText: 'Done',
      popoverClass: 'tsg-driver-popover',
      /* Not smooth: driver waits for the scroll to settle before it draws the
         popover, and a sticky target like the strategy rail never moves, so the
         smooth version can leave the tour stuck with its popover hidden. */
      smoothScroll: false,
      onDestroyed: () => {
        if (activeTour !== instance) return;
        activeTour = null;
        onExit?.();
      },
      steps,
    });
    activeTour = instance;
    instance.drive();
  })();
}
