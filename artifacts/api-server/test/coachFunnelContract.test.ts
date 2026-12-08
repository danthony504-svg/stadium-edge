import assert from "node:assert/strict";
import test from "node:test";
import { coachFunnelCounters, parseCoachFunnelCohort, parseCoachFunnelRecord } from "../src/lib/coachFunnelContract.ts";

function fixture() {
  return {
    ...Object.fromEntries(coachFunnelCounters.map(key => [key, 0])),
    unit: "quote_line", sport: "nba", marketType: "player_points", lineKind: "alternate",
    quoteSidesReceivedByCoach: 40, linesScreened: 35,
    simulated: 21, qualified: 3, finalLegs: 3,
    simulatedExclusions: { quote_expired: 4, dedup: 4, grading_signals: 10 },
  };
}

test("reconciles the simulated cohort using one named terminal outcome per quote", () => {
  assert.ok(parseCoachFunnelCohort(fixture()));
});

test("rejects a missing disposition, a double count, and an unclassified bucket", () => {
  for (const exclusions of [
    { quote_expired: 4, dedup: 4, grading_signals: 9 },
    { quote_expired: 4, dedup: 4, grading_signals: 11 },
    { quote_expired: 4, dedup: 4, unknown: 10 },
  ]) assert.equal(parseCoachFunnelCohort({ ...fixture(), simulatedExclusions: exclusions }), null);
});

test("rejects missing counters and screened lines exceeding loaded lines", () => {
  assert.equal(parseCoachFunnelCohort({ ...fixture(), sufficientHistory: undefined }), null);
  assert.equal(parseCoachFunnelCohort({ ...fixture(), linesScreened: 41 }), null);
});

test("a shared draw is separate from every quote line it scores", () => {
  const input = { ...fixture(), simulationDraws: 1, ladderRungs: 21, rungsSharingDraw: 21 };
  assert.ok(parseCoachFunnelCohort(input));
  assert.equal(parseCoachFunnelCohort({ ...input, simulated: input.simulationDraws }), null);
  assert.equal(parseCoachFunnelCohort({ ...input, unit: "draw" }), null);
});

test("a simulated quote that fails scoring can reconcile as a named exclusion", () => {
  const input = { ...fixture(), simulatedExclusions: { quote_expired: 4, dedup: 4, grading_signals: 9, scoring_failed: 1 } };
  assert.ok(parseCoachFunnelCohort(input));
  assert.equal(parseCoachFunnelCohort({
    ...input,
    simulatedExclusions: { ...input.simulatedExclusions, scoring_failed: 0 },
  }), null);
});

test("preserves distinct signed cohort remainders even when they cancel", () => {
  const record = parseCoachFunnelRecord({
    requestId: "fixture-1",
    cohorts: [{ ...fixture(), simulated: 22 }, { ...fixture(), sport: "nhl", simulated: 20 }],
  });
  assert.deepEqual(record?.cohorts.map(row => row.remainder), [1, -1]);
  assert.equal(record?.remainder, 0);
  assert.equal(record?.reconciled, false);
});

test("accepts reconciled records and rejects duplicate cohorts", () => {
  assert.equal(parseCoachFunnelRecord({ requestId: "fixture-2", cohorts: [fixture()] })?.reconciled, true);
  assert.equal(parseCoachFunnelRecord({ requestId: "fixture-3", cohorts: [fixture(), fixture()] }), null);
});

test("calibration holds and grade-floor rejections are separate exclusion reasons", () => {
  const row = parseCoachFunnelCohort({
    ...fixture(), simulated: 5, simulatedExclusions: { calibration_hold: 1, grade_floor: 1 },
  });
  assert.deepEqual(row?.simulatedExclusions, { calibration_hold: 1, grade_floor: 1 });
});
