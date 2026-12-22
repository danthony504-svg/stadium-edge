import test from "node:test";
import assert from "node:assert/strict";
import { researchTimeoutDetails } from "./researchTimeout.ts";
import { createCoachRequestTiming, markCoachPending, markCoachPhase } from "./coachRequestDeadline.ts";

const fixture = () => ({
  timing: createCoachRequestTiming({ requestStartedAtMs: 0, budgetMs: 90_000 }),
  loadedLines: 0, requested: 6, propsOnly: false, intro: "Research only.",
});

test("research cutoff copy is identical whether load deadline returns or outer deadline throws", () => {
  const inner = fixture();
  markCoachPhase(inner.timing, "load", 300);
  inner.timing.timeoutReason = "load_deadline";
  inner.timing.timedOut = true;
  const outer = fixture();
  markCoachPending(outer.timing, "load");
  outer.timing.timeoutReason = "absolute_budget";
  const result = researchTimeoutDetails(inner);
  assert.deepEqual(result, researchTimeoutDetails(outer));
  assert.match(result.note, /Stopped at time budget while loading odds and schedule\. Moneylines not reached\./);
  assert.equal(result.deliveryStatus, "0 lines loaded · 0 legs delivered.\nPhase at cutoff: loading odds and schedule.");
});

test("research cutoff copy is identical whether context deadline returns or outer deadline throws", () => {
  const inner = fixture();
  markCoachPhase(inner.timing, "load", 100);
  markCoachPhase(inner.timing, "context", 200);
  inner.timing.timeoutReason = "context_deadline";
  const outer = fixture();
  markCoachPhase(outer.timing, "load", 100);
  markCoachPending(outer.timing, "context");
  outer.timing.timeoutReason = "absolute_budget";
  inner.loadedLines = outer.loadedLines = 42;
  inner.propsOnly = outer.propsOnly = true;
  const result = researchTimeoutDetails(inner);
  assert.deepEqual(result, researchTimeoutDetails(outer));
  assert.match(result.note, /Stopped at time budget while preparing matchup context/);
  assert.doesNotMatch(result.note, /Moneylines|simulation/i);
  assert.match(result.deliveryStatus, /42 lines loaded · 0 legs delivered/);
});

test("research cutoff before any load is not misreported as evaluation failure", () => {
  const input = fixture();
  input.timing.timeoutReason = "absolute_budget";
  assert.match(researchTimeoutDetails(input).deliveryStatus, /loading odds and schedule/);
  markCoachPhase(input.timing, "load", 10);
  markCoachPhase(input.timing, "context", 10);
  const result = researchTimeoutDetails(input);
  assert.match(result.deliveryStatus, /checking research evidence/);
  assert.doesNotMatch(result.note, /Moneylines not reached/);
});
