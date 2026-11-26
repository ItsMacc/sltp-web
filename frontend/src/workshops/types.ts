// types.ts — Shapes shared by the execution-lab engine, loader and screen.

import type { Bar } from '../components/Chart';

export type LessonId = 'execution-lab';

export interface Scenario {
  id: string;
  symbol: string;
  name: string;
  real: boolean;
  bars: Bar[];
  /** Index in `bars` of the first playable session. */
  windowStart: number;
  /** Number of playable sessions, not counting warm-up bars. */
  windowLength: number;
}

export interface Position {
  shares: number;
  entry: number;
  stop: number;
  target: number;
  openedOn: number;
}

export interface WorkingOrder {
  shares: number;
  limit: number;
  stop: number;
  target: number;
}

export interface OrderDraft extends WorkingOrder {}

export interface Trade {
  side: 'buy' | 'sell';
  session: number;
  price: number;
  shares: number;
  note: string;
}

export interface RunState {
  /** Zero-based playable session. */
  day: number;
  cash: number;
  position: Position | null;
  order: WorkingOrder | null;
  closeQueued: boolean;
  /** Net trading profit or loss after commissions. */
  realized: number;
  costs: number;
  trades: Trade[];
  equity: number;
  peakEquity: number;
  maxDrawdown: number;
  rejections: number;
  stopMoves: number;
  finished: boolean;
  finishReason: 'days' | 'budget' | null;
}

export interface Ghost {
  label: string;
  pct: number;
  note: string;
}

export interface Attempt {
  id: string;
  lessonId: LessonId;
  symbol: string;
  name: string;
  real: boolean;
  startDate: string;
  endDate: string;
  pnl: number;
  pct: number;
  buyHoldPct: number;
  trades: number;
  costs: number;
  maxDrawdown: number;
  days: number;
  finishReason: 'days' | 'budget';
  observations: string[];
  ghosts: Ghost[];
  finishedAt: string;
}
