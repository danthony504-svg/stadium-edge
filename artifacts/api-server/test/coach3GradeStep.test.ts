import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
// @ts-expect-error plain mjs build helper
import { buildCoach3Grader } from "../build-coach3-grader.mjs";
import { loadCoach3Grader, type Coach3Grader, type Coach3GradeRequest } from "../src/coach3/graderLoader.ts";
import { MAX_GRADE_AGE_MS, runGradeTick } from "../src/coach3/gradeStep.ts";
import type { InputDeps } from "../src/coach3/graderInputs.ts";
import { QuoteStore, type EventMeta } from "../src/coach3/quoteStore.ts";
import { SimPool, rungKey } from "../src/coach3/simPool.ts";

const NOW = Date.parse("2026-12-08T20:00:00Z");
const meta = (gameId = "g1", mins = 300): EventMeta => ({ sport: "nba", gameId, home: "Home Team", away: "Away Team",
  startsAt: new Date(NOW + mins * 60_000).toISOString(), homeTeamId: "10", awayTeamId: "20", homeAbbr: "HOM", awayAbbr: "AWY" });
const row = (over: Record<string, unknown> = {}) => ({ player: "Fixture Player", athleteId: "a1", market: "player_points", line: 20.5,
  overPrice: -110, underPrice: -110, overBook: "A", underBook: "A", alt: false, playerTeamId: "10", position: "G", eventId: "ev1",
  overSourceUpdatedAt: new Date(NOW).toISOString(), underSourceUpdatedAt: new Date(NOW).toISOString(), ...over });

function setup(rows = [row(), row({ line: 22.5 })], m = meta()) {
  const store = new QuoteStore(); store.ingest(m, rows, NOW);
  const pool = new SimPool();
  return { store, pool, m };
}
const simulate = (store: QuoteStore, pool: SimPool, m: EventMeta, at = NOW, sims = 10000, only?: (q: { line: number }) => boolean) => {
  for (const q of store.quotes(m.sport, m.gameId)) {
    if (only && !only(q)) continue;
    pool.set({ sport: q.sport, gameId: q.gameId, player: q.player, athleteId: q.athleteId, marketKey: q.marketKey, side: q.side, line: q.line,
      simulatedPrice: q.price, simulatedAt: at, hitProbability: 0.64, simulations: sims, raw: {} });
  }
};
const fakeGrader = (log: Coach3GradeRequest[] = []): Coach3Grader => ({
  COACH3_GRADER_FLOORS: { pipelineVersion: "t", minConfidence: 52, minGrade: "C+" },
  gradePropBatch: req => { log.push(req); return req.legs.map((l, index) => ({ index, status: l.rung.line > 21 ? "rejected" : "qualified",
    reason: l.rung.line > 21 ? "confidence_floor" : "ok", grade: "B", confidencePct: 60, edgePct: 5, simHit: l.sim.hitProbability, composite: 6.5, pick: null })); },
});
const inputs: InputDeps = { loadHistory: async () => null, loadDefense: async () => null };
const tick = (store: QuoteStore, pool: SimPool, g: Coach3Grader | null, now = NOW) =>
  runGradeTick({ store, pool, now: () => now, maxEvents: 2, getGrader: async () => g, inputs });

test("every simulated rung gets a verdict with its reason, and unsimulated rungs stay untouched", async () => {
  const { store, pool, m } = setup();
  simulate(store, pool, m, NOW, 10000, q => q.line < 21);
  const r = await tick(store, pool, fakeGrader());
  assert.equal(r.rungsGraded, 2);
  assert.equal(r.qualified, 2);
  const s = pool.stats(NOW);
  assert.equal(s.rungs, 2);
  assert.equal(s.graded.graded, 2);
  const unsim = store.quotes("nba", "g1").find(q => q.line === 22.5)!;
  assert.equal(pool.get(rungKey(unsim)), undefined);
});

test("rejections keep the named reason and show up in the aggregate", async () => {
  const { store, pool, m } = setup();
  simulate(store, pool, m);
  await tick(store, pool, fakeGrader());
  const s = pool.stats(NOW).graded;
  assert.deepEqual([s.qualified, s.rejected], [2, 2]);
  assert.deepEqual(s.byReason, { ok: 2, confidence_floor: 2 });
  assert.deepEqual(s.bySport, { nba: { qualified: 2, rejected: 2 } });
});

test("nothing is regraded until the price moves, the sim is redone, or the grade ages out", async () => {
  const { store, pool, m } = setup();
  simulate(store, pool, m);
  const log: Coach3GradeRequest[] = [];
  const g = fakeGrader(log);
  await tick(store, pool, g);
  assert.equal((await tick(store, pool, g)).events, 0);
  assert.equal(log.length, 1);
  store.ingest(m, [row({ overPrice: -125 }), row({ line: 22.5 })], NOW + 60_000);
  const moved = await tick(store, pool, g, NOW + 60_000);
  assert.equal(moved.rungsGraded, 1);
  simulate(store, pool, m, NOW + 120_000);
  assert.equal((await tick(store, pool, g, NOW + 120_000)).rungsGraded, 4);
  assert.equal((await tick(store, pool, g, NOW + 120_000 + MAX_GRADE_AGE_MS + 1)).rungsGraded, 4);
});

test("a grade for an older simulation is refused", () => {
  const { store, pool, m } = setup();
  simulate(store, pool, m, NOW);
  const q = store.quotes("nba", "g1")[0]!;
  simulate(store, pool, m, NOW + 5_000);
  const ok = pool.setGrade(rungKey(q), { status: "qualified", reason: "ok", grade: "A", confidencePct: 90, edgePct: 9, simHit: 0.7, composite: 8,
    gradedAt: NOW, gradedPrice: q.price, simulatedAt: NOW });
  assert.equal(ok, false);
  assert.equal(pool.get(rungKey(q))!.graded, undefined);
});

test("without the grader bundle nothing is graded and the tick says so", async () => {
  const { store, pool, m } = setup();
  simulate(store, pool, m);
  const r = await tick(store, pool, null);
  assert.equal(r.graderUnavailable, true);
  assert.equal(pool.stats(NOW).graded.graded, 0);
  assert.equal(pool.stats(NOW).graded.ungraded, 4);
});

test("one failing event does not stop the next, and games that started are skipped", async () => {
  const a = setup(); const store = a.store; const pool = a.pool;
  const m2 = meta("g2", 400); store.ingest(m2, [row()], NOW);
  const m3 = meta("g3", -10); store.ingest(m3, [row()], NOW);
  for (const m of [a.m, m2, m3]) simulate(store, pool, m);
  let calls = 0;
  const g: Coach3Grader = { ...fakeGrader(), gradePropBatch: req => { if (calls++ === 0) throw new Error("boom"); return fakeGrader().gradePropBatch(req); } };
  const r = await tick(store, pool, g);
  assert.equal(r.failed, 1);
  assert.equal(r.events, 2);
  assert.equal(pool.forEvent("nba", "g3").every(e => !e.graded), true);
  assert.equal(pool.forEvent("nba", "g2").every(e => !!e.graded), true);
});

test("the real bundled grader grades pool rungs through the tick", async () => {
  const file = await buildCoach3Grader(path.join(mkdtempSync(path.join(tmpdir(), "c3gs-")), "coach3Grader.mjs"));
  const g = (await loadCoach3Grader(file))!;
  const { store, pool, m } = setup([row()]);
  simulate(store, pool, m);
  const r = await tick(store, pool, g);
  assert.equal(r.rungsGraded, 2);
  for (const e of pool.forEvent("nba", "g1")) {
    assert.equal(e.graded!.status, "rejected");
    assert.equal(e.graded!.reason, "opponent_evidence_missing");
  }
  simulate(store, pool, m, NOW, 1000);
  await tick(store, pool, g, NOW + 1000);
  for (const e of pool.forEvent("nba", "g1")) assert.equal(e.graded!.status, "rejected");
});
