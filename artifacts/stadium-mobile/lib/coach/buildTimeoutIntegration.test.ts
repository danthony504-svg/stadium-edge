import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoachWorkPhases } from './coachWorkPhases.ts';
import { buildCoachParlay } from './buildParlay.ts';
import { coachTotalRequestBudgetMs } from './coachRequestDeadline.ts';

test('actual Coach build returns on its shared deadline when loading ignores cancellation', async t => {
  // Drive the same 300ms remaining request window with a controlled clock.
  // A busy CI runner must not consume it before the loader starts.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 500));
    return new Response('[]', { headers: { 'content-type': 'application/json' } });
  });
  const statuses: string[] = [];
  const budgets: number[] = [];
  const workPhases = createCoachWorkPhases(() => Date.now());
  const start = Date.now();
  const pending = buildCoachParlay({
    requestedLegs: 6, askText: '6 leg NFL moneylines only',
    signal: new AbortController().signal,
    requestStartedAtMs: start - coachTotalRequestBudgetMs(6) + 300,
    onStatus: status => statuses.push(status),
    onTimingState: timing => budgets.push(timing.budgetMs),
    workPhases,
  });
  let settled = false;
  void pending.then(() => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(calls > 0);
  assert.equal(typeof workPhases.snapshot().oddsFetchMs, "number");
  t.mock.timers.tick(299);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false, "must not finish before the shared deadline");
  t.mock.timers.tick(1);
  const result = await pending;
  assert.equal(result.timedOut, true);
  assert.deepEqual(budgets, [90_000]);
  assert.ok((workPhases.snapshot().oddsFetchMs ?? 0) > 0);
  assert.equal(typeof workPhases.snapshot().responseMs, "number");
  assert.deepEqual(result.picks, []);
  assert.match(result.note, /Stopped at time budget/);
  assert.match(result.note, /Moneylines not reached/);
  assert.match(result.deliveryStatus ?? "", /0 lines loaded · 0 legs delivered\.\nPhase at cutoff: loading odds and schedule\./);
  assert.doesNotMatch(result.note, /only .*eligible|simulation/i);
  assert.doesNotMatch(result.deliveryStatus ?? "", /simulat/i);
  assert.equal(result.timing?.timedOut, true);
  assert.equal(typeof result.timing?.totalMs, "number");
  assert.ok(['absolute_budget', 'load_deadline'].includes(result.timing?.timeoutReason ?? ''));
  assert.ok(calls > 0);
  const deliveredStatuses = statuses.length;
  t.mock.timers.tick(600);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(statuses.length, deliveredStatuses, 'late loader cannot change terminal status');
});

test('six-leg build starts no network work 91 seconds after the original request', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('[]'); });
  const result = await buildCoachParlay({
    requestedLegs: 6, askText: '6 leg NFL', signal: new AbortController().signal,
    requestStartedAtMs: Date.now() - 91_000,
  });
  assert.equal(result.timedOut, true);
  assert.equal(calls, 0);
});
