import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
// @ts-expect-error plain mjs build helper
import { buildCoach3Grader } from "../build-coach3-grader.mjs";
import { loadCoach3Grader } from "../src/coach3/graderLoader.ts";
import { buildGradeRequest, gradeEventLegs, historySlice, opponentTeamId, type InputDeps } from "../src/coach3/graderInputs.ts";
import { QuoteStore, type EventMeta } from "../src/coach3/quoteStore.ts";

const NOW = Date.parse("2026-12-08T20:00:00Z");
const meta: EventMeta = { sport: "nba", gameId: "g1", home: "Home Team", away: "Away Team", startsAt: "2026-12-09T01:00:00Z",
  homeTeamId: "10", awayTeamId: "20", homeAbbr: "HOM", awayAbbr: "AWY" };
const row = (over: Record<string, unknown> = {}) => ({ player: "Fixture Player", athleteId: "a1", market: "player_points", line: 20.5,
  overPrice: -110, underPrice: -110, overBook: "A", underBook: "A", alt: false, playerTeamId: "10", position: "G",
  evSide: "Over", edge: 3.2, overSpread: 1.5, underSpread: 0.5,
  overSourceUpdatedAt: new Date(NOW).toISOString(), underSourceUpdatedAt: new Date(NOW).toISOString(), eventId: "ev1", ...over });

const games = Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(20 - i).padStart(2, "0")}`, opponentName: "X", stats: { PTS: 24 + (i % 3), MIN: 33 } }));
const history = { labels: ["PTS", "MIN"], recent: games, vsOpponent: games.slice(0, 3), minutesTrend: { l5: 33, l10: 33, season: 33, direction: "steady" } };
const defense = { sport: "nba", teamId: "20", teamName: "Away Team", avgPointsAgainst: 112, avgPointsFor: 114, pointDifferential: 2, defensive: {}, offensive: {},
  opponentMarkets: [{ market: "player_points", perGame: 108.4, sampleSize: 10, firstGame: "2026-11-01", lastGame: "2026-12-06", scope: "team_allowed", source: "box_scores", games: [] }] };

const deps = (over: Partial<InputDeps> = {}): InputDeps => ({
  loadHistory: async () => history, loadDefense: async (_s, teamId) => ({ ...defense, teamId }), ...over });

function legs() {
  const store = new QuoteStore();
  store.ingest(meta, [row()], NOW);
  const q = store.quotes("nba", "g1").find(x => x.side === "Over")!;
  return [{ quote: q, sim: { hitProbability: 0.66, simulations: 10000, raw: {} } }];
}
const graderFile = () => buildCoach3Grader(path.join(mkdtempSync(path.join(tmpdir(), "c3gi-")), "coach3Grader.mjs"));

test("the store keeps scoring context from the props row and never invents it", () => {
  const store = new QuoteStore();
  store.ingest(meta, [row(), row({ player: "Bare Player", athleteId: "a2", playerTeamId: undefined, position: undefined, evSide: null, edge: null, overSpread: undefined })], NOW);
  const qs = store.quotes("nba", "g1");
  const over = qs.find(q => q.player === "Fixture Player" && q.side === "Over")!;
  const under = qs.find(q => q.player === "Fixture Player" && q.side === "Under")!;
  assert.deepEqual([over.playerTeamId, over.position, over.edge, over.bookSpread], ["10", "G", 3.2, 1.5]);
  assert.equal(under.edge, null);
  assert.equal(under.bookSpread, 0.5);
  const bare = qs.find(q => q.player === "Bare Player" && q.side === "Over")!;
  assert.deepEqual([bare.playerTeamId, bare.position, bare.edge, bare.bookSpread], [null, null, null, null]);
});

test("the opponent comes from the player's own team, or is unknown", () => {
  assert.equal(opponentTeamId(meta, "10"), "20");
  assert.equal(opponentTeamId(meta, "20"), "10");
  assert.equal(opponentTeamId(meta, "99"), undefined);
  assert.equal(opponentTeamId(meta, null), undefined);
});

test("history slices match the phone's shape and caps", () => {
  const s = historySlice("P", { ...history, recent: [...games, ...games], vsOpponent: [...games] });
  assert.equal(s.recent.length, 10);
  assert.equal(s.vsOpponent.length, 5);
  assert.equal(s.recent[0]!.opp, "X");
});

test("the request carries history keyed Player#athleteId and both teams' defense", async () => {
  const calls: Array<[string, string, string | undefined]> = [];
  const { request, stats } = await buildGradeRequest(meta, legs(), deps({ loadHistory: async (s, a, o) => { calls.push([s, a, o]); return history; } }));
  assert.deepEqual(calls, [["nba", "a1", "20"]]);
  assert.ok(request.playerHistory!["Fixture Player#a1"]);
  assert.equal(request.teamDefenses!.length, 2);
  assert.deepEqual(stats, { players: 1, historyLoaded: 1, teams: 2, defenseLoaded: 2 });
  assert.equal(request.legs[0]!.rung.playerTeamId, "10");
});

test("a failing source leaves that evidence out instead of failing the batch", async () => {
  const { request, stats } = await buildGradeRequest(meta, legs(), deps({ loadHistory: async () => { throw new Error("down"); }, loadDefense: async () => null }));
  assert.deepEqual(request.playerHistory, {});
  assert.deepEqual(request.teamDefenses, []);
  assert.deepEqual(stats, { players: 1, historyLoaded: 0, teams: 2, defenseLoaded: 0 });
});

test("without opponent evidence the real grader rejects with the named reason", async () => {
  const g = (await loadCoach3Grader(await graderFile()))!;
  const { results } = await gradeEventLegs(g, meta, legs(), deps({ loadDefense: async () => null }));
  assert.equal(results[0]!.status, "rejected");
  assert.equal(results[0]!.reason, "opponent_evidence_missing");
});

test("with history and opponent evidence the grader passes the opponent gate and scores from real inputs", async () => {
  const g = (await loadCoach3Grader(await graderFile()))!;
  const { results } = await gradeEventLegs(g, meta, legs(), deps());
  const r = results[0]!;
  assert.notEqual(r.reason, "opponent_evidence_missing");
  assert.notEqual(r.reason, "simulation_identity_or_evidence_invalid");
  assert.equal(r.simHit, 0.66);
  console.log("graded with evidence", JSON.stringify({ status: r.status, reason: r.reason, grade: r.grade, conf: r.confidencePct, edge: r.edgePct }));
});

test("a quick-tier sim (1,000 draws) can never qualify", async () => {
  const g = (await loadCoach3Grader(await graderFile()))!;
  const l = legs(); l[0]!.sim.simulations = 1000;
  const { results } = await gradeEventLegs(g, meta, l, deps());
  assert.equal(results[0]!.status, "rejected");
});
