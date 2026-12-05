import assert from "node:assert/strict";
import test from "node:test";
import { bindCoachTimedOddsBoard, matchCoachTimedEvent } from "./coachTeamIdResolve.ts";

const odds = {
  sport: "ncaab",
  homeTeam: "Duke Blue Devils",
  awayTeam: "Wake Forest Demon Deacons",
  startTime: "2026-12-05T20:00:00-06:00",
};
const correct = { ...odds, eventId: "night", startTime: "2026-12-06T02:00:00Z" };
const toleranceMs = 30 * 60 * 1000;

test("excludes two distinct ESPN games within tolerance even across UTC midnight", () => {
  const nearby = { ...correct, eventId: "nearby", startTime: "2026-12-06T02:15:00Z" };
  assert.deepEqual(matchCoachTimedEvent(odds, [correct, nearby], toleranceMs), { reason: "ambiguous" });
});

test("binds the overnight game when the other meeting is outside tolerance", () => {
  const earlier = { ...correct, eventId: "day", startTime: "2026-12-05T20:00:00Z" };
  assert.deepEqual(matchCoachTimedEvent(odds, [earlier, correct], toleranceMs), { event: correct });
});

test("reports signed minute offsets for out-of-window meetings", () => {
  const early = { ...correct, eventId: "early", startTime: "2026-12-06T01:15:00Z" };
  const late = { ...correct, eventId: "late", startTime: "2026-12-06T02:45:00Z" };
  assert.deepEqual(matchCoachTimedEvent(odds, [early, late], toleranceMs), {
    reason: "start_time_outside_tolerance",
    offsetsMinutes: [-45, 45],
  });
});

test("keeps odds and prices separate for same-team meetings on one slate", () => {
  const day = { ...correct, eventId: "day", startTime: "2026-12-05T20:00:00Z" };
  const earlyOdds = { ...odds, id: "book-day", commenceTime: day.startTime, price: -110 };
  const lateOdds = { ...odds, id: "book-night", commenceTime: correct.startTime, price: 145 };
  const result = bindCoachTimedOddsBoard([earlyOdds, lateOdds], [correct, day], toleranceMs);
  assert.deepEqual([...result.byEventId], [
    ["day", { event: day, odds: [earlyOdds] }],
    ["night", { event: correct, odds: [lateOdds] }],
  ]);
  assert.deepEqual(result.rejected, []);
});

test("never stages an ambiguous or an unbound odds row", () => {
  const sameTeams = { ...correct, eventId: "nearby", startTime: "2026-12-06T02:10:00Z" };
  const ambiguous = { ...odds, id: "ambiguous", commenceTime: odds.startTime };
  const unbound = { ...ambiguous, id: "unbound", commenceTime: "2026-12-07T02:00:00Z" };
  const result = bindCoachTimedOddsBoard([ambiguous, unbound], [correct, sameTeams], toleranceMs);
  assert.equal(result.byEventId.size, 0);
  assert.deepEqual(result.rejected.map(row => row.result.reason), [
    "ambiguous", "start_time_outside_tolerance",
  ]);
});
