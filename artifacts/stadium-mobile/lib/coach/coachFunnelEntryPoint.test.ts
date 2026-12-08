import assert from "node:assert/strict";
import test from "node:test";
import { buildCoachParlay } from "./buildParlay.ts";
import { clearCoachContextCache } from "../coachContextCache.ts";
import { AUTO_FREE_COACH_ASK } from "../coachAutoFreePreview.ts";

for (const leaveUnsettled of [false, true]) {
  test(`Coach entry point submits ${leaveUnsettled ? "an unsettled quote" : "a reconciled fetch retry"}`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T16:00:00Z") });
    clearCoachContextCache();
    const previousDisable = process.env.CRASH_REPORTING_DISABLED;
    const previousOptIn = process.env.EXPO_PUBLIC_CRASH_REPORTING;
    process.env.EXPO_PUBLIC_CRASH_REPORTING = "1";
    t.after(() => {
      if (previousDisable === undefined) delete process.env.CRASH_REPORTING_DISABLED;
      else process.env.CRASH_REPORTING_DISABLED = previousDisable;
      if (previousOptIn === undefined) delete process.env.EXPO_PUBLIC_CRASH_REPORTING;
      else process.env.EXPO_PUBLIC_CRASH_REPORTING = previousOptIn;
    });
    const requestId = leaveUnsettled ? "coach-entry-unsettled" : "coach-entry-retry";
    const game = {
      id: "401-test", sport: "nfl", homeTeam: "San Francisco 49ers", awayTeam: "Washington Commanders",
      homeTeamId: "25", awayTeamId: "28", state: "pre", status: "pre", startsAt: "2026-12-07T19:00:00Z",
    };
    const nba = {
      id: "990102", sport: "nba", homeTeam: "Houston Rockets", awayTeam: "Phoenix Suns",
      homeTeamId: "10", awayTeamId: "21", state: "pre", status: "pre", startsAt: "2026-12-07T19:00:00Z",
    };
    const quote = { player: "Runner", market: "player_rush_yds", line: 45.5, overPrice: -110,
      overBook: "Fixture Book", athleteId: "runner", playerTeamId: leaveUnsettled ? "28" : "99" };
    let propsRequests = 0;
    const originalFetch = globalThis.fetch;
    let submit!: (payload: unknown) => void;
    const submitted = new Promise<unknown>(resolve => { submit = resolve; });
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "https://fixture.invalid");
      if (url.pathname.endsWith("/reliability/coach-funnel")) {
        const payload = JSON.parse(String(init?.body));
        const endpoint = process.env.COACH_FUNNEL_FIXTURE_ENDPOINT;
        if (endpoint) {
          const target = new URL(endpoint);
          assert.equal(target.hostname, "127.0.0.1");
          const response = await originalFetch(target, init);
          assert.equal(response.status, 202);
          submit(payload);
          return response;
        }
        submit(payload);
        return Response.json({ accepted: true }, { status: 202 });
      }
      const sport = url.searchParams.get("sport");
      if (url.pathname.endsWith("/sports/games")) return Response.json(sport === "nfl" ? [game] : sport === "nba" && !leaveUnsettled ? [nba] : []);
      if (url.pathname.endsWith("/sports/odds")) return Response.json(url.searchParams.get("sport") === "nfl" ? [
        { ...game, id: "odds-fixture", commenceTime: game.startsAt, markets: [] },
      ] : sport === "nba" && !leaveUnsettled ? [{
        ...nba, id: "odds-nba", commenceTime: nba.startsAt,
        markets: [{ key: "h2h", outcomes: [nba.homeTeam, nba.awayTeam].map(name => ({
          name, price: -110, bookSpread: 12, edge: 8, noVigFair: 0.60, sourceUpdatedAt: new Date().toISOString(),
        })) }, { key: "spreads", outcomes: [
          { name: nba.homeTeam, point: -3.5, price: -110 }, { name: nba.awayTeam, point: 3.5, price: -110 },
        ] }, { key: "totals", outcomes: [
          { name: "Over", point: 221.5, price: -110 }, { name: "Under", point: 221.5, price: -110 },
        ] }],
      }] : []);
      if (url.pathname.endsWith("/sports/simulate/game-outcome")) {
        const { coverQueries } = JSON.parse(String(init?.body));
        return Response.json({
          sport: "nba", simModel: "nba-score-v2", simulations: 10_000,
          homeWinProbability: 0.63, awayWinProbability: 0.37, tieProbability: 0,
          confidenceScore: 78, mostLikelyWinner: "home", mostLikelyWinnerPct: 0.63,
          coverHitRates: Object.fromEntries(coverQueries.map((q: { id: string; teamSide: string }) =>
            [q.id, q.teamSide === "home" ? 0.63 : 0.37])),
          outcomes: { homeScores: [115, 104], awayScores: [104, 115] },
        });
      }
      if (url.pathname.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
      if (url.pathname.endsWith("/sports/props")) {
        if (sport !== "nfl") return Response.json({ props: [], propsAvailability: "no_props_posted" });
        propsRequests++;
        if (propsRequests === 1) return new Response(null, { status: 503 });
        return Response.json({ props: [quote], propsAvailability: "loaded" });
      }
      return Response.json([]);
    });
    process.env.CRASH_REPORTING_DISABLED = "0";
    const result = await buildCoachParlay({
      requestedLegs: 2, askText: AUTO_FREE_COACH_ASK, signal: AbortSignal.timeout(10_000), reliabilityRequestId: requestId,
    });
    const record = await new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Coach did not submit a funnel")), 1500);
      void submitted.then(value => { clearTimeout(timeout); resolve(value); });
    }) as { requestId: string; cohorts: { quoteSidesReceivedByCoach: number; marketType: string }[]; delivery: { returnedLegs: number; seatedQuoteIds: string[]; missingDeliveredLegs: number[] }; unsettledQuotes: unknown[] };
    t.diagnostic(`coach_entry ${JSON.stringify({ record, propsRequests, legs: result.picks.length })}`);
    assert.equal(record.requestId, requestId);
    assert.equal(result.picks.length, leaveUnsettled ? 0 : 1);
    if (!leaveUnsettled) assert.match(result.picks[0]!.pick, /Rockets ML/);
    assert.ok(propsRequests >= 2, "the Coach props request retries a transient 503");
    assert.equal(record.cohorts.reduce((sum, row) => sum + row.quoteSidesReceivedByCoach, 0), leaveUnsettled ? 1 : 7);
    if (!leaveUnsettled) {
      for (const marketType of ["h2h", "spreads", "totals"]) {
        assert.equal(record.cohorts.find(row => row.marketType === marketType)?.quoteSidesReceivedByCoach, 2);
      }
      assert.deepEqual(record.delivery, {
        returnedLegs: 1, seatedQuoteIds: [result.picks[0]!.coachQuoteId], missingDeliveredLegs: [],
      });
      assert.ok(result.picks[0]!.coachQuoteId);
    }
    assert.equal(record.unsettledQuotes.length, leaveUnsettled ? 1 : 0);
  });
}
