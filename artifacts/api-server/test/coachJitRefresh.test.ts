import assert from "node:assert/strict";
import test from "node:test";
import { refreshCoachQuotes, normalizePlayerName, type JitLegRequest } from "../src/lib/coachJitRefresh.js";

const EVENT = "a".repeat(32);
const leg = (over: Partial<JitLegRequest> = {}): JitLegRequest => ({
  id: "l1", sport: "nba", eventId: EVENT, player: "Luka Dončić", marketKey: "player_points", line: 28.5, side: "Over", ...over,
});
const payload = (stamp: string) => ({ bookmakers: [
  { title: "BookA", markets: [{ key: "player_points", last_update: stamp, outcomes: [
    { name: "Over", description: "Luka Doncic", price: -115, point: 28.5 },
    { name: "Under", description: "Luka Doncic", price: -105, point: 28.5 }] }] },
  { title: "BookB", last_update: stamp, markets: [{ key: "player_points", outcomes: [
    { name: "Over", description: "Luka Doncic", price: -110, point: 28.5 }] }] },
] });

test("fresh quote carries the best price and the provider timestamp", async () => {
  const stamp = new Date().toISOString();
  const urls: string[] = [];
  const out = await refreshCoachQuotes([leg()], { apiKey: "k", fetchProvider: async (url, caller) => {
    urls.push(`${caller} ${url}`);
    return Response.json(payload(stamp));
  } });
  assert.equal(out.quotes[0]!.status, "fresh");
  assert.equal(out.quotes[0]!.price, -110);
  assert.equal(out.quotes[0]!.book, "BookB");
  assert.equal(out.quotes[0]!.sourceUpdatedAt, stamp);
  assert.equal(out.creditsRequested, 1);
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /^coach_jit_refresh .*markets=player_points&/);
});

test("legs on one event share one provider call and alt legs request the alternate market", async () => {
  let calls = 0; let seen = "";
  const out = await refreshCoachQuotes([leg(), leg({ id: "l2", marketKey: "player_rebounds", alt: true, line: 8.5 })],
    { apiKey: "k", fetchProvider: async url => { calls++; seen = url; return Response.json(payload(new Date().toISOString())); } });
  assert.equal(calls, 1);
  assert.match(seen, /markets=player_points,player_rebounds_alternate/);
  assert.equal(out.creditsRequested, 2);
  assert.equal(out.quotes[1]!.status, "unavailable");
});

test("a moved line, a missing player or a non-provider event id never reports fresh", async () => {
  const out = await refreshCoachQuotes([leg({ line: 29.5, id: "a" }), leg({ id: "b", eventId: "401234" }), leg({ id: "c", marketKey: "player_unknown" })],
    { apiKey: "k", fetchProvider: async () => Response.json(payload(new Date().toISOString())) });
  assert.deepEqual(out.quotes.map(q => [q.status, q.reason]), [["unavailable", "line_not_posted"], ["skipped", "event_id_not_provider_id"], ["skipped", "unsupported_market"]]);
});

test("a local budget block stops further provider calls and spends nothing", async () => {
  let calls = 0;
  const out = await refreshCoachQuotes([leg(), leg({ id: "x", eventId: "b".repeat(32) })],
    { apiKey: "k", fetchProvider: async () => { calls++; return Response.json({ error_code: "LOCAL_DAILY_CREDIT_BUDGET" }, { status: 403 }); } });
  assert.equal(calls, 1);
  assert.equal(out.quotaExhausted, true);
  assert.equal(out.creditsRequested, 0);
  assert.deepEqual(out.quotes.map(q => q.reason), ["daily_budget_reached", "quota_exhausted"]);
});

test("more than six events are not refreshed", async () => {
  const legs = Array.from({ length: 8 }, (_, i) => leg({ id: `e${i}`, eventId: String(i).repeat(32).slice(0, 32) }));
  let calls = 0;
  const out = await refreshCoachQuotes(legs, { apiKey: "k", fetchProvider: async () => { calls++; return Response.json(payload(new Date().toISOString())); } });
  assert.equal(calls, 6);
  assert.equal(out.quotes.filter(q => q.reason === "event_limit").length, 2);
});

test("player names match across accents and suffixes", () => {
  assert.equal(normalizePlayerName("Luka Dončić"), normalizePlayerName("Luka Doncic"));
  assert.equal(normalizePlayerName("Gary Trent Jr."), normalizePlayerName("Gary Trent"));
});

test("the coach_jit_refresh caller is held to its daily credit cap", async t => {
  const { oddsProviderFetch } = await import("../src/lib/oddsProviderQuota.js");
  const prior = process.env.ODDS_DAILY_BUDGET_COACH_JIT_REFRESH;
  const send = globalThis.fetch;
  process.env.ODDS_DAILY_BUDGET_COACH_JIT_REFRESH = "3";
  let upstream = 0;
  globalThis.fetch = (async () => { upstream++; return Response.json({ bookmakers: [] }); }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = send;
    if (prior === undefined) delete process.env.ODDS_DAILY_BUDGET_COACH_JIT_REFRESH;
    else process.env.ODDS_DAILY_BUDGET_COACH_JIT_REFRESH = prior;
  });
  const url = "https://api.the-odds-api.com/v4/sports/basketball_nba/events/x/odds?apiKey=jit-cap-key&regions=us&markets=player_points,player_assists";
  const statuses: number[] = [];
  for (let i = 0; i < 3; i++) statuses.push((await oddsProviderFetch(url, "coach_jit_refresh")).status);
  assert.equal(statuses[0], 200);
  assert.equal(statuses[1], 403);
  assert.equal(upstream, 1);
});
