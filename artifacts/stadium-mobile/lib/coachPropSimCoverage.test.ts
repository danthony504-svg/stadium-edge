import { createCoachQuoteLedger, finalizeCoachQuoteFunnel } from "./coach/quoteLedger.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { distinctPropSimSeeds, postedPropCoverageForBatch, rankPropDrawRepresentatives, spreadCoachPropSeeds } from "./coachPropSimCoverage.ts";
import { buildFootballPropsOnlyTicket } from "./coachFootballPropsOnlyTicket.ts";
import { propsOnlySimLookupKey } from "./coachFootballPropsOnlyGrade.ts";
import { propProvenanceAllowsSeating } from "./coachPropProbabilityProvenance.ts";
import { selectFootballPropsOnlyFromPicks } from "./coachFootballPropsOnly.ts";
import { buildTopLegsFromFullBoardScan } from "./boardMarketScanner.ts";
import { createCoachPropAudit } from "./coachPropAudit.ts";

function pick(patch: Record<string, unknown> = {}) {
  return { isProp: true, sport: "nfl", eventId: "event", athleteId: "id", player: "Receiver",
    propMarketKey: "player_reception_yds", propLine: 20.5, propSide: "Over", odds: -110,
    game: "Washington Commanders @ San Francisco 49ers", market: "Rec Yds", pick: "Receiver Over 20.5", ...patch } as never;
}

test("one seed covers posted sides/alts while sport, event, athlete, stat and period stay separate", () => {
  const seed = pick();
  const alt = pick({ propLine: 40.5, propSide: "Under" });
  const foreign = [pick({ eventId: "other" }), pick({ athleteId: "other" }),
    pick({ sport: "ncaaf" }), pick({ propMarketKey: "player_rush_yds" }),
    pick({ propMarketKey: "player_reception_yds_h1" })];
  assert.equal(distinctPropSimSeeds([seed, alt, ...foreign]).length, 6);
  const covered = postedPropCoverageForBatch([seed, alt, ...foreign], [seed]);
  assert.ok(covered.has(propsOnlySimLookupKey(alt)!));
  // Same legacy response key across different event/athlete/sport is ambiguous.
  assert.equal(covered.has(propsOnlySimLookupKey(seed)!), false);
  assert.equal(postedPropCoverageForBatch([pick({ eventId: undefined })], [seed]).size, 0);
});

test("the unchanged seed cap covers more distinct players instead of repeated thresholds", () => {
  const rows = Array.from({ length: 20 }, (_, athlete) =>
    Array.from({ length: 12 }, (_, rung) => pick({ player: `P${athlete}`, athleteId: `id${athlete}`, propLine: rung + 0.5 }))
  ).flat();
  const seeds = selectFootballPropsOnlyFromPicks(rows, 5, rows);
  assert.equal(new Set(seeds.map(p => p.athleteId)).size, 20);
  assert.equal(seeds.length, 20);
});

test("ten rungs occupy one ranked draw slot and leave room for other players", () => {
  const rows = [
    ...Array.from({ length: 10 }, (_, rung) => ({ pick: pick({ propLine: rung + 0.5 }), rank: 100 + rung })),
    { pick: pick({ athleteId: "other-1" }), rank: 21 },
    { pick: pick({ athleteId: "other-2" }), rank: 20 },
  ];
  const ranked = rankPropDrawRepresentatives(rows, row => row.pick, (a, b) => b.rank - a.rank);
  assert.deepEqual(ranked.map(row => row.rank), [109, 21, 20]);
  assert.equal(rows.length, 12, "all quote rungs remain available for exact-line scoring");
});

test("shared-draw coverage qualifies every posted rung before ladder seating without extra requests", async t => {
  const oldFetch = globalThis.fetch;
  let calls = 0;
  let scanningFullBoard = false;
  const game = "Washington Commanders @ San Francisco 49ers";
  const pool = Array.from({ length: 12 }, (_, i) => [20.5, 80.5].flatMap(line =>
    (["Over", "Under"] as const).map(side => ({ sport: "nfl", eventId: "event", athleteId: `id${i}`,
      playerTeamId: "28", teamAbbr: "WSH", game, marketLabel: "Rec Yds", marketKey: "player_reception_yds",
      player: `Receiver ${i}`, line, side, odds: line === 80.5 ? 500 : -110, alt: line === 80.5 }))
  )).flat();
  const playerHistory = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Receiver ${i}#id${i}`, {
    labels: ["receivingYards"], recent: Array.from({ length: 10 }, (_, j) => ({
      date: new Date(Date.now() - (j + 1) * 86400000).toISOString(), stats: { receivingYards: String(60 + j) },
    })),
  }]));
  globalThis.fetch = async (input, init) => {
    if (!String(input).includes("simulate/props")) return Response.json({});
    calls++;
    const body = JSON.parse(String(init?.body));
    if (!scanningFullBoard) assert.ok(body.props.length <= 8);
    return new Response(JSON.stringify({ props: body.props.map((p: Record<string, unknown>) => ({
      player: p.player, market: p.market, key: `${p.player}|${p.market}|${p.line}|${p.side}`,
      line: p.line, side: p.side, simulations: 10000, sampleGames: 10, hitProbability: 0.66,
      lineHitRatesBySide: { Over: { "20.5": 0.66, "80.5": 0.65, "999.5": 0.99 },
        Under: { "20.5": 0.34, "80.5": scanningFullBoard ? 0 : 0.35 } },
    })) }), { headers: { "content-type": "application/json" } });
  };
  const espnGames = [{ sport: "nfl", homeTeam: "San Francisco 49ers", awayTeam: "Washington Commanders", homeTeamId: "25", awayTeamId: "28", homeAbbr: "SF", awayAbbr: "WSH" }] as never;
  const oppRushDefense = { "nfl#25": { opponentMarkets: [{ market: "player_reception_yds", perGame: 220, sampleSize: 8, firstGame: new Date(Date.now() - 8 * 86400000).toISOString(), lastGame: new Date(Date.now() - 86400000).toISOString(), scope: "team_allowed", source: "test observed completed boxes" }] } } as never;
  try {
    const result = await buildFootballPropsOnlyTicket({ target: 5, pool, realOdds: [], teamIdMap: new Map(),
      playerHistory: playerHistory as never,
      espnGames, oppRushDefense,
      allowedSports: ["nfl"], askText: "5 leg receiving yards", signal: AbortSignal.timeout(5000) });
    assert.equal(result.perf?.candidatesSelected, 12);
    assert.equal(result.propSimEvaluated, 48);
    assert.equal(calls, 2); // old 40-side sample required five 8-side batches
    assert.equal(result.picks.length, 5);
    const callsBeforeMissingEvidence = calls;
    const missingEvidence = await buildFootballPropsOnlyTicket({ target: 5, pool, realOdds: [], teamIdMap: new Map(),
      playerHistory: playerHistory as never, allowedSports: ["nfl"], askText: "5 leg receiving yards", signal: AbortSignal.timeout(5000) });
    assert.equal(missingEvidence.picks.length, 0, "shared draws must not bypass missing opponent evidence");
    assert.equal(calls, callsBeforeMissingEvidence, "missing evidence must skip history and simulation requests");
    assert.match(missingEvidence.note, /required opponent evidence is unavailable/);
    for (const p of result.picks) {
      assert.equal(p.propLine, 20.5); // higher-EV 80.5 fails genuine confidence
      assert.ok((p.finalAiScore?.confidencePct ?? 0) >= 52);
      assert.ok(propProvenanceAllowsSeating(p.finalAiScore?.propProbabilityProvenance, p));
    }
    const audit = createCoachPropAudit("shared-draw-full-scan");
    const completed = new Map<string, Set<number>>();
    const screenedQuotes = new Set<string>();
    const simulatedQuotes = new Set<string>();
    const simulatedIds = new Set<string>();
    const idsByQuote = new Map<string, string>();
    const quoteLedger = createCoachQuoteLedger("shared-draw-full-scan");
    const failedScoring = new Set<string>();
    const observedExclusions = new Map<string, string>();
    const quoteKey = (athleteId: string | null | undefined, line: number | null | undefined, side: string | null | undefined) =>
      `${athleteId}|${line}|${side}`;
    const observe = audit.observe;
    audit.observe = (p, stage, reason, detail) => {
      const key = quoteKey(p.athleteId, p.propLine, p.propSide);
      if (stage === "eligible" && reason === "screen_pass") screenedQuotes.add(key);
      if (stage === "simulation" && reason === "simulation_completed" && p.athleteId && p.propLine != null) {
        simulatedQuotes.add(key);
        assert.ok(p.coachQuoteId);
        simulatedIds.add(p.coachQuoteId);
        idsByQuote.set(key, p.coachQuoteId);
        const lines = completed.get(p.athleteId) ?? new Set<number>();
        lines.add(p.propLine);
        completed.set(p.athleteId, lines);
      }
      if (reason === "scoring_failed") failedScoring.add(key);
      if (stage === "scope_excluded" || stage === "delivery_blocked" ||
          (stage === "grading" && reason !== "graded" && reason !== "qualified_for_staging")) {
        observedExclusions.set(key, reason);
      }
      observe(p, stage, reason, detail);
    };
    const beforeScan = calls;
    scanningFullBoard = true;
    const register = quoteLedger.beginIngestion();
    const scanPool = [...pool, { ...pool[0]!, sport: "nba" }].map(row => ({ ...row,
        coachQuoteId: register(JSON.stringify([row.sport, row.athleteId, row.line, row.side]), {
          sport: row.sport!, marketType: row.marketKey!, lineKind: row.alt ? "alternate" : "main",
        }),
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        sportsbook: "Fixture Book",
    }));
    const runScan = () => buildTopLegsFromFullBoardScan({
      target: 5, oddsGames: [], propPool: scanPool, excludedSports: new Set(["nba"]), realOdds: [], gameMeta: [],
      teamIdMap: new Map([[game, { sport: "nfl", homeTeam: "San Francisco 49ers",
        awayTeam: "Washington Commanders", homeTeamId: "25", awayTeamId: "28" }]]),
      playerHistory: playerHistory as never, espnGames, oppRushDefense,
      quoteLedger, propAudit: audit, propsOnly: true, skipPropPoolExpand: true, exhaustPropBoard: true,
      signal: AbortSignal.timeout(5000),
    });
    const first = await runScan();
    const scan = await runScan();
    assert.deepEqual(scan.picks.map(pick => pick.coachQuoteId), first.picks.map(pick => pick.coachQuoteId));
    assert.ok(calls > beforeScan, "full scanner dispatched mocked simulation");
    assert.ok([...completed.values()].some(lines => lines.has(20.5) && lines.has(80.5)),
      "full scanner reports both covered quote rungs");
    assert.ok([...failedScoring].some(key => key.endsWith("|80.5|Under")),
      "full scanner records a named exclusion when a simulated continuous quote cannot be graded");
    assert.ok(scan.picks.length > 0, "full scanner seats a qualified quote");
    const pickKey = (p: (typeof scan.picks)[number]) => quoteKey(p.athleteId, p.propLine, p.propSide);
    const seated = new Set(scan.picks.map(pickKey));
    const qualified = new Set(scan.qualifiedCandidates?.map(pickKey) ?? []);
    const dispositions = pool.map(row => {
      const key = quoteKey(row.athleteId, row.line, row.side);
      const disposition = seated.has(key) ? "seated"
        : qualified.has(key) ? "qualified_not_seated"
        : quoteLedger.proposedDisposition(idsByQuote.get(key) ?? "") ?? observedExclusions.get(key) ?? "unaccounted";
      return { quote: key, disposition };
    });
    const totals: Record<string, number> = {};
    for (const { disposition } of dispositions) totals[disposition] = (totals[disposition] ?? 0) + 1;
    assert.equal([...simulatedIds].filter(id => quoteLedger.proposedDisposition(id) === "duplicate_market_ladder").length, 24);
    const record = finalizeCoachQuoteFunnel(quoteLedger, scan.picks);
    const terminalRows = quoteLedger.terminalRows();
    assert.deepEqual(record.unsettledQuotes, []);
    assert.equal(terminalRows.length, pool.length + 1);
    assert.equal(terminalRows.at(-1)?.disposition, "out_of_scope_sport");
    for (const cohort of record.cohorts) {
      assert.equal(cohort.simulated, cohort.qualified + Object.values(cohort.simulatedExclusions)
        .reduce((total, count) => total + count, 0));
    }
    t.diagnostic(`persistable_funnel ${JSON.stringify({ record, terminalRows })}`);
    const counts = record.cohorts.find(cohort => cohort.sport === "nfl");
    assert.equal(counts?.simulationDraws, 12);
    assert.equal(counts?.distinctPlayerMarketSideGroups, 24);
    t.diagnostic(`funnel_fixture ${JSON.stringify({ dispositions, totals })}`);
    assert.equal(totals.unaccounted ?? 0, 0, "every fixture quote has an observed outcome");
    assert.equal(Object.values(totals).reduce((sum, count) => sum + count, 0), pool.length);
    assert.equal(screenedQuotes.size, pool.length);
    assert.equal(simulatedQuotes.size, pool.length);
    assert.equal(simulatedIds.size, pool.length);
    for (const id of simulatedIds) assert.equal(quoteLedger.gateOutcome(id, "simulation"), "completed");
    assert.equal([...simulatedIds].filter(id => quoteLedger.gateOutcome(id, "scoring") === "scoring_failed").length, 12);
    assert.equal(quoteLedger.size, pool.length + 1, "scope-filtered quote is registered before filtering");
    assert.ok(scan.picks.every(pick => pick.coachQuoteId && simulatedIds.has(pick.coachQuoteId)));
    assert.deepEqual(totals, { seated: 5, duplicate_market_ladder: 24, scoring_failed: 12, qualified_not_seated: 7 });
    assert.equal(simulatedQuotes.size, totals.seated! + totals.qualified_not_seated! +
      totals.duplicate_market_ladder! + totals.scoring_failed!, "simulation has zero remainder");
    t.diagnostic(JSON.stringify({ postedQuotes: pool.length, simulatedPlayers: completed.size,
      simulationRequests: calls - beforeScan, scoringFailedQuotes: failedScoring.size, finalLegs: scan.picks.length }));
  } finally { globalThis.fetch = oldFetch; }
});

test("direct/recovery scorer builder rejects passing TD and No sides before any network work", async () => {
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async () => { throw new Error("out-of-scope picks must never fetch"); };
  try {
    const base={sport:"nfl",eventId:"event",athleteId:"id",playerTeamId:"25",teamAbbr:"SF",game:"Washington Commanders @ San Francisco 49ers",player:"QB",line:0.5,odds:-110,alt:false};
    const pool=[{...base,marketLabel:"Pass TDs",marketKey:"player_pass_tds",side:"Over" as const},{...base,marketLabel:"Anytime TD",marketKey:"player_anytime_td",side:"Under" as const}];
    const result=await buildFootballPropsOnlyTicket({target:5,pool,realOdds:[],teamIdMap:new Map(),allowedSports:["nfl"],askText:"5 leg touchdown",recoveryFill:true,signal:AbortSignal.timeout(1000)});
    assert.equal(result.picks.length,0);
    assert.equal(result.perf?.candidatesSelected,0);
  } finally { globalThis.fetch=oldFetch; }
});

test("scan budget reaches fresh athletes before fallback markets and never exceeds three per athlete", () => {
  const first = pick();
  const second = pick({ propMarketKey: "player_rush_yds" });
  const third = pick({ propMarketKey: "player_receptions" });
  const fourth = pick({ propMarketKey: "player_targets" });
  const fresh = pick({ athleteId: "fresh" });
  const duplicateRung = pick({ propLine: 22.5 });
  assert.deepEqual(spreadCoachPropSeeds([first, second, duplicateRung], [third, fourth, fresh], 10),
    [first, fresh, second, third]);
  assert.deepEqual(spreadCoachPropSeeds([first, second], [fresh], 2), [first, fresh]);
});
