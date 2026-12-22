import assert from "node:assert/strict";
import test from "node:test";
import { fetchFullBoardPropPool, type EspnGame, type OddsGame } from "../lib/api.ts";
import { buildCoachParlay } from "../lib/coach/buildParlay.ts";
import { createCoachPropAudit } from "../lib/coachPropAudit.ts";
import { formatCoachPropFunnel, createCoachPropFunnel } from "../lib/coachPropFunnel.ts";

const startsAt = new Date(Date.now() + 7_200_000).toISOString();
const odds: OddsGame = {
  id: "provider-event", sport: "nba", homeTeam: "Boston Celtics", awayTeam: "Miami Heat",
  commenceTime: startsAt, markets: [],
};
const game: EspnGame = {
  id: "espn-event", sport: "nba", name: "Miami Heat at Boston Celtics", shortName: "MIA @ BOS",
  state: "pre", status: "Scheduled", startsAt, homeTeam: odds.homeTeam, awayTeam: odds.awayTeam,
  homeTeamId: "2", awayTeamId: "14", homeAbbr: "BOS", awayAbbr: "MIA",
};
const prop = { market: "player_points", player: "Fixture Player", athleteId: "1",
  playerTeamId: "2", line: 15.5, overPrice: -110, underPrice: -110 };

for (const fixture of [
  { name: "empty response records a cache miss and shows measured zeroes",
    response: { props: [], source: "coach_odds_cache_miss" }, counts: [0, 0, 0, 0], sides: 0 },
  { name: "unpriced raw row stops at pricing",
    response: { props: [{ ...prop, overPrice: null, underPrice: null }] }, counts: [1, 0, 0, 0], sides: 0 },
  { name: "priced row with foreign team stops at matching",
    response: { props: [{ ...prop, playerTeamId: "999" }] }, counts: [1, 1, 0, 0], sides: 0 },
  { name: "two eligible sides count as one received prop row",
    response: { props: [prop] }, counts: [1, 1, 1, 1], sides: 2 },
] as const) {
  test(fixture.name, async t => {
    t.mock.method(globalThis, "fetch", async () => Response.json(fixture.response));
    const recorder = createCoachPropFunnel();
    const sides = await fetchFullBoardPropPool([odds], [game], [], undefined, undefined, undefined, "fixture", recorder);
    assert.equal(sides.length, fixture.sides);
    recorder.eligible(sides);
    const funnel = recorder.snapshot();
    assert.equal(funnel.exact, true);
    const [event] = funnel.events;
    assert.equal(event?.eventId, odds.id);
    assert.deepEqual([event?.rawRows, event?.pricedRows, event?.matchedRows, event?.eligibleRows], fixture.counts);
    assert.deepEqual([funnel.totals.rawRows, funnel.totals.pricedRows, funnel.totals.matchedRows, funnel.totals.eligibleRows], fixture.counts);
    if ("source" in fixture.response) {
      assert.equal(event?.source, fixture.response.source);
      assert.equal(funnel.totals.cacheMissEvents, 1);
      assert.equal(funnel.totals.eventsWithProps, 0);
      assert.match(formatCoachPropFunnel(funnel), /0 raw rows received/);
    } else {
      assert.match(formatCoachPropFunnel(funnel), /Player prop funnel/);
    }
  });
}

test("partial coverage is retained in the audit but omitted from ticket copy", () => {
  const recorder = createCoachPropFunnel();
  recorder.event("nba", "received").received(2, 1, 1);
  recorder.event("nhl", "unavailable").failed();
  recorder.eligible([]);
  const funnel = recorder.snapshot();
  assert.equal(funnel.exact, false);
  assert.equal(formatCoachPropFunnel(funnel), "");
  const audit = createCoachPropAudit("fixture", work => work());
  let audited;
  audit.finish([], "completed", report => { audited = report.propFunnel; }, funnel);
  assert.deepEqual(audited, funnel);
});

test("a full short-ticket build returns exact counts and the explanation", async t => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "https://fixture.invalid").pathname;
    if (path.endsWith("/sports/games")) return Response.json([game]);
    if (path.endsWith("/sports/odds")) return Response.json([odds]);
    if (path.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
    if (path.endsWith("/sports/props")) return Response.json({ props: [{ ...prop, playerTeamId: "999" }] });
    return Response.json([]);
  });
  const result = await buildCoachParlay({ requestedLegs: 3, askText: "3 leg NBA player props only",
    signal: AbortSignal.timeout(5000) });
  assert.equal(result.picks.length, 0);
  assert.equal(result.propFunnel?.exact, true);
  assert.equal(result.propFunnel.totals.matchedRows, 0);
  assert.equal(result.note.match(/Why it came up short:/g)?.length, 1);
  assert.match(result.note, /1 raw rows received → 1 priced → 0 matched → 0 prop rows eligible/);
});

test("failed requests have incomplete coverage rather than a measured empty board", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({error: "unavailable"}, {status: 502}));
  const recorder = createCoachPropFunnel();
  const sides = await fetchFullBoardPropPool([odds], [game], [], undefined, undefined, undefined, "fixture", recorder);
  recorder.eligible(sides);
  const funnel = recorder.snapshot();
  assert.equal(funnel.exact, false);
  assert.equal(funnel.events[0]?.response, "failed");
  assert.equal(formatCoachPropFunnel(funnel), "");
});
