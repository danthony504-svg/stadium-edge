import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoachWorkPhases } from './coachWorkPhases.ts';
import { buildCoachParlay } from './buildParlay.ts';
import { coachTotalRequestBudgetMs } from './coachRequestDeadline.ts';

test('actual Coach build returns on its shared deadline when loading ignores cancellation', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 500));
    return new Response('[]', { headers: { 'content-type': 'application/json' } });
  });
  const statuses: string[] = [];
  const budgets: number[] = [];
  const workPhases = createCoachWorkPhases();
  const start = Date.now();
  const result = await buildCoachParlay({
    requestedLegs: 6, askText: '6 leg NFL moneylines only',
    signal: new AbortController().signal,
    requestStartedAtMs: start - coachTotalRequestBudgetMs(6) + 300,
    onStatus: status => statuses.push(status),
    onTimingState: timing => budgets.push(timing.budgetMs),
    workPhases,
  });
  assert.equal(result.timedOut, true);
  assert.deepEqual(budgets, [90_000]);
  assert.ok((workPhases.snapshot().oddsFetchMs ?? 0) > 0);
  assert.equal(typeof workPhases.snapshot().responseMs, "number");
  assert.deepEqual(result.picks, []);
  assert.match(result.note, /Stopped at time budget/);
  assert.match(result.note, /Moneylines not reached/);
  assert.match(result.deliveryStatus ?? "", /0 lines loaded · 0 lines screened · 0 prop candidates simulated · 0 legs qualified.*\nPhase at cutoff: loading (?:odds and schedule|player props and alt lines)\./);
  assert.doesNotMatch(result.note, /only .*eligible/i);
  assert.ok(['absolute_budget', 'load_deadline'].includes(result.timing?.timeoutReason ?? ''));
  assert.ok(calls > 0);
  const deliveredStatuses = statuses.length;
  await new Promise(resolve => setTimeout(resolve, 600));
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
