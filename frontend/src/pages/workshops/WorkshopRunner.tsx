// WorkshopRunner.tsx — Workshop 01, in its own window: onboarding, a random
// tape, next-session fills and an attempt history.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Button from '../../ui/Button';
import Input from '../../ui/Input';
import type { Bar } from '../../components/Chart';
import {
  LOSS_LIMIT,
  MAX_RISK,
  START_CASH,
  advanceDay,
  buildAttempt,
  currentBar,
  currentIndex,
  defaultDraft,
  deskNote,
  indicatorsAt,
  initialRun,
  money,
  openRisk,
  orderRisk,
  signedMoney,
  signedPct,
  validateOrder,
} from '../../workshops/engine';
import { loadRealScenario, practiceScenario } from '../../workshops/scenario';
import { readAttempts, readUsedSymbols, saveAttempt } from '../../workshops/storage';
import type { Attempt, OrderDraft, RunState, Scenario } from '../../workshops/types';
import './WorkshopRunner.css';

type Phase = 'onboarding' | 'loading' | 'playing' | 'result' | 'error';

interface WorkshopRunnerProps {
  onClose: () => void;
}

const LOAD_STEPS = ['Picking a stock', 'Reading the session data', 'Calculating RSI and ATR'];

function formatDate(iso: string): string {
  if (!iso) return '';
  const date = new Date(`${iso}T12:00:00`);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function WorkshopRunner({ onClose }: WorkshopRunnerProps) {
  const [phase, setPhase] = useState<Phase>('onboarding');
  const [step, setStep] = useState(1);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [draft, setDraft] = useState<OrderDraft>({ shares: 0, limit: 0, stop: 0, target: 0 });
  const [stopDraft, setStopDraft] = useState({ stop: 0, target: 0 });
  const [editingOrder, setEditingOrder] = useState(false);
  const [editingStop, setEditingStop] = useState(false);
  const [ticketError, setTicketError] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [attempts, setAttempts] = useState<Attempt[]>(() => readAttempts());
  const [result, setResult] = useState<Attempt | null>(null);
  const [loadStep, setLoadStep] = useState(0);
  const [error, setError] = useState('');
  const loadId = useRef(0);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Execution lab · SLTP';
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = window.setInterval(() => {
      setLoadStep((current) => Math.min(LOAD_STEPS.length - 1, current + 1));
    }, 1_100);
    return () => window.clearInterval(timer);
  }, [phase]);

  const start = async (practice: boolean) => {
    const request = loadId.current + 1;
    loadId.current = request;
    setPhase('loading');
    setError('');
    setLoadStep(0);
    try {
      const all = readAttempts();
      const lessonAttempts = all.filter((attempt) => attempt.lessonId === 'execution-lab');
      const next =
        practice
          ? practiceScenario()
          : await loadRealScenario(
              new Set(readUsedSymbols()),
              lessonAttempts.length >= 20_000,
            );
      if (loadId.current !== request) return;
      const fresh = initialRun();
      setScenario(next);
      setRun(fresh);
      setDraft(defaultDraft(fresh, next));
      setLog(['Session 1 of 30. $10,000 in cash. Name and dates hidden.']);
      setResult(null);
      setTicketError('');
      setEditingOrder(false);
      setEditingStop(false);
      setPhase('playing');
    } catch (caught) {
      if (loadId.current !== request) return;
      setError(caught instanceof Error ? caught.message : 'The tape did not load.');
      setPhase('error');
    }
  };

  const placeOrder = () => {
    if (!run) return;
    const problem = validateOrder(run, draft);
    if (problem) {
      setTicketError(problem);
      return;
    }
    setRun({ ...run, order: { ...draft } });
    setTicketError('');
    setLog((current) =>
      [
        `Session ${run.day + 1}: working buy limit for ${draft.shares} at $${draft.limit.toFixed(2)}.`,
        ...current,
      ].slice(0, 30),
    );
  };

  const saveOrder = () => {
    if (!run) return;
    const problem = validateOrder(run, draft, true);
    if (problem) {
      setTicketError(problem);
      return;
    }
    setRun({ ...run, order: { ...draft } });
    setEditingOrder(false);
    setTicketError('');
  };

  const cancelOrder = () => {
    if (!run) return;
    const next = { ...run, order: null };
    setRun(next);
    if (scenario) setDraft(defaultDraft(next, scenario));
    setEditingOrder(false);
    setTicketError('');
    setLog((current) => [`Session ${run.day + 1}: working order cancelled.`, ...current].slice(0, 30));
  };

  const beginEditOrder = () => {
    if (!run?.order) return;
    setDraft({ ...run.order });
    setTicketError('');
    setEditingOrder(true);
  };

  const beginEditStop = () => {
    if (!run?.position) return;
    setStopDraft({ stop: run.position.stop, target: run.position.target });
    setTicketError('');
    setEditingStop(true);
  };

  const saveStop = () => {
    if (!run?.position) return;
    if (!Number.isFinite(stopDraft.stop) || !Number.isFinite(stopDraft.target)) {
      setTicketError('Enter a stop and a target.');
      return;
    }
    if (stopDraft.stop <= 0 || stopDraft.target <= stopDraft.stop) {
      setTicketError('The target has to sit above the stop, and both above zero.');
      return;
    }
    setRun({
      ...run,
      position: { ...run.position, stop: stopDraft.stop, target: stopDraft.target },
      stopMoves: run.stopMoves + 1,
    });
    setEditingStop(false);
    setTicketError('');
    setLog((current) =>
      [
        `Session ${run.day + 1}: stop set to $${stopDraft.stop.toFixed(2)}, target $${stopDraft.target.toFixed(2)}.`,
        ...current,
      ].slice(0, 30),
    );
  };

  const queueClose = () => {
    if (!run) return;
    setRun({ ...run, closeQueued: true });
    setLog((current) => [`Session ${run.day + 1}: close queued for the next open.`, ...current].slice(0, 30));
  };

  const cancelClose = () => {
    if (!run) return;
    setRun({ ...run, closeQueued: false });
    setLog((current) => [`Session ${run.day + 1}: close cancelled.`, ...current].slice(0, 30));
  };

  const advance = () => {
    if (!scenario || !run) return;
    const outcome = advanceDay(run, scenario);
    setRun(outcome.state);
    if (!outcome.state.order && !outcome.state.position) {
      setDraft(defaultDraft(outcome.state, scenario));
    }
    setLog((current) => [...outcome.events, ...current].slice(0, 30));
    setEditingOrder(false);
    setEditingStop(false);
    setTicketError('');
    if (outcome.state.finished) {
      const attempt = buildAttempt(outcome.state, scenario);
      saveAttempt(attempt);
      setAttempts(readAttempts());
      setResult(attempt);
      setPhase('result');
    }
  };

  const setField = (field: keyof OrderDraft, value: number) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setTicketError('');
  };

  const lessonAttempts = useMemo(
    () => attempts.filter((attempt) => attempt.lessonId === 'execution-lab'),
    [attempts],
  );

  const frame = (body: ReactNode) => (
    <div className="ws-backdrop">
      <div className="ws-window" role="dialog" aria-modal="true" aria-label="Execution lab">
        <header className="ws-topbar">
          <div className="ws-brand">
            <span className="ws-brand-mark">01</span>
            <span>Execution lab</span>
          </div>
          <span className="ws-topbar-mid">Live execution and market psychology</span>
          <button type="button" className="ws-leave" onClick={onClose}>
            Leave
          </button>
        </header>
        <div className="ws-body">{body}</div>
      </div>
    </div>
  );

  if (phase === 'onboarding') {
    return createPortal(
      frame(
        <Onboarding
          step={step}
          onStep={setStep}
          onStart={() => void start(false)}
          onPractice={() => void start(true)}
        />,
      ),
      document.body,
    );
  }

  if (phase === 'loading') {
    return createPortal(
      frame(
        <div className="ws-center ws-loading" aria-live="polite">
          <p className="ws-eyebrow">Loading your scenario</p>
          <h1 className="ws-h1">Finding a tape.</h1>
          <p className="ws-lead">
            The stock is chosen at random. The name and dates stay hidden until the end.
          </p>
          <ol className="ws-load-steps">
            {LOAD_STEPS.map((label, index) => (
              <li
                key={label}
                className={
                  index < loadStep ? 'is-done' : index === loadStep ? 'is-active' : ''
                }
              >
                <span className="ws-load-dot" />
                {label}
              </li>
            ))}
          </ol>
          <div className="ws-load-bar">
            <span style={{ width: `${((loadStep + 1) / LOAD_STEPS.length) * 100}%` }} />
          </div>
          <Button variant="ghost" size="sm" onClick={() => void start(true)}>
            Use a practice tape instead
          </Button>
        </div>,
      ),
      document.body,
    );
  }

  if (phase === 'error') {
    return createPortal(
      frame(
        <div className="ws-center">
          <p className="ws-eyebrow">The tape did not load</p>
          <h1 className="ws-h1">No quote, no lesson.</h1>
          <p className="ws-lead">{error}</p>
          <p className="ws-small">
            This needs the market archive in this browser. A practice tape uses generated
            prices and is clearly marked in the result.
          </p>
          <div className="ws-actions ws-actions--center">
            <Button onClick={() => void start(false)}>Try again</Button>
            <Button variant="secondary" onClick={() => void start(true)}>
              Use a practice tape
            </Button>
          </div>
          <button type="button" className="ws-text-button" onClick={onClose}>
            Back to workshops
          </button>
        </div>,
      ),
      document.body,
    );
  }

  if (phase === 'result' && result) {
    return createPortal(
      frame(
        <ResultView
          result={result}
          attempts={lessonAttempts}
          onNew={() => void start(false)}
          onClose={onClose}
        />,
      ),
      document.body,
    );
  }

  if (!scenario || !run) return null;

  const index = currentIndex(scenario, run);
  const bar = currentBar(scenario, run);
  const previous = scenario.bars[index - 1];
  const sessionChange = previous ? (bar.close / previous.close - 1) * 100 : 0;
  const ind = indicatorsAt(scenario.bars, index);
  const note = deskNote(scenario, index);
  const riskInUse = openRisk(run) + orderRisk(run.order);
  const pnl = run.equity - START_CASH;
  const draftProblem = draft.shares > 0 ? validateOrder(run, draft, editingOrder) : '';
  const visibleBars = scenario.bars.slice(Math.max(0, index - 45), index + 1);
  const levels: { label: string; value: number; tone: 'entry' | 'stop' | 'target' }[] =
    run.position
      ? [
          { label: 'Entry', value: run.position.entry, tone: 'entry' },
          { label: 'Stop', value: run.position.stop, tone: 'stop' },
          { label: 'Target', value: run.position.target, tone: 'target' },
        ]
      : run.order
        ? [
            { label: 'Limit', value: run.order.limit, tone: 'entry' },
            { label: 'Stop', value: run.order.stop, tone: 'stop' },
            { label: 'Target', value: run.order.target, tone: 'target' },
          ]
        : [];
  const previewCost = draft.shares * draft.limit + 1;
  const previewRisk = draft.shares * (draft.limit - draft.stop);
  const previewReward = draft.shares * (draft.target - draft.limit);
  const riskPct = run.equity > 0 ? (previewRisk / run.equity) * 100 : 0;

  return createPortal(
    frame(
      <div className="ws-playing">
        <div className="ws-hud">
          <HudStat label="Session" value={`${run.day + 1} / 30`} />
          <HudStat label="Equity" value={money(run.equity)} />
          <HudStat label="Cash" value={money(run.cash)} />
          <HudStat label="Risk in use" value={money(riskInUse)} />
          <HudStat
            label="P&L"
            value={signedMoney(pnl)}
            tone={pnl >= 0 ? 'up' : 'down'}
          />
        </div>
        <div className="ws-progress" aria-hidden="true">
          <span style={{ width: `${((run.day + 1) / 30) * 100}%` }} />
        </div>

        <div className="ws-desk">
          <section className="ws-panel ws-panel--chart">
            <div className="ws-panel-head">
              <div>
                <p className="ws-panel-kicker">The tape</p>
                <h2 className="ws-ticker">Security 04F</h2>
              </div>
              <div className="ws-quote">
                <strong>{money(bar.close)}</strong>
                <span className={sessionChange >= 0 ? 'is-up' : 'is-down'}>
                  {signedPct(sessionChange)}
                </span>
              </div>
            </div>
            <TapeChart bars={visibleBars} levels={levels} sessionNumber={run.day + 1} />
            {levels.length > 0 && (
              <div className="ws-levels">
                {levels.map((level) => (
                  <div key={level.label}>
                    <span>{level.label}</span>
                    <strong className={`is-${level.tone}`}>{money(level.value)}</strong>
                  </div>
                ))}
              </div>
            )}
            <p className="ws-chart-caption">One candle is one session. Future candles stay hidden.</p>
            <div className="ws-note">
              <span className="ws-panel-kicker">Desk note</span>
              <p>{note.text}</p>
            </div>
            <div className="ws-indicators">
              <Indicator label="RSI(14)" value={ind.rsi === null ? '—' : ind.rsi.toFixed(1)} hint={rsiHint(ind.rsi)} />
              <Indicator label="SMA(20)" value={ind.sma20 === null ? '—' : money(ind.sma20)} />
              <Indicator label="ATR(14)" value={ind.atr === null ? '—' : money(ind.atr)} />
              <Indicator
                label="Volume"
                value={ind.volumeRatio === null ? '—' : `${ind.volumeRatio.toFixed(1)}x`}
              />
            </div>
          </section>

          <aside className="ws-side">
            {run.order && (
              <div className="ws-card">
                <div className="ws-card-head">
                  <div>
                    <p className="ws-panel-kicker">Working order</p>
                    <h3>{editingOrder ? 'Edit the order' : 'Buy limit'}</h3>
                  </div>
                  <span className="ws-chip">Session {run.day + 2}</span>
                </div>
                {editingOrder ? (
                  <>
                    <div className="ws-fields">
                      <Input
                        label="Shares"
                        type="number"
                        min={1}
                        step={1}
                        value={draft.shares}
                        onChange={(event) => setField('shares', Number(event.target.value))}
                      />
                      <Input
                        label="Limit"
                        type="number"
                        min={0.01}
                        step={0.01}
                        value={draft.limit}
                        onChange={(event) => setField('limit', Number(event.target.value))}
                      />
                      <Input
                        label="Stop"
                        type="number"
                        min={0.01}
                        step={0.01}
                        value={draft.stop}
                        onChange={(event) => setField('stop', Number(event.target.value))}
                      />
                      <Input
                        label="Target"
                        type="number"
                        min={0.01}
                        step={0.01}
                        value={draft.target}
                        onChange={(event) => setField('target', Number(event.target.value))}
                      />
                    </div>
                    {draftProblem && <p className="ws-error">{draftProblem}</p>}
                    <div className="ws-actions">
                      <Button size="sm" onClick={saveOrder} disabled={Boolean(draftProblem)}>
                        Save order
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingOrder(false);
                          setTicketError('');
                        }}
                      >
                        Leave it
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="ws-order-line">
                      Buy <strong>{run.order.shares}</strong> shares at a{' '}
                      <strong>{money(run.order.limit)}</strong> limit.
                    </p>
                    <dl className="ws-rows">
                      <div><dt>Stop</dt><dd>{money(run.order.stop)}</dd></div>
                      <div><dt>Target</dt><dd>{money(run.order.target)}</dd></div>
                      <div>
                        <dt>Risk</dt>
                        <dd>{money(run.order.shares * (run.order.limit - run.order.stop))}</dd>
                      </div>
                    </dl>
                    <p className="ws-small">
                      This order is good for the next session. If the limit is not reached, it
                      expires and the cash stays free.
                    </p>
                    <div className="ws-actions">
                      <Button size="sm" variant="outline" onClick={beginEditOrder}>
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" onClick={cancelOrder}>
                        Cancel order
                      </Button>
                    </div>
                    <Button className="ws-wide" onClick={advance}>
                      Watch the next session
                    </Button>
                  </>
                )}
                {ticketError && <p className="ws-error">{ticketError}</p>}
              </div>
            )}

            {run.position && (
              <div className="ws-card">
                <div className="ws-card-head">
                  <div>
                    <p className="ws-panel-kicker">Position</p>
                    <h3>{run.position.shares} shares long</h3>
                  </div>
                  {run.closeQueued && <span className="ws-chip ws-chip--warn">Closing next open</span>}
                </div>
                <dl className="ws-rows">
                  <div><dt>Entry</dt><dd>{money(run.position.entry)}</dd></div>
                  <div><dt>Last</dt><dd>{money(bar.close)}</dd></div>
                  <div>
                    <dt>Open P&L</dt>
                    <dd className={bar.close >= run.position.entry ? 'is-up' : 'is-down'}>
                      {signedMoney((bar.close - run.position.entry) * run.position.shares)}
                    </dd>
                  </div>
                  <div><dt>Value</dt><dd>{money(bar.close * run.position.shares)}</dd></div>
                </dl>

                {editingStop ? (
                  <>
                    <div className="ws-fields ws-fields--two">
                      <Input
                        label="Stop"
                        type="number"
                        min={0.01}
                        step={0.01}
                        value={stopDraft.stop}
                        onChange={(event) =>
                          setStopDraft((current) => ({ ...current, stop: Number(event.target.value) }))
                        }
                      />
                      <Input
                        label="Target"
                        type="number"
                        min={0.01}
                        step={0.01}
                        value={stopDraft.target}
                        onChange={(event) =>
                          setStopDraft((current) => ({ ...current, target: Number(event.target.value) }))
                        }
                      />
                    </div>
                    {ticketError && <p className="ws-error">{ticketError}</p>}
                    <div className="ws-actions">
                      <Button size="sm" onClick={saveStop}>Save levels</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingStop(false);
                          setTicketError('');
                        }}
                      >
                        Leave it
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="ws-levels ws-levels--card">
                      <div><span>Stop</span><strong className="is-stop">{money(run.position.stop)}</strong></div>
                      <div><span>Target</span><strong className="is-target">{money(run.position.target)}</strong></div>
                    </div>
                    <div className="ws-actions">
                      <Button size="sm" variant="outline" onClick={beginEditStop}>
                        Edit levels
                      </Button>
                      {run.closeQueued ? (
                        <Button size="sm" variant="ghost" onClick={cancelClose}>
                          Keep the position
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={queueClose}>
                          Close at next open
                        </Button>
                      )}
                    </div>
                    <Button className="ws-wide" onClick={advance}>
                      Watch the next session
                    </Button>
                  </>
                )}
              </div>
            )}

            {!run.order && !run.position && run.day >= 29 && (
              <div className="ws-card">
                <p className="ws-panel-kicker">Last session</p>
                <h3>The tape is about to close.</h3>
                <p className="ws-small">
                  There is no next session for an order to fill. Any open position is valued at the
                  final close.
                </p>
                <Button className="ws-wide" onClick={advance}>See the result</Button>
              </div>
            )}

            {!run.order && !run.position && run.day < 29 && (
              <div className="ws-card">
                <div className="ws-card-head">
                  <div>
                    <p className="ws-panel-kicker">Order ticket</p>
                    <h3>Set the trade before you take it.</h3>
                  </div>
                </div>
                <p className="ws-order-line">
                  You are about to buy <strong>{draft.shares || 0}</strong> shares at{' '}
                  <strong>{money(draft.limit)}</strong>.
                </p>
                <div className="ws-fields">
                  <Input
                    label="Shares"
                    type="number"
                    min={1}
                    step={1}
                    value={draft.shares}
                    onChange={(event) => setField('shares', Number(event.target.value))}
                  />
                  <Input
                    label="Limit"
                    type="number"
                    min={0.01}
                    step={0.01}
                    value={draft.limit}
                    onChange={(event) => setField('limit', Number(event.target.value))}
                  />
                  <Input
                    label="Stop"
                    type="number"
                    min={0.01}
                    step={0.01}
                    value={draft.stop}
                    onChange={(event) => setField('stop', Number(event.target.value))}
                  />
                  <Input
                    label="Target"
                    type="number"
                    min={0.01}
                    step={0.01}
                    value={draft.target}
                    onChange={(event) => setField('target', Number(event.target.value))}
                  />
                </div>
                <dl className="ws-rows">
                  <div><dt>Cost with commission</dt><dd>{money(previewCost)}</dd></div>
                  <div><dt>Cash after</dt><dd>{money(run.cash - previewCost)}</dd></div>
                  <div><dt>Risk to stop</dt><dd>{money(previewRisk)} ({riskPct.toFixed(1)}%)</dd></div>
                  <div><dt>Reward at target</dt><dd>{money(previewReward)}</dd></div>
                  <div>
                    <dt>Reward / risk</dt>
                    <dd>{previewRisk > 0 ? (previewReward / previewRisk).toFixed(1) : '—'}</dd>
                  </div>
                </dl>
                <p className="ws-small">
                  A ${MAX_RISK} risk cap and ${LOSS_LIMIT} loss budget apply. Orders fill at the
                  next session, never at the price above.
                </p>
                {(draftProblem || ticketError) && (
                  <p className="ws-error">{ticketError || draftProblem}</p>
                )}
                <div className="ws-actions">
                  <Button variant="secondary" onClick={advance}>
                    Pass today
                  </Button>
                  <Button onClick={placeOrder} disabled={draft.shares <= 0 || Boolean(draftProblem)}>
                    Place buy limit
                  </Button>
                </div>
              </div>
            )}

            <div className="ws-card ws-card--log">
              <p className="ws-panel-kicker">Session log</p>
              <ul>
                {log.slice(0, 8).map((line, lineIndex) => (
                  <li key={`${lineIndex}-${line}`}>{line}</li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      </div>,
    ),
    document.body,
  );
}

/* ---------- Onboarding ---------- */

function Onboarding({
  step,
  onStep,
  onStart,
  onPractice,
}: {
  step: number;
  onStep: (step: number) => void;
  onStart: () => void;
  onPractice: () => void;
}) {
  return (
    <div className="ws-onboard">
      <div className="ws-dots" aria-label={`Step ${step} of 3`}>
        {[1, 2, 3].map((dot) => (
          <span key={dot} className={dot === step ? 'is-active' : dot < step ? 'is-done' : ''} />
        ))}
      </div>

      {step === 1 && (
        <div className="ws-onboard-copy">
          <p className="ws-eyebrow">Workshop 01 · About 20 minutes</p>
          <h1 className="ws-h1">Live execution and market psychology</h1>
          <p className="ws-lead">
            One seat, one real tape, thirty sessions. You decide what to do, then watch what
            happens.
          </p>
          <div className="ws-prose">
            <h2>What this is</h2>
            <p>
              You start with $10,000 and a stock whose name and dates are hidden. Each session you
              can buy at a limit, set a stop and a target, or do nothing. Orders fill at the next
              session, never at the price on screen.
            </p>
            <h2>The point</h2>
            <p>
              There is no right answer. The tape is drawn at random, the result is yours, and the
              debrief shows exactly what the choices made. Three other kinds of investor play the
              same days so you can see how a different temperament reads the same facts.
            </p>
            <p className="ws-aside">
              This is a basic exercise on purpose. The interesting part is seeing how you decide
              while the outcome is still open.
            </p>
          </div>
          <div className="ws-onboard-actions">
            <Button onClick={() => onStep(2)}>Show me the loop</Button>
            <button type="button" className="ws-text-button" onClick={() => onStep(3)}>
              Skip to the rules
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="ws-onboard-copy">
          <p className="ws-eyebrow">The loop</p>
          <h1 className="ws-h1">Four moves, thirty times.</h1>
          <p className="ws-lead">No reading between sessions. Every screen asks for a decision.</p>
          <ol className="ws-steps">
            <li>
              <span>01</span>
              <div>
                <strong>Read the session</strong>
                <p>The chart, one desk note, and the indicator strip. Some notes are noise.</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>Set the trade</strong>
                <p>Size it from the $100 risk cap, then place a limit with a stop and target.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Watch the next session</strong>
                <p>Your order fills or expires. You can edit before it does, or close early.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>See what it made</strong>
                <p>The exact dollars, the attempts you have kept, and how the other hands played.</p>
              </div>
            </li>
          </ol>
          <p className="ws-small">About 20 minutes end to end. You can leave at any point.</p>
          <div className="ws-onboard-actions">
            <Button variant="ghost" onClick={() => onStep(1)}>Back</Button>
            <Button onClick={() => onStep(3)}>Set up my seat</Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="ws-onboard-copy">
          <p className="ws-eyebrow">Your seat</p>
          <h1 className="ws-h1">The rules are the lesson.</h1>
          <p className="ws-lead">
            A cautious long-only seat. The constraints decide more than the forecast does.
          </p>
          <ul className="ws-rules">
            <li><strong>$10,000</strong> cash. Long only, one position at a time.</li>
            <li><strong>$100</strong> maximum risk on one trade.</li>
            <li><strong>$500</strong> maximum open risk across the seat.</li>
            <li><strong>$500</strong> loss budget. If realised losses reach it, the session stops.</li>
            <li><strong>30 sessions.</strong> $1 commission and 2 bps of slippage per side.</li>
            <li>Orders are good for the next session only. A limit that does not fill expires.</li>
          </ul>
          <p className="ws-small">
            A real US stock is drawn from the archive. If the archive cannot load, a generated
            practice tape is available and clearly marked.
          </p>
          <div className="ws-onboard-actions">
            <Button variant="ghost" onClick={() => onStep(2)}>Back</Button>
            <Button onClick={onStart}>Open the tape</Button>
          </div>
          <button type="button" className="ws-text-button" onClick={onPractice}>
            Use a practice tape instead
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- Result ---------- */

function ResultView({
  result,
  attempts,
  onNew,
  onClose,
}: {
  result: Attempt;
  attempts: Attempt[];
  onNew: () => void;
  onClose: () => void;
}) {
  const rows = [...attempts].reverse();
  const difference = result.pct - result.buyHoldPct;
  const tone = result.pnl > 0 ? 'is-up' : result.pnl < 0 ? 'is-down' : '';
  const outcome =
    result.pnl > 0 ? 'Up on the tape' : result.pnl < 0 ? 'Down on the tape' : 'Flat on the tape';

  return (
    <div className="ws-result">
      <p className="ws-eyebrow">Attempt complete</p>
      <div className="ws-result-head">
        <div>
          <h1 className={`ws-result-number ${tone}`}>
            {signedMoney(result.pnl)}
          </h1>
          <p className="ws-result-sub">
            {signedPct(result.pct)} on $10,000 over {result.days} sessions
          </p>
        </div>
        <div className={`ws-result-badge ${tone}`}>{outcome}</div>
      </div>

      <div className="ws-result-grid">
        <div><span>You</span><strong>{signedPct(result.pct)}</strong></div>
        <div><span>Buy and hold</span><strong>{signedPct(result.buyHoldPct)}</strong></div>
        <div><span>Difference</span><strong>{signedPct(difference)}</strong></div>
        <div><span>Trades</span><strong>{result.trades}</strong></div>
        <div><span>Costs</span><strong>{money(result.costs)}</strong></div>
        <div><span>Worst fall</span><strong>{result.maxDrawdown.toFixed(1)}%</strong></div>
      </div>

      <div className="ws-result-cols">
        <section>
          <h2>What happened</h2>
          <ul className="ws-list">
            {result.observations.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <p className="ws-small">
            There is no pass mark. The number is what the tape paid, not a judgment.
          </p>
        </section>
        <section>
          <h2>Other hands on the same tape</h2>
          <ul className="ws-ghosts">
            {result.ghosts.map((ghost) => (
              <li key={ghost.label}>
                <div>
                  <strong>{ghost.label}</strong>
                  <p>{ghost.note}</p>
                </div>
                <span className={ghost.pct >= 0 ? 'is-up' : 'is-down'}>
                  {signedPct(ghost.pct)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="ws-reveal">
        <p className="ws-panel-kicker">The tape</p>
        <p>
          {result.real
            ? `Security 04F was ${result.name} (${result.symbol}), ${formatDate(result.startDate)} to ${formatDate(result.endDate)}.`
            : 'This was a generated practice tape. The prices are not real market history.'}
        </p>
        {result.finishReason === 'budget' && (
          <p className="ws-small">The run ended early when the loss budget was reached.</p>
        )}
      </div>

      <div className="ws-attempts">
        <div className="ws-attempts-head">
          <h2>Your attempts</h2>
          <span>{rows.length} kept</span>
        </div>
        <div className="ws-table-wrap">
          <table className="ws-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Stock</th>
                <th>Result</th>
                <th>Trades</th>
                <th>Finished</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((attempt, index) => (
                <tr key={attempt.id} className={attempt.id === result.id ? 'is-current' : ''}>
                  <td>{rows.length - index}</td>
                  <td>{attempt.symbol}{!attempt.real && ' (practice)'}</td>
                  <td className={attempt.pnl > 0 ? 'is-up' : attempt.pnl < 0 ? 'is-down' : ''}>
                    {signedMoney(attempt.pnl)} <span>{signedPct(attempt.pct)}</span>
                  </td>
                  <td>{attempt.trades}</td>
                  <td>{formatDate(attempt.finishedAt.slice(0, 10))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ws-onboard-actions">
        <Button onClick={onNew}>Try another stock</Button>
        <Button variant="secondary" onClick={onClose}>Back to workshops</Button>
      </div>
    </div>
  );
}

/* ---------- Small pieces ---------- */

function HudStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'up' | 'down';
}) {
  return (
    <div className="ws-hud-stat">
      <span>{label}</span>
      <strong className={tone ? `is-${tone}` : ''}>{value}</strong>
    </div>
  );
}

function Indicator({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="ws-indicator">
      <span>{label}</span>
      <strong>{value}</strong>
      {hint && <em>{hint}</em>}
    </div>
  );
}

function rsiHint(value: number | null): string | undefined {
  if (value === null) return undefined;
  if (value < 30) return 'below 30';
  if (value > 70) return 'above 70';
  return 'middle';
}

function TapeChart({
  bars,
  levels,
  sessionNumber,
}: {
  bars: Bar[];
  levels: { label: string; value: number; tone: 'entry' | 'stop' | 'target' }[];
  sessionNumber: number;
}) {
  if (bars.length === 0) return null;

  const width = 760;
  const height = 300;
  const left = 8;
  const right = 72;
  const top = 14;
  const priceBottom = 218;
  const volumeTop = 246;
  const volumeBottom = 284;

  const values = bars.flatMap((bar) => [bar.high, bar.low]).concat(levels.map((level) => level.value));
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (max === min) {
    max += 1;
    min -= 1;
  }
  const pad = (max - min) * 0.04;
  min -= pad;
  max += pad;

  const plotWidth = width - left - right;
  const step = plotWidth / bars.length;
  const candleWidth = Math.max(2, step * 0.62);
  const y = (price: number) => top + ((max - price) / (max - min)) * (priceBottom - top);
  const maxVolume = Math.max(...bars.map((bar) => bar.volume), 1);
  const volumeHeight = volumeBottom - volumeTop;

  return (
    <div className="ws-chart-wrap">
      <svg
        className="ws-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Price chart, ${bars.length} sessions, last close ${bars[bars.length - 1]!.close.toFixed(2)}`}
      >
        {[0, 1, 2, 3].map((tick) => {
          const price = max - ((max - min) * tick) / 3;
          const ty = y(price);
          return (
            <g key={tick}>
              <line className="ws-chart-grid" x1={left} x2={width - right} y1={ty} y2={ty} />
              <text className="ws-chart-axis" x={width - right + 6} y={ty + 3}>
                {price.toFixed(2)}
              </text>
            </g>
          );
        })}

        {bars.map((bar, index) => {
          const x = left + index * step + step / 2;
          const up = bar.close >= bar.open;
          const bodyTop = y(Math.max(bar.open, bar.close));
          const bodyHeight = Math.max(1, Math.abs(y(bar.open) - y(bar.close)));
          const volumeBar = (bar.volume / maxVolume) * volumeHeight;
          return (
            <g key={`${bar.date}-${index}`}>
              <line
                className={`ws-wick ${up ? 'is-up' : 'is-down'}`}
                x1={x}
                x2={x}
                y1={y(bar.high)}
                y2={y(bar.low)}
              />
              <rect
                className={`ws-body ${up ? 'is-up' : 'is-down'}`}
                x={x - candleWidth / 2}
                y={bodyTop}
                width={candleWidth}
                height={bodyHeight}
              />
              <rect
                className={`ws-volume ${up ? 'is-up' : 'is-down'}`}
                x={x - candleWidth / 2}
                y={volumeBottom - volumeBar}
                width={candleWidth}
                height={volumeBar}
              />
            </g>
          );
        })}

        {levels.map((level) => (
          <g key={level.label}>
            <line
              className={`ws-level is-${level.tone}`}
              x1={left}
              x2={width - right}
              y1={y(level.value)}
              y2={y(level.value)}
            />
            <text className={`ws-level-label is-${level.tone}`} x={width - right + 6} y={y(level.value) - 4}>
              {level.label}
            </text>
          </g>
        ))}

        <text className="ws-chart-axis" x={left} y={height - 4}>
          Session {sessionNumber} of 30
        </text>
      </svg>
    </div>
  );
}
