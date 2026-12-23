import test from "node:test";
import assert from "node:assert/strict";
import { opponentEvidenceDiagnostic } from "./coachOpponentEvidenceDiagnostic.ts";
import type { FootballOppDefenseSlice } from "./footballRushDefense.ts";

const row = { market: "player_shots", perGame: 9, sampleSize: 2, firstGame: "2026-10-10",
  lastGame: "2026-10-14", scope: "team_allowed" as const, source: "espn" };
const pack = (rows: typeof row[]) => ({ opponentMarkets: rows } as FootballOppDefenseSlice);
const base = { sport: "soccer", market: "player_shots_alternate", opponentTeamId: "12", pending: false, pack: null };

for (const [reason, overrides, packState, rowLookup, sample] of [
  ["mapping_failed", { opponentTeamId: null }, "missing", "not_checked", null],
  ["pack_pending", { pending: true }, "pending", "not_checked", null],
  ["pack_missing", {}, "missing", "not_checked", null],
  ["row_missing", { pack: pack([{ ...row, market: "player_shots_on_target" }]) }, "loaded", "missing", null],
  ["row_thin", { pack: pack([row]) }, "loaded", "thin", 2],
] as const) {
  test(`distinguishes ${reason} at the evidence gate`, () => {
    const result = opponentEvidenceDiagnostic({ ...base, ...overrides });
    assert.equal(result.reason, reason);
    assert.equal(result.packState, packState);
    assert.equal(result.rowLookup, rowLookup);
    assert.equal(result.sampleCount, sample);
    assert.equal(result.allowanceKey, "player_shots");
    assert.equal(result.requiredMinimum, 3);
  });
}

test("reports the qualified sample and does not use an earlier thin row", () => {
  const result = opponentEvidenceDiagnostic({ ...base, pack: pack([row, { ...row, sampleSize: 5 }]), passed: true });
  assert.equal(result.rowLookup, "usable");
  assert.equal(result.sampleCount, 5);
});

test("an in-flight defense fetch stays pending at the deadline and keeps thin rows out of scoring", async () => {
  const { allowanceRowsForAudit, loadFootballOppRushDefense, opponentPackPending, oppDefensePackForOpponent } =
    await import("./footballOppDefenseContext.ts");
  const { clearCoachContextCache } = await import("./coachContextCache.ts");
  const previousFetch = globalThis.fetch;
  const controller = new AbortController();
  const game = { sport: "soccer", homeTeamId: "12", homeTeam: "Lille" } as
    Parameters<typeof loadFootballOppRushDefense>[0]["espnGames"][number];
  const deadlineFallback = {};
  let release!: () => void;
  let started!: () => void;
  const notified = new Promise<void>(resolve => { started = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  globalThis.fetch = async () => {
    started();
    await barrier;
    return Response.json({ sport: "soccer", teamId: "12", opponentMarkets: [row] });
  };
  clearCoachContextCache();
  try {
    const pending = loadFootballOppRushDefense({ espnGames: [game], signal: controller.signal, deadlineFallback });
    await notified;
    controller.abort();
    assert.equal(opponentPackPending(await pending, "soccer", "12"), true);
    assert.equal(opponentPackPending(deadlineFallback, "soccer", "12"), true);
    release();
    const loaded = await loadFootballOppRushDefense({ espnGames: [game] });
    assert.equal(opponentPackPending(loaded, "soccer", "12"), false);
    assert.equal(oppDefensePackForOpponent({ map: loaded, sport: "soccer", opponentTeamId: "12" }), null);
    const diagnostic = opponentEvidenceDiagnostic({ ...base, pack: allowanceRowsForAudit(loaded, "soccer", "12") });
    assert.equal(diagnostic.reason, "row_thin");
    assert.equal(diagnostic.sampleCount, 2);
  } finally {
    release();
    globalThis.fetch = previousFetch;
    clearCoachContextCache();
  }
});

test("a headline pack can be loaded while its allowance is still warming on the API", () => {
  const diagnostic = opponentEvidenceDiagnostic({ ...base, pack: { pointsAgainst: 2 }, pending: true });
  assert.equal(diagnostic.reason, "pack_pending");
  assert.equal(diagnostic.rowLookup, "not_checked");
});


test("wrong-team and wrong-sport defense responses cannot reach the candidate evidence map", async () => {
  const { allowanceRowsForAudit, loadFootballOppRushDefense } = await import("./footballOppDefenseContext.ts");
  const { clearCoachContextCache } = await import("./coachContextCache.ts");
  const previousFetch = globalThis.fetch;
  const game = { sport: "soccer", homeTeamId: "12", homeTeam: "Lille" } as
    Parameters<typeof loadFootballOppRushDefense>[0]["espnGames"][number];
  try {
    for (const supplied of [{sport: "soccer", teamId: "99"}, {sport: "nba", teamId: "12"}]) {
      clearCoachContextCache();
      globalThis.fetch = async () => Response.json({ ...supplied, opponentMarkets: [{...row, sampleSize: 8}] });
      const result = await loadFootballOppRushDefense({ espnGames: [game] });
      assert.equal(allowanceRowsForAudit(result, "soccer", "12"), null);
    }
  } finally {
    globalThis.fetch = previousFetch;
    clearCoachContextCache();
  }
});
