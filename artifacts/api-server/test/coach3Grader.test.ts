import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
// @ts-expect-error plain mjs build helper
import { buildCoach3Grader } from "../build-coach3-grader.mjs";
import { loadCoach3Grader } from "../src/coach3/graderLoader.ts";

const entry = (over: Record<string, unknown> = {}) => ({
  sport: "nba", eventId: "ev1", athleteId: "a1", game: "Away @ Home", player: "Fixture Player",
  marketKey: "player_points", marketLabel: "Points", side: "Over", line: 20.5, odds: -110,
  sportsbook: "Book A", edge: 3, ...over,
});

test("the bundled grader loads and carries the mobile floors", async () => {
  const file = await buildCoach3Grader(path.join(mkdtempSync(path.join(tmpdir(), "c3g-")), "coach3Grader.mjs"));
  const g = await loadCoach3Grader(file);
  assert.ok(g, "grader bundle loads");
  assert.equal(g!.COACH3_GRADER_FLOORS.minConfidence, 52);
  assert.equal(g!.COACH3_GRADER_FLOORS.minGrade, "C+");
});

test("a rung with no exact-market evidence is rejected, never qualified", async () => {
  const file = await buildCoach3Grader(path.join(mkdtempSync(path.join(tmpdir(), "c3g-")), "coach3Grader.mjs"));
  const g = (await loadCoach3Grader(file))!;
  const out = g.gradePropBatch({ legs: [
    { entry: entry(), sim: { hitProbability: 0.62, simulations: 500 } },
    { entry: entry({ line: 22.5 }), sim: { hitProbability: null, simulations: 0, nullReason: "no_history" } },
  ] });
  assert.equal(out.length, 2);
  for (const r of out) assert.equal(r.status, "rejected");
  assert.notEqual(out[0]!.reason, "ok");
});

test("a rung with 10k exact-market evidence is graded by the mobile rules", async () => {
  const file = await buildCoach3Grader(path.join(mkdtempSync(path.join(tmpdir(), "c3g-")), "coach3Grader.mjs"));
  const g = (await loadCoach3Grader(file))!;
  const [r] = g.gradePropBatch({ legs: [{ entry: entry(), sim: { hitProbability: 0.66, simulations: 10000 } }] });
  assert.ok(r);
  assert.equal(r!.simHit != null, true);
  assert.ok(["qualified", "rejected"].includes(r!.status));
  console.log("graded", JSON.stringify({ s: r!.status, why: r!.reason, grade: r!.grade, conf: r!.confidencePct, edge: r!.edgePct, hit: r!.simHit }));
});

test("a missing bundle means no grader, not a crash", async () => {
  assert.equal(await loadCoach3Grader("/nonexistent/coach3Grader.mjs"), null);
});
