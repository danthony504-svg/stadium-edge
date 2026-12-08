import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { clearCoachContextCache } from "../coachContextCache.ts";

const skipSettlement = process.env.COACH_FIXTURE_SKIP_SETTLEMENT === "1";
const collected: Array<Array<{ quoteId: string; disposition: string }>> = [];
const captureKey = Symbol.for("coach-funnel-fixture-terminal-rows");
Object.defineProperty(globalThis, captureKey, { configurable: true, value: (rows: Array<{ quoteId: string; disposition: string }>) => collected.push(rows) });
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (skipSettlement && url.endsWith("/lib/api.ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      const call = 'quoteLedger.settleFetchExclusion(quoteId, !matchesTeam ? "wrong_team"';
      assert.equal(source.split(call).length, 2, "expected exactly one intake settlement call");
      return { ...result, source: source.replace(call, 'if (matchesTeam) ' + call) };
    }
    if (url.endsWith("/lib/coach/quoteLedger.ts")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      const call = "  ledger.settleProposals();";
      assert.equal(source.split(call).length, 2, "expected exactly one final settlement call");
      return { ...result, source: source.replace(call, call +
        '\n  globalThis[Symbol.for("coach-funnel-fixture-terminal-rows")]?.(ledger.terminalRows());') };
    }
    return result;
  },
});

test(`Coach submits a mixed ticket after retry${skipSettlement ? " with a missing settlement" : ""}`, async t => {
    const { buildCoachParlay } = await import("./buildParlay.ts");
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
    const requestId = skipSettlement ? "coach-entry-unsettled" : (process.env.COACH_FIXTURE_REQUEST_ID ?? "coach-entry-retry");
    const game = {
      id: "401-test", sport: "nfl", homeTeam: "San Francisco 49ers", awayTeam: "Washington Commanders",
      homeTeamId: "25", awayTeamId: "28", homeAbbr: "SF", awayAbbr: "WSH", state: "pre", status: "pre", startsAt: "2026-12-07T19:00:00Z",
    };
    const unbound = { ...game, id: "401-no-opponent", homeTeam: "Dallas Cowboys", awayTeam: "Philadelphia Eagles",
      homeTeamId: null, awayTeamId: "21", homeAbbr: "DAL", awayAbbr: "PHI" };
    const nba = {
      id: "990102", sport: "nba", homeTeam: "Houston Rockets", awayTeam: "Phoenix Suns",
      homeTeamId: "10", awayTeamId: "21", homeAbbr: "HOU", awayAbbr: "PHX",
      state: "pre", status: "pre", startsAt: "2026-12-07T19:00:00Z",
    };
    const stale = { ...nba, id: "990103", homeTeam: "Boston Celtics", awayTeam: "New York Knicks",
      homeTeamId: "2", awayTeamId: "18" };
    const lowGrade = { ...nba, id: "990104", homeTeam: "Denver Nuggets", awayTeam: "Utah Jazz",
      homeTeamId: "7", awayTeamId: "26" };
    const conflict = { ...nba, id: "990105", homeTeam: "Miami Heat", awayTeam: "Indiana Pacers",
      homeTeamId: "14", awayTeamId: "11" };
    const wideRungs = Number(process.env.COACH_FIXTURE_WIDE_RUNGS ?? 0);
    const volumeRows = Number(process.env.COACH_FIXTURE_VOLUME_ROWS ?? 0);
    const sizingGames = new Map<string, typeof nba>(wideRungs ? [
      ["nhl", { ...nba, id: "990106", sport: "nhl", homeTeam: "New York Rangers", awayTeam: "Carolina Hurricanes",
        homeTeamId: "13", awayTeamId: "7", homeAbbr: "NYR", awayAbbr: "CAR" }],
      ["ncaab", { ...nba, id: "990107", sport: "ncaab", homeTeam: "Duke Blue Devils", awayTeam: "North Carolina Tar Heels",
        homeTeamId: "150", awayTeamId: "153" }],
      ["wnba", { ...nba, id: "990108", sport: "wnba", homeTeam: "Indiana Fever", awayTeam: "Chicago Sky",
        homeTeamId: "5", awayTeamId: "19", homeAbbr: "IND", awayAbbr: "CHI" }],
      ["mlb", { ...nba, id: "990109", sport: "mlb", homeTeam: "New York Yankees", awayTeam: "Boston Red Sox",
        homeTeamId: "10", awayTeamId: "2" }],
    ] as const : []);
    const quote = { player: "Runner", market: "player_rush_yds", line: 45.5, overPrice: -110,
      overBook: "Fixture Book", athleteId: "runner", playerTeamId: "99" };
    const receiver = {
      player: "Receiver", market: "player_reception_yds", line: 20.5, overPrice: -110, underPrice: -110,
      overBook: "Fixture Book", underBook: "Fixture Book", athleteId: "4050001", playerTeamId: "28",
      overSourceUpdatedAt: new Date().toISOString(), underSourceUpdatedAt: new Date().toISOString(),
    };
    const alt = { ...receiver, line: 80.5, overPrice: 500, underPrice: 500, alt: true };
    function volumeProps(sport: string, teamId: string) {
      const [market, line] = sport === "nfl" ? ["player_rush_yds", 45.5] as const
        : sport === "nhl" ? ["player_shots_on_goal", 2.5] as const : ["player_points", 18.5] as const;
      return Array.from({ length: volumeRows }, (_, index) => ({
        ...receiver, player: `Volume ${sport} Player ${index + 1}`, athleteId: String(7000001 + index),
        market, line, playerTeamId: teamId,
      }));
    }
    const evidenceQuotes = [
      { player: "Too few games", athleteId: "4050002", market: "player_receptions", line: 3.5, playerTeamId: "28" },
      { player: "Awaiting source", athleteId: "4050003", market: "player_rush_yds", line: 45.5, playerTeamId: "28" },
      { player: "Unmodeled", athleteId: "4050004", market: "player_pass_yds", line: 220.5, playerTeamId: "28" },
      { player: "Warming up", athleteId: "4050005", market: "player_receptions", line: 3.5, playerTeamId: "25" },
    ].map(row => ({ ...row, overBook: "Fixture Book", overPrice: -110, overSourceUpdatedAt: new Date().toISOString() }));
    const capQuotes = [
      { ...receiver, market: "player_rush_attempts", line: 10.5, underPrice: null },
      ...[2, 3, 4].map(index => ({
        ...receiver, player: `Receiver ${index}`, athleteId: String(4050010 + index), underPrice: null,
      })),
    ];
    let propSimulations = 0;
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
      const sizingGame = sport ? sizingGames.get(sport) : undefined;
      if (sizingGame && url.pathname.endsWith("/sports/games")) return Response.json([sizingGame]);
      if (sizingGame && url.pathname.endsWith("/sports/odds")) {
        const total = ["nhl", "mlb"].includes(sizingGame.sport) ? 5.5 : 160.5;
        const spread = ["nhl", "mlb"].includes(sizingGame.sport) ? 1.5 : 4.5;
        const spreadOutcomes = (point: number) => [
          { name: sizingGame.homeTeam, point: -point, price: -110 },
          { name: sizingGame.awayTeam, point, price: -110 },
        ];
        const totalOutcomes = (point: number) => ["Over", "Under"].map(name => ({ name, point, price: -110 }));
        return Response.json([{
          ...sizingGame, id: `odds-${sizingGame.id}`, commenceTime: sizingGame.startsAt,
          markets: [
            { key: "spreads", outcomes: spreadOutcomes(spread) },
            { key: "totals", outcomes: totalOutcomes(total) },
            { key: "alternate_spreads", outcomes: Array.from({ length: wideRungs }, (_, rung) => spreadOutcomes(spread + rung + 1)).flat() },
            { key: "alternate_totals", outcomes: Array.from({ length: wideRungs }, (_, rung) => totalOutcomes(total + rung + 1)).flat() },
          ],
        }]);
      }
      if (url.pathname.endsWith("/sports/games")) return Response.json(sport === "nfl" ? [game, unbound] : sport === "nba" ? [nba, stale, lowGrade, conflict] : []);
      if (url.pathname.endsWith("/sports/odds")) return Response.json(url.searchParams.get("sport") === "nfl" ? [
        { ...game, id: "odds-fixture", commenceTime: game.startsAt, markets: [] },
        { ...unbound, id: "odds-no-opponent", commenceTime: unbound.startsAt, markets: [] },
      ] : sport === "nba" ? [{
        ...nba, id: "odds-nba", commenceTime: nba.startsAt,
        markets: [{ key: "h2h", outcomes: [nba.homeTeam, nba.awayTeam].map(name => ({
          name, price: name === nba.awayTeam ? 1000 : -110, bookSpread: 12, edge: 8, noVigFair: 0.60, sourceUpdatedAt: new Date().toISOString(),
        })) }, { key: "spreads", outcomes: [
          { name: nba.homeTeam, point: -3.5, price: -110 }, { name: nba.awayTeam, point: 3.5, price: -110 },
        ] }, { key: "totals", outcomes: [
          { name: "Over", point: 221.5, price: -110 }, { name: "Under", point: 221.5, price: -110 },
        ] }],
      }, {
        ...stale, id: "odds-nba-stale", commenceTime: stale.startsAt,
        markets: [{ key: "h2h", outcomes: [stale.homeTeam, stale.awayTeam].map(name => ({
          name, price: -110, bookSpread: 12, edge: 8, noVigFair: 0.60, sourceUpdatedAt: "2026-12-07T14:00:00Z",
        })) }],
      }, {
        ...lowGrade, id: "odds-nba-low-grade", commenceTime: lowGrade.startsAt,
        markets: [{ key: "h2h", outcomes: [{
          name: lowGrade.homeTeam, price: -110, bookSpread: 3.3, sourceUpdatedAt: new Date().toISOString(),
        }] }],
      }, {
        ...conflict, id: "odds-nba-conflict", commenceTime: conflict.startsAt,
        markets: [{ key: "h2h", outcomes: [conflict.homeTeam, conflict.awayTeam].map(name => ({
          name, price: 130, bookSpread: 9, noVigFair: 0.5, sourceUpdatedAt: new Date().toISOString(),
        })) }],
      }] : []);
      if (url.pathname.endsWith("/sports/simulate/game-outcome")) {
        const { coverQueries, eventId } = JSON.parse(String(init?.body));
        const homeWin = String(eventId) === lowGrade.id ? 0.52 : String(eventId) === conflict.id ? 0.50 : 0.63;
        return Response.json({
          sport: "nba", simModel: "nba-score-v2", simulations: 10_000,
          homeWinProbability: homeWin, awayWinProbability: 1 - homeWin, tieProbability: 0,
          confidenceScore: 78, mostLikelyWinner: "home", mostLikelyWinnerPct: homeWin,
          coverHitRates: Object.fromEntries(coverQueries.map((q: { id: string; teamSide: string }) =>
            [q.id, q.teamSide === "home" ? homeWin : 1 - homeWin])),
          outcomes: { homeScores: [115, 104], awayScores: [104, 115] },
        });
      }
      if (url.pathname.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
      if (url.pathname.endsWith("/sports/team-defense")) {
        const teamId = url.searchParams.get("teamId");
        const warm = teamId === "28";
        const row = { perGame: 220, sampleSize: 8, firstGame: "2026-11-01", lastGame: "2026-12-01",
          scope: "team_allowed", source: "fixture" };
        return Response.json({
          sport, teamId, opponentEvidence: {
            status: warm ? "warming" : "loaded",
            supportedMarkets: ["player_reception_yds", "player_receptions", "player_rush_yds", "player_rush_attempts"],
          },
          opponentMarkets: warm ? [] : [
            { ...row, market: receiver.market },
            { ...row, market: "player_rush_attempts", perGame: 25 },
            { ...row, market: "player_receptions", sampleSize: 2, perGame: 4 },
          ],
        });
      }
      if (url.pathname.endsWith("/sports/player-history")) return Response.json({
        labels: ["receivingYards", "rushingAttempts"],
        recent: Array.from({ length: 10 }, (_, index) => ({
          date: new Date(Date.now() - (index + 1) * 86_400_000).toISOString(), stats: { receivingYards: String(60 + index), rushingAttempts: String(15 + index) },
        })),
      });
      if (url.pathname.endsWith("/sports/simulate/props")) {
        propSimulations++;
        const { props } = JSON.parse(String(init?.body));
        return Response.json({ props: props.map((p: { player: string; market: string; line: number; side: string }) => ({
          ...p, key: `${p.player}|${p.market}|${p.line}|${p.side}`, simulations: 10_000, sampleGames: 10,
          hitProbability: 0.66, lineHitRatesBySide: {
            Over: { "10.5": 0.66, "20.5": 0.66, "80.5": 0.65 }, Under: { "20.5": 0.34, "80.5": 0 },
          },
        })) });
      }
      if (url.pathname.endsWith("/sports/props")) {
        if (volumeRows && sport === "nba" && url.searchParams.get("eventId") === "odds-nba") {
          return Response.json({ props: volumeProps(sport, nba.homeTeamId), propsAvailability: "loaded" });
        }
        if (volumeRows && sizingGame && (sport === "wnba" || sport === "nhl")) {
          return Response.json({ props: volumeProps(sport, sizingGame.awayTeamId), propsAvailability: "loaded" });
        }
        if (sport !== "nfl") return Response.json({ props: [], propsAvailability: "no_props_posted" });
        if (url.searchParams.get("eventId") === "odds-no-opponent") {
          return Response.json({ props: [{ ...receiver, player: "Philadelphia Receiver", athleteId: "4050021",
            playerTeamId: "21", underPrice: null }], propsAvailability: "loaded" });
        }
        propsRequests++;
        if (propsRequests === 1) return new Response(null, { status: 503 });
        return Response.json({ props: [quote, receiver, receiver, alt, ...evidenceQuotes, ...capQuotes, ...volumeProps(sport, game.awayTeamId)], propsAvailability: "loaded" });
      }
      return Response.json([]);
    });
    process.env.CRASH_REPORTING_DISABLED = "0";
    const result = await buildCoachParlay({
      requestedLegs: 5, askText: "5 leg", signal: AbortSignal.timeout(10_000), reliabilityRequestId: requestId,
    });
    const record = await new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Coach did not submit a funnel")), 1500);
      void submitted.then(value => { clearTimeout(timeout); resolve(value); });
    }) as { requestId: string; cohorts: { quoteSidesReceivedByCoach: number; linesScreened: number; marketType: string; sport: string }[]; delivery: { returnedLegs: number; seatedQuoteIds: string[]; missingDeliveredLegs: number[] }; unsettledQuotes: unknown[] };
    t.diagnostic(`coach_entry ${JSON.stringify({ record, propsRequests, legs: result.picks.length, propSimulations,
      terminalRows: volumeRows ? undefined : collected[0] })}`);
    assert.equal(record.requestId, requestId);
    assert.equal(result.picks.length, 3);
    assert.equal(propSimulations, 1);
    assert.ok(result.picks.some(pick => pick.isProp && pick.sport === "nfl"));
    assert.ok(result.picks.some(pick => !pick.isProp && pick.sport === "nba"));
    assert.equal(propsRequests, 2);
    if (wideRungs) {
      const received = record.cohorts.reduce((sum, row) => sum + row.quoteSidesReceivedByCoach, 0);
      assert.equal(received, 27 + sizingGames.size * (4 + 4 * wideRungs) + 8 * volumeRows);
      assert.equal(record.cohorts.length, volumeRows ? 28 : 25);
      if (volumeRows) {
        for (const sport of ["nfl", "nba", "wnba", "nhl"]) {
          const screened = record.cohorts.filter(row => row.sport === sport)
            .reduce((sum, row) => sum + row.linesScreened, 0);
          assert.ok(screened >= 2 * volumeRows, `${sport} screened only ${screened} quote sides`);
        }
      }
      assert.equal(new Set(record.cohorts.map(row => row.sport)).size, 6);
      assert.deepEqual(record.unsettledQuotes, []);
      assert.equal(collected[0]?.length, received);
      const seated = new Set(collected[0]?.filter(row => row.disposition === "seated").map(row => row.quoteId));
      assert.deepEqual(record.delivery, {
        returnedLegs: 3, seatedQuoteIds: result.picks.map(pick => pick.coachQuoteId), missingDeliveredLegs: [],
      });
      assert.ok(record.delivery.seatedQuoteIds.every(quoteId => seated.has(quoteId)));
      return;
    }
    assert.equal(record.cohorts.reduce((sum, row) => sum + row.quoteSidesReceivedByCoach, 0), 27);
    assert.deepEqual(record.delivery, {
      returnedLegs: 3, seatedQuoteIds: result.picks.map(pick => pick.coachQuoteId), missingDeliveredLegs: [],
    });
    assert.deepEqual(record.unsettledQuotes, skipSettlement ? [{ quoteId: `${requestId}:12`, stage: "board_fetch" }] : []);
    assert.equal(collected.length, 1);
    assert.equal(collected[0]?.length, skipSettlement ? 26 : 27);
    const dispositions = new Map(collected[0]?.map(row => [row.quoteId, row.disposition]));
    for (const [suffix, disposition] of [
      [3, "calibration_hold"], [4, "calibration_hold"], [5, "calibration_hold"], [6, "calibration_hold"],
      [2, "edge"], [7, "quote_expired"], [9, "grade_floor"],
      [10, "recommendation_gate"], [11, "recommendation_gate"], [18, "scoring_failed"],
      [19, "opponent_history_too_short"], [20, "evidence_not_loaded"],
      [21, "opponent_model_unsupported"], [22, "opponent_evidence_warming"],
      [13, "player_cap"], [25, "game_cap"], [26, "game_cap"], [27, "opponent_binding_failed"],
    ] as const) {
      assert.equal(dispositions.get(`${requestId}:${suffix}`), disposition);
    }
    for (const quoteId of record.delivery.seatedQuoteIds) assert.equal(dispositions.get(quoteId), "seated");
});
