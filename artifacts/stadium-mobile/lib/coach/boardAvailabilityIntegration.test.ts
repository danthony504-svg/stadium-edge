import { coachTicketCardSummary } from "../coachTicketCardSummary.ts";
import { clearCoachContextCache } from "../coachContextCache.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { buildCoachParlay, loadScanInputs } from "./buildParlay.ts";
import { emptyCoachBoardReason, summarizeCoachBoard } from "../coachBoardAvailability.ts";
import { buildFinalCoachParlayNote } from "../boardScanPropDelivery.ts";
import { buildCoachReliabilityBody } from "../coachReliabilityReporter.ts";
import { mapScanFailureCode as serverMap, shouldAlertCoachEvent } from "../../../api-server/src/lib/coachReliabilitySanitize.ts";
import { mapScanFailureCode } from "../coachReliabilityClassify.ts";

const noteFor = (code: "NO_UPCOMING_ODDS" | "ODDS_BOARD_LOAD_FAILED") =>
  buildFinalCoachParlayNote({ target: 10, picks: [], propPoolSize: 0,
    propsPending: false, shortfallLead: "quality bar", failureReason: {code, detail: "private diagnostic"} });

// Exercise the real HTTP wrapper + board loader, not a duplicate of its filters.
for (const sport of ["nba", "wnba", "ncaab", "nfl", "ncaaf", "nhl", "mlb", "soccer", "tennis", "ufc"]) {
  test(`${sport}: started and distant quotes never seed a pregame ticket`, async () => {
    const previous = globalThis.fetch;
    const now = Date.now();
    let propCalls = 0;
    globalThis.fetch = async input => {
      const url = String(input);
      if (url.includes("/sports/props?")) propCalls++;
      const body = url.includes("/sports/live-odds?") ? { games: [], odds: [] }
        : url.includes("/sports/odds?") ? [-60_000, 0, 49 * 3600_000].map((offset, i) =>
          ({id: `event-${i}`, sport, homeTeam: "Home", awayTeam: "Away", commenceTime: new Date(now + offset).toISOString(), markets: []})) : [];
      return new Response(JSON.stringify(body), {headers: {"content-type": "application/json"}});
    };
    try {
      const inputs = await loadScanInputs(new AbortController().signal, 10, `10 leg ${sport}`);
      assert.equal(inputs.oddsGames.length, 0);
      assert.equal(propCalls, 0);
      assert.deepEqual(inputs.boardAvailability, {failedSports: 0, receivedGames: 3,
        startedGames: 2, outsideHorizonGames: 1, invalidStartGames: 0, pregameGames: 0, requestedSports: 1});
      assert.equal(emptyCoachBoardReason(inputs.boardAvailability)?.code, "NO_UPCOMING_ODDS");
    } finally { globalThis.fetch = previous; }
  });
}

test("HTTP failure is distinct from a successful empty response; browsing stays resilient", async () => {
  const previous = globalThis.fetch;
  const { getOdds } = await import("../api.ts");
  globalThis.fetch = async input => String(input).includes("/sports/odds?")
    ? new Response("unavailable", { status: 403 })
    : new Response(JSON.stringify(String(input).includes("live-odds") ? {games: [], odds: []} : []));
  try {
    const inputs = await loadScanInputs(new AbortController().signal, 10, "10 leg NBA");
    assert.equal(inputs.boardAvailability.failedSports, 1);
    assert.equal(emptyCoachBoardReason(inputs.boardAvailability)?.code, "ODDS_BOARD_LOAD_FAILED");
    assert.deepEqual(await getOdds("nba"), []);
  } finally { globalThis.fetch = previous; }
});

test("successful empty board and invalid starts never invent a started-game diagnosis", () => {
  assert.equal(emptyCoachBoardReason(summarizeCoachBoard([], 0)), null);
  assert.equal(emptyCoachBoardReason(summarizeCoachBoard([{commenceTime: "bad"}], 0)), null);
});

test("a healthy upcoming board retains its scope and quality diagnoses despite another league failing", () => {
  const c = summarizeCoachBoard([{commenceTime: new Date(Date.now() + 3600_000).toISOString()}], 1);
  assert.equal(c.pregameGames, 1);
  assert.equal(emptyCoachBoardReason(c), null);
});

test("copy and client/server telemetry distinguish an expected pregame cutoff from a load failure", () => {
  assert.match(noteFor("NO_UPCOMING_ODDS"), /already started.*48 hours/);
  assert.match(noteFor("ODDS_BOARD_LOAD_FAILED"), /could not be loaded.*retry/);
  for (const code of ["NO_UPCOMING_ODDS", "ODDS_BOARD_LOAD_FAILED"]) {
    assert.doesNotMatch(noteFor(code as Parameters<typeof noteFor>[0]), /quality bar|private diagnostic/);
    assert.deepEqual(mapScanFailureCode(code), serverMap(code));
    const body = buildCoachReliabilityBody({requestedLegCount: 10, returnedLegCount: 0,
      picks: [], scanFailureCode: code, realOddsAvailable: false});
    assert.ok(body);
    assert.equal(body.scanFailureCode, code);
    const mapped = serverMap(code)!;
    assert.equal(shouldAlertCoachEvent({...body, ...mapped} as never), code === "ODDS_BOARD_LOAD_FAILED");
  }
});

test("cancelled loading propagates cancellation instead of declaring no odds", async () => {
  const prior = globalThis.fetch;
  const abort = new AbortController();
  abort.abort();
  globalThis.fetch = async () => new Response("[]");
  try { await assert.rejects(loadScanInputs(abort.signal, 10, "10 leg NBA"), /cancelled/); }
  finally { globalThis.fetch = prior; }
});

for (const failed of [false, true]) {
  test(`full ten-leg NBA builder: ${failed ? "failed fetch" : "started slate"} reaches the correct terminal result`, async () => {
    const previous = globalThis.fetch;
    let simulations = 0;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("simulate")) simulations++;
      if (url.includes("/sports/odds?") && failed) return new Response("denied", {status: 403});
      const body = url.includes("/sports/live-odds?") ? {games: [], odds: []}
        : url.includes("/sports/odds?") ? [{id: "started", sport: "nba", homeTeam: "Home", awayTeam: "Away",
          commenceTime: new Date(Date.now() - 60_000).toISOString(), markets: []}] : [];
      return new Response(JSON.stringify(body), {headers: {"content-type": "application/json"}});
    };
    try {
      const result = await buildCoachParlay({requestedLegs: 10, askText: "10 leg NBA", signal: new AbortController().signal});
      assert.equal(result.picks.length, 0);
      assert.equal(result.timedOut, false);
      assert.equal(result.scan?.failureReason?.code, failed ? "ODDS_BOARD_LOAD_FAILED" : "NO_UPCOMING_ODDS");
      assert.match(result.note, failed ? /could not be loaded/ : /already started/);
      assert.equal(simulations, 0);
    } finally { globalThis.fetch = previous; }
  });
}

for (const reverse of [false, true]) {
  test(`full NBA builder sends both same-team meetings to simulation (${reverse ? "reversed" : "forward"})`, async () => {
    const previous = globalThis.fetch;
    const now = Date.now();
    const homeTeam = "Houston Rockets";
    const awayTeam = "Phoenix Suns";
    const events = [1, 3].map((hours, index) => ({
      id: String(990100 + index + (reverse ? 10 : 0)), sport: "nba", homeTeam, awayTeam,
      name: `${awayTeam} at ${homeTeam}`, shortName: "PHX @ HOU",
      homeTeamId: "10", awayTeamId: "21", state: "pre", status: "pre",
      startsAt: new Date(now + hours * 3600000).toISOString(),
    }));
    if (reverse) events.reverse();
    clearCoachContextCache();
    const calls: Array<{ eventId?: string; startsAt?: string }> = [];
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/sports/games")) return Response.json(events);
      if (path.endsWith("/sports/odds")) return Response.json(events.map((event) => ({
        ...event, id: `odds-${event.id}`, commenceTime: event.startsAt,
        markets: [{ key: "h2h", outcomes: [homeTeam, awayTeam].map(name => ({
          name, price: -110, bookSpread: 12, edge: 8, noVigFair: 0.60, sourceUpdatedAt: new Date(now).toISOString(),
        })) }],
      })));
      if (path.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
      if (path.endsWith("/sports/props")) return Response.json({ props: [] });
      if (path.endsWith("/sports/simulate/game-outcome")) {
        const { eventId, startsAt, coverQueries } = JSON.parse(String(init?.body));
        calls.push({ eventId, startsAt });
        const homeFavored = Number(eventId) % 2 === 0;
        const home = homeFavored ? 0.63 : 0.37;
        return Response.json({
          sport: "nba", simModel: "nba-score-v2", simulations: 10000, homeWinProbability: home, awayWinProbability: 1 - home,
          tieProbability: 0, confidenceScore: 78, mostLikelyWinner: homeFavored ? "home" : "away",
          mostLikelyWinnerPct: 0.63,
          coverHitRates: Object.fromEntries(coverQueries.map((query: { id: string; teamSide: string }) =>
            [query.id, query.teamSide === "home" ? home : 1 - home])),
          outcomes: { homeScores: [115, 104], awayScores: [104, 115] },
        });
      }
      return Response.json([]);
    };
    try {
      const result = await buildCoachParlay({
        requestedLegs: 2, askText: "2 leg NBA game lines only", signal: AbortSignal.timeout(15_000),
      });
      assert.equal(result.timedOut, false);
      assert.equal(result.picks.length, 2, result.note);
      assert.match(coachTicketCardSummary(result.picks), /Combined win estimate 39\.69%.*Weakest grade [BC]/);
      for (const pick of result.picks) {
        const event = events.find(({ id }) => id === pick.eventId);
        assert.ok(event);
        assert.equal(pick.startsAt, event.startsAt);
        assert.match(pick.pick, Number(event.id) % 2 === 0 ? /Rockets ML/ : /Suns ML/);
      }
      assert.deepEqual(calls.sort((a, b) => String(a.eventId).localeCompare(String(b.eventId))),
        events.map(({ id, startsAt }) => ({ eventId: id, startsAt })).sort((a, b) => a.eventId.localeCompare(b.eventId)));
    } finally {
      globalThis.fetch = previous;
    }
  });
}

test("a dropped odds request is retried once and the retry result is used", async () => {
  const previous = globalThis.fetch;
  let oddsCalls = 0;
  const upcoming = new Date(Date.now() + 3600_000).toISOString();
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("/sports/odds?")) {
      oddsCalls++;
      return oddsCalls === 1
        ? new Response("unavailable", { status: 503 })
        : new Response(JSON.stringify([{ id: "a".repeat(32), sport: "nba", homeTeam: "A", awayTeam: "B", commenceTime: upcoming, markets: [] }]));
    }
    return new Response(JSON.stringify(url.includes("live-odds") ? { games: [], odds: [] } : []));
  };
  try {
    const inputs = await loadScanInputs(new AbortController().signal, 10, "10 leg NBA");
    assert.equal(oddsCalls, 2);
    assert.equal(inputs.boardAvailability.failedSports, 0);
    assert.equal(inputs.boardAvailability.receivedGames, 1);
  } finally { globalThis.fetch = previous; }
});

test("an empty board across every sport is retried once, then reported as a load failure", async () => {
  const previous = globalThis.fetch;
  let oddsCalls = 0;
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("/sports/odds?")) oddsCalls++;
    return new Response(JSON.stringify(url.includes("live-odds") ? { games: [], odds: [] } : []));
  };
  try {
    const inputs = await loadScanInputs(new AbortController().signal, 9, "9 leg");
    const sports = inputs.boardAvailability.requestedSports!;
    assert.ok(sports >= 5);
    assert.equal(oddsCalls, sports * 2);
    assert.equal(emptyCoachBoardReason(inputs.boardAvailability)?.code, "ODDS_BOARD_LOAD_FAILED");
  } finally { globalThis.fetch = previous; }
});

test("one empty league is not called a load failure", () => {
  assert.equal(emptyCoachBoardReason(summarizeCoachBoard([], 0, 1)), null);
});

test("late 7- and 10-leg asks load tomorrow's pregame board through a partial cache failure", async t => {
  const now = new Date(2026, 11, 8, 22, 48);
  t.mock.timers.enable({ apis: ["Date"], now });
  const startsAt = new Date(2026, 11, 9, 19).toISOString();
  const game = { id: "future-nba", sport: "nba", homeTeam: "Boston Celtics", awayTeam: "Atlanta Hawks",
    startsAt, commenceTime: startsAt, markets: [] };
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    const sport = url.searchParams.get("sport");
    if (url.pathname.endsWith("/sports/odds") && sport === "tennis") return new Response(null, { status: 409 });
    if (url.pathname.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
    if (url.pathname.endsWith("/sports/odds") || url.pathname.endsWith("/sports/games")) {
      return Response.json(sport === "nba" ? [game] : []);
    }
    return Response.json({ props: [] });
  });
  for (const count of [7, 10]) {
    const generic = await loadScanInputs(new AbortController().signal, count, `${count} leg`);
    assert.equal(generic.slateDay, null);
    assert.deepEqual(generic.oddsGames.map(row => row.id), [game.id]);
    assert.equal(emptyCoachBoardReason(generic.boardAvailability), null);
  }
  const tonight = await loadScanInputs(new AbortController().signal, 7, "7 leg tonight");
  assert.deepEqual(tonight.oddsGames, []);
  assert.equal(tonight.boardAvailability.scheduledPregameGamesWithoutOdds, undefined);
});

test("upcoming NBA games with a twice-empty odds feed report a load failure", async t => {
  let oddsRequests = 0;
  const startsAt = new Date(Date.now() + 3600_000).toISOString();
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith("/sports/games")) return Response.json([{
      id: "future-nba", sport: "nba", homeTeam: "Boston Celtics", awayTeam: "Atlanta Hawks", startsAt, state: "pre",
    }]);
    if (pathname.endsWith("/sports/odds")) oddsRequests++;
    if (pathname.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
    return Response.json([]);
  });
  const result = await buildCoachParlay({ requestedLegs: 10, askText: "10 leg NBA", signal: AbortSignal.timeout(10_000) });
  assert.equal(oddsRequests, 2);
  assert.equal(result.picks.length, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.scan?.failureReason?.code, "ODDS_BOARD_LOAD_FAILED");
  assert.match(result.note, /Upcoming games were found, but their odds could not be loaded/);
});
