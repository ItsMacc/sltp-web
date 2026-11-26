// engine.ts — The execution-lab rules. Pure functions, no React, no storage.

import type { Bar } from '../components/Chart';
import type {
  Attempt,
  Ghost,
  OrderDraft,
  RunState,
  Scenario,
  WorkingOrder,
} from './types';

export const START_CASH = 10_000;
export const WINDOW_DAYS = 30;
export const MAX_RISK = 100;
export const MAX_OPEN_RISK = 500;
export const LOSS_LIMIT = 500;
export const COMMISSION = 1;
export const SLIPPAGE = 0.0002;

const round2 = (value: number) => Math.round(value * 100) / 100;

export function initialRun(): RunState {
  return {
    day: 0,
    cash: START_CASH,
    position: null,
    order: null,
    closeQueued: false,
    realized: 0,
    costs: 0,
    trades: [],
    equity: START_CASH,
    peakEquity: START_CASH,
    maxDrawdown: 0,
    rejections: 0,
    stopMoves: 0,
    finished: false,
    finishReason: null,
  };
}

export function currentIndex(scenario: Scenario, run: RunState): number {
  return Math.min(
    scenario.windowStart + scenario.windowLength - 1,
    scenario.windowStart + run.day,
  );
}

export function currentBar(scenario: Scenario, run: RunState): Bar {
  return scenario.bars[currentIndex(scenario, run)]!;
}

/** Risk still committed to an open position, valued at its original stop. */
export function openRisk(run: RunState): number {
  if (!run.position) return 0;
  return Math.max(0, run.position.shares * (run.position.entry - run.position.stop));
}

/** Risk already working in an order that has not filled yet. */
export function orderRisk(order: WorkingOrder | null): number {
  if (!order) return 0;
  return Math.max(0, order.shares * (order.limit - order.stop));
}

export function defaultDraft(run: RunState, scenario: Scenario): OrderDraft {
  const bar = currentBar(scenario, run);
  const limit = round2(bar.close * 0.995);
  const stop = round2(limit * 0.96);
  const target = round2(limit * 1.08);
  const perShare = Math.max(0.01, limit - stop);
  const riskCap = Math.max(0, Math.min(MAX_RISK, MAX_OPEN_RISK - openRisk(run)));
  const byRisk = Math.floor(riskCap / perShare);
  const byCash = Math.floor((run.cash - COMMISSION) / limit);
  return {
    shares: Math.max(0, Math.min(byRisk, byCash)),
    limit,
    stop,
    target,
  };
}

export function validateOrder(
  run: RunState,
  order: OrderDraft,
  ignoreWorkingOrder = false,
): string {
  if (run.position) return 'You already hold a position. Close it before buying again.';
  if (run.order && !ignoreWorkingOrder) return 'You already have a working order.';
  if (!Number.isFinite(order.shares) || order.shares <= 0) return 'Enter a share count.';
  if (!Number.isInteger(order.shares)) return 'Shares must be a whole number.';
  if (![order.limit, order.stop, order.target].every(Number.isFinite)) {
    return 'Enter a limit, a stop and a target.';
  }
  if (order.limit <= 0 || order.stop <= 0 || order.target <= 0) {
    return 'Prices must be above zero.';
  }
  if (order.stop >= order.limit) return 'Your stop has to sit below your buy limit.';
  if (order.target <= order.limit) return 'Your target has to sit above your buy limit.';

  const risk = order.shares * (order.limit - order.stop);
  if (risk > MAX_RISK + 1e-9) {
    return `That risks ${money(risk)}. Your cap is ${money(MAX_RISK)} a trade.`;
  }
  const used = openRisk(run) + risk;
  if (used > MAX_OPEN_RISK + 1e-9) {
    return `That would put ${money(used)} at risk. Your cap is ${money(MAX_OPEN_RISK)} open.`;
  }
  const cost = order.shares * order.limit + COMMISSION;
  if (cost > run.cash + 1e-9) {
    return `That costs ${money(cost)}. You have ${money(run.cash)} in cash.`;
  }
  return '';
}

interface AdvanceResult {
  state: RunState;
  events: string[];
}

function sellPosition(
  next: RunState,
  price: number,
  session: number,
  note: string,
  events: string[],
) {
  const position = next.position;
  if (!position) return;
  const fill = Math.max(0.01, price);
  next.cash += fill * position.shares - COMMISSION;
  next.costs += COMMISSION;
  next.realized += (fill - position.entry) * position.shares - COMMISSION;
  next.trades.push({
    side: 'sell',
    session,
    price: fill,
    shares: position.shares,
    note,
  });
  next.position = null;
  next.closeQueued = false;
  events.push(
    `Session ${session}: ${note} ${position.shares} shares at $${fill.toFixed(2)}.`,
  );
}

function checkExit(next: RunState, bar: Bar, session: number, events: string[]) {
  const position = next.position;
  if (!position) return;
  if (bar.low <= position.stop) {
    const base = Math.min(bar.open, position.stop);
    sellPosition(next, base * (1 - SLIPPAGE), session, 'Stopped out at', events);
    return;
  }
  if (bar.high >= position.target) {
    const base = Math.max(bar.open, position.target);
    sellPosition(next, base * (1 - SLIPPAGE), session, 'Target hit at', events);
  }
}

export function advanceDay(state: RunState, scenario: Scenario): AdvanceResult {
  if (state.finished) return { state, events: [] };

  const events: string[] = [];
  const next: RunState = {
    ...state,
    position: state.position ? { ...state.position } : null,
    order: state.order ? { ...state.order } : null,
    trades: [...state.trades],
  };

  if (state.day >= scenario.windowLength - 1) {
    return {
      state: { ...next, finished: true, finishReason: 'days' },
      events: ['The last session closed.'],
    };
  }

  const absolute = scenario.windowStart + state.day + 1;
  const bar = scenario.bars[absolute]!;
  const session = state.day + 2;

  if (next.closeQueued) {
    if (next.position) {
      sellPosition(next, bar.open * (1 - SLIPPAGE), session, 'Closed at the open at', events);
    } else {
      next.closeQueued = false;
    }
  } else if (next.order) {
    const order = next.order;
    if (bar.low <= order.limit) {
      const base = Math.min(bar.open, order.limit);
      const fill = Math.min(order.limit, base * (1 + SLIPPAGE));
      const cost = fill * order.shares + COMMISSION;
      if (cost > next.cash + 1e-9) {
        next.order = null;
        events.push(`Session ${session}: the fill cost more than your cash, so the order was cancelled.`);
      } else {
        next.cash -= cost;
        next.costs += COMMISSION;
        next.realized -= COMMISSION;
        next.position = {
          shares: order.shares,
          entry: fill,
          stop: order.stop,
          target: order.target,
          openedOn: state.day + 1,
        };
        next.order = null;
        next.trades.push({
          side: 'buy',
          session,
          price: fill,
          shares: order.shares,
          note: 'Bought at the limit',
        });
        events.push(
          `Session ${session}: filled ${order.shares} shares at $${fill.toFixed(2)}.`,
        );
        checkExit(next, bar, session, events);
      }
    } else {
      next.order = null;
      events.push(`Session ${session}: the limit was not reached. The order expired.`);
    }
  } else {
    checkExit(next, bar, session, events);
  }

  next.day += 1;
  next.equity = next.cash + (next.position ? next.position.shares * bar.close : 0);
  const drawdown =
    next.peakEquity > 0 ? ((next.peakEquity - next.equity) / next.peakEquity) * 100 : 0;
  next.maxDrawdown = Math.max(next.maxDrawdown, drawdown);
  next.peakEquity = Math.max(next.peakEquity, next.equity);

  if (next.realized <= -LOSS_LIMIT) {
    next.finished = true;
    next.finishReason = 'budget';
    events.push(
      `The ${money(LOSS_LIMIT)} loss budget was reached. The session stopped.`,
    );
  } else if (next.day >= scenario.windowLength - 1) {
    next.finished = true;
    next.finishReason = 'days';
    events.push('Thirty sessions are done. The tape closed.');
  }

  return { state: next, events };
}

/* ---------- Indicators ---------- */

export interface DayIndicators {
  rsi: number | null;
  sma20: number | null;
  atr: number | null;
  volumeRatio: number | null;
  pctFromHigh: number | null;
}

export function indicatorsAt(bars: Bar[], index: number): DayIndicators {
  if (index < 0 || index >= bars.length) {
    return { rsi: null, sma20: null, atr: null, volumeRatio: null, pctFromHigh: null };
  }
  const close = bars[index]!.close;

  let rsi: number | null = null;
  if (index >= 14) {
    let gain = 0;
    let loss = 0;
    for (let j = index - 13; j <= index; j += 1) {
      const change = bars[j]!.close - bars[j - 1]!.close;
      if (change >= 0) gain += change;
      else loss -= change;
    }
    const averageGain = gain / 14;
    const averageLoss = loss / 14;
    rsi =
      averageLoss === 0
        ? 100
        : 100 - 100 / (1 + averageGain / averageLoss);
  }

  let sma20: number | null = null;
  if (index >= 19) {
    let total = 0;
    for (let j = index - 19; j <= index; j += 1) total += bars[j]!.close;
    sma20 = total / 20;
  }

  let atr: number | null = null;
  if (index >= 14) {
    let total = 0;
    for (let j = index - 13; j <= index; j += 1) {
      const bar = bars[j]!;
      const previous = bars[j - 1]!;
      total += Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - previous.close),
        Math.abs(bar.low - previous.close),
      );
    }
    atr = total / 14;
  }

  let volumeRatio: number | null = null;
  if (index >= 19) {
    let total = 0;
    for (let j = index - 19; j <= index; j += 1) total += bars[j]!.volume;
    volumeRatio = total > 0 ? bars[index]!.volume / (total / 20) : null;
  }

  let pctFromHigh: number | null = null;
  if (index >= 19) {
    let high = bars[index]!.high;
    for (let j = index - 19; j <= index; j += 1) {
      high = Math.max(high, bars[j]!.high);
    }
    pctFromHigh = high > 0 ? (close / high - 1) * 100 : null;
  }

  return { rsi, sma20, atr, volumeRatio, pctFromHigh };
}

/* ---------- Desk notes ---------- */

const NOISE: string[] = [
  'A large seller was active into the close.',
  'Chatter about a competitor is making the rounds.',
  'The last three closes were green.',
  'A fund manager said the sector looks tired.',
  'Volume looked heavier than usual on the desk.',
  'Someone on the desk thinks the move is overdone.',
];

function hashSymbol(symbol: string): number {
  let hash = 2166136261;
  for (let i = 0; i < symbol.length; i += 1) {
    hash ^= symbol.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export interface DeskNote {
  text: string;
  tag: 'signal' | 'context' | 'noise';
}

export function deskNote(scenario: Scenario, absoluteIndex: number): DeskNote {
  const ind = indicatorsAt(scenario.bars, absoluteIndex);
  const seed = hashSymbol(scenario.symbol) + absoluteIndex * 13;
  if (seed % 4 === 0) {
    return { text: NOISE[seed % NOISE.length]!, tag: 'noise' };
  }
  if (ind.rsi !== null && ind.rsi < 30) {
    return {
      text: `RSI(14) closed at ${ind.rsi.toFixed(1)}. That sits below 30.`,
      tag: 'signal',
    };
  }
  if (ind.rsi !== null && ind.rsi > 70) {
    return {
      text: `RSI(14) closed at ${ind.rsi.toFixed(1)}. That sits above 70.`,
      tag: 'signal',
    };
  }
  if (ind.pctFromHigh !== null && ind.pctFromHigh < -10) {
    return {
      text: `The close is ${Math.abs(ind.pctFromHigh).toFixed(1)}% below its 20-session high.`,
      tag: 'signal',
    };
  }
  if (ind.volumeRatio !== null && ind.volumeRatio > 1.6) {
    return {
      text: `Volume ran at ${ind.volumeRatio.toFixed(1)} times its 20-session average.`,
      tag: 'signal',
    };
  }
  if (ind.sma20 !== null) {
    const bar = scenario.bars[absoluteIndex]!;
    const above = bar.close >= ind.sma20;
    return {
      text: `The close is ${above ? 'above' : 'below'} the 20-session average of $${ind.sma20.toFixed(2)}.`,
      tag: 'context',
    };
  }
  return { text: 'The desk has no read on this one yet.', tag: 'context' };
}

/* ---------- Results ---------- */

function ghostReturn(bars: Bar[], entry: number, end: number): number {
  const last = bars[end]!.close;
  return (last / entry - 1) * 100 - 0.01;
}

export function computeGhosts(bars: Bar[], start: number, end: number): Ghost[] {
  const ghosts: Ghost[] = [];
  const first = bars[start]!;
  ghosts.push({
    label: 'Buy and hold',
    pct: ghostReturn(bars, first.open, end),
    note: 'Bought at the first open and did nothing.',
  });

  let dipEntry: number | null = null;
  for (let i = start + 1; i < end; i += 1) {
    if (bars[i]!.close <= first.close * 0.95) {
      dipEntry = bars[i + 1]?.open ?? null;
      break;
    }
  }
  ghosts.push(
    dipEntry === null
      ? {
          label: 'The dip buyer',
          pct: 0,
          note: 'Waited for a 5% fall that never came. Stayed in cash.',
        }
      : {
          label: 'The dip buyer',
          pct: ghostReturn(bars, dipEntry, end),
          note: 'Waited for a 5% fall, then bought the next open.',
        },
  );

  let chaseEntry: number | null = null;
  for (let i = start + 1; i < end; i += 1) {
    if (bars[i]!.close > bars[i - 1]!.close) {
      chaseEntry = bars[i + 1]?.open ?? null;
      break;
    }
  }
  ghosts.push(
    chaseEntry === null
      ? {
          label: 'The chaser',
          pct: 0,
          note: 'Never got a green session to chase. Stayed in cash.',
        }
      : {
          label: 'The chaser',
          pct: ghostReturn(bars, chaseEntry, end),
          note: 'Bought the first green session at the next open.',
        },
  );

  return ghosts;
}

export function buildAttempt(state: RunState, scenario: Scenario): Attempt {
  const endIndex = scenario.windowStart + state.day;
  const startIndex = scenario.windowStart;
  const first = scenario.bars[startIndex]!;
  const last = scenario.bars[endIndex]!;
  const pnl = state.equity - START_CASH;
  const pct = (pnl / START_CASH) * 100;
  const buyHoldPct = (last.close / first.open - 1) * 100;
  const sells = state.trades.filter((trade) => trade.side === 'sell').length;
  const observations: string[] = [];

  if (sells === 0) {
    observations.push('You never opened a position. Sitting out is a result, not a failure.');
  } else {
    observations.push(
      `${sells} round trip${sells === 1 ? '' : 's'}, with ${money(state.costs)} paid in commission and slippage.`,
    );
  }
  observations.push(
    `The account's worst fall from a high was ${state.maxDrawdown.toFixed(1)}%.`,
  );
  if (state.stopMoves > 0) {
    observations.push(
      `You changed a stop ${state.stopMoves} time${state.stopMoves === 1 ? '' : 's'}.`,
    );
  }
  if (state.rejections > 0) {
    observations.push(
      `${state.rejections} order${state.rejections === 1 ? '' : 's'} were blocked by the seat's risk rules.`,
    );
  }
  if (state.finishReason === 'budget') {
    observations.push('The $500 loss budget ended the session. The rule did its job.');
  }
  if (state.position) {
    observations.push('The last position was valued at the final close, not sold.');
  }

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    lessonId: 'execution-lab',
    symbol: scenario.symbol,
    name: scenario.name,
    real: scenario.real,
    startDate: first.date,
    endDate: last.date,
    pnl: round2(pnl),
    pct: round2(pct),
    buyHoldPct: round2(buyHoldPct),
    trades: sells,
    costs: round2(state.costs),
    maxDrawdown: round2(state.maxDrawdown),
    days: state.day + 1,
    finishReason: state.finishReason ?? 'days',
    observations,
    ghosts: computeGhosts(scenario.bars, startIndex, endIndex),
    finishedAt: new Date().toISOString(),
  };
}

export function money(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function signedMoney(value: number): string {
  return value >= 0 ? `+${money(value)}` : money(value);
}

export function signedPct(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}
