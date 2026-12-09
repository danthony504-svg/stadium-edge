import assert from "node:assert/strict";
import test from "node:test";
import type { ParsedPick } from "../pickCardModel.ts";
import { jitPickKey, jitRefreshCandidates, jitRefreshEnabled, refreshQualifiedQuotes } from "./jitQuoteRefresh.ts";

const now = Date.parse("2026-12-08T20:00:00Z");
const pick = (over: Partial<ParsedPick> = {}): ParsedPick => ({
  game: "A @ B", market: "Points", pick: "Luka Doncic Over 28.5", odds: -115, sport: "nba", isProp: true,
  eventId: "a".repeat(32), athleteId: "1", player: "Luka Doncic", propMarketKey: "player_points", propLine: 28.5, propSide: "Over",
  startsAt: new Date(now + 20 * 60_000).toISOString(), maxQuoteAgeMinutes: 3,
  sourceUpdatedAt: new Date(now - 10 * 60_000).toISOString(), ...over,
} as ParsedPick);

test("only expired or untimed prop legs are sent, once each", () => {
  const fresh = pick({ sourceUpdatedAt: new Date(now - 60_000).toISOString(), propLine: 30.5 });
  const untimed = pick({ propLine: 31.5, sourceUpdatedAt: null });
  const game = pick({ isProp: false });
  const expired = pick();
  const out = jitRefreshCandidates([fresh, untimed, game, expired, { ...expired }], now);
  assert.deepEqual(out.map(p => p.propLine), [31.5, 28.5]);
});

test("a fresh quote at the same or a better price is returned, a worse price is marked moved", async () => {
  const better = pick();
  const worse = pick({ propLine: 29.5, athleteId: "2" });
  const stamp = new Date(now).toISOString();
  let body: { legs: Array<{ marketKey: string; side: string }> } | null = null;
  const map = await refreshQualifiedQuotes([better, worse], { now, fetchImpl: (async (_url: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json({ quotes: [
      { id: "0", status: "fresh", price: -110, sourceUpdatedAt: stamp },
      { id: "1", status: "fresh", price: -130, sourceUpdatedAt: stamp },
    ] });
  }) as typeof fetch });
  assert.equal(body!.legs.length, 2);
  assert.deepEqual(map.get(jitPickKey(better)), { price: -110, sourceUpdatedAt: stamp });
  assert.equal(map.get(jitPickKey(worse)), "moved");
});

test("a failed, disabled or unavailable refresh leaves every leg untouched", async () => {
  const failing = await refreshQualifiedQuotes([pick()], { now, fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch });
  assert.equal(failing.size, 0);
  const notFound = await refreshQualifiedQuotes([pick()], { now, fetchImpl: (async () => new Response("", { status: 404 })) as typeof fetch });
  assert.equal(notFound.size, 0);
  const unavailable = await refreshQualifiedQuotes([pick()], { now, fetchImpl: (async () =>
    Response.json({ quotes: [{ id: "0", status: "unavailable" }] })) as typeof fetch });
  assert.equal(unavailable.size, 0);
  let calls = 0;
  await refreshQualifiedQuotes([pick({ sourceUpdatedAt: new Date(now).toISOString() })], { now, fetchImpl: (async () => { calls++; return Response.json({}); }) as typeof fetch });
  assert.equal(calls, 0);
  assert.equal(jitRefreshEnabled({}), false);
  assert.equal(jitRefreshEnabled({ EXPO_PUBLIC_COACH_JIT_REFRESH: "1" }), true);
});

test("main and alternate quotes at the same line refresh independently", async () => {
  const main = pick();
  const alt = pick({ propIsAlt: true, maxQuoteAgeMinutes: 2 });
  assert.equal(jitRefreshCandidates([main, alt], now).length, 2);
  const stamp = new Date(now).toISOString();
  const quotes = await refreshQualifiedQuotes([main, alt], { now, fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.legs.map((leg: { alt: boolean }) => leg.alt), [false, true]);
    return Response.json({ quotes: [
      { id: "0", status: "fresh", price: -110, sourceUpdatedAt: stamp },
      { id: "1", status: "fresh", price: -125, sourceUpdatedAt: stamp },
    ] });
  } });
  assert.deepEqual(quotes.get(jitPickKey(main)), { price: -110, sourceUpdatedAt: stamp });
  assert.equal(quotes.get(jitPickKey(alt)), "moved");
});

test("a refreshed alternate with a stale timestamp or invalid price stays blocked", async () => {
  const alt = pick({ propIsAlt: true, maxQuoteAgeMinutes: 2 });
  for (const [price, sourceUpdatedAt] of [
    [-110, new Date(now - 3 * 60_000).toISOString()],
    [0, new Date(now).toISOString()],
  ]) {
    const quotes = await refreshQualifiedQuotes([alt], { now, fetchImpl: async () =>
      Response.json({ quotes: [{ id: "0", status: "fresh", price, sourceUpdatedAt }] }) });
    assert.equal(quotes.size, 0);
  }
});
