import assert from "node:assert/strict";
import test from "node:test";
import { QuoteStore, type EventMeta } from "../src/coach3/quoteStore.js";
import { planRefresh } from "../src/coach3/refreshPlan.js";
import { runQuoteTick } from "../src/coach3/quoteLoop.js";

const NOW = Date.parse("2026-12-08T20:00:00Z");
const meta = (over: Partial<EventMeta> = {}): EventMeta => ({ sport: "nba", gameId: "g1", home: "H", away: "A",
  startsAt: new Date(NOW + 60 * 60_000).toISOString(), ...over });
const row = (over: Record<string, unknown> = {}) => ({ player: "Luka Doncic", athleteId: 3945274, market: "player_points", line: 28.5,
  overPrice: -115, underPrice: -105, overBook: "A", underBook: "B", alt: false,
  overSourceUpdatedAt: new Date(NOW - 4 * 60_000).toISOString(), underSourceUpdatedAt: null, ...over });

test("ingest keeps both sides with provider timestamps and flags unverified ones", () => {
  const store = new QuoteStore();
  assert.equal(store.ingest(meta(), [row(), row({ player: "—" }), row({ line: null }), row({ overPrice: null })], NOW, "e".repeat(32)), 3);
  const quotes = store.quotes("nba", "g1");
  assert.equal(quotes.find(q => q.side === "Over" && q.price === -115)!.providerUpdatedAt, new Date(NOW - 4 * 60_000).toISOString());
  assert.equal(quotes.find(q => q.side === "Under")!.providerUpdatedAt, null);
  const s = store.stats(NOW);
  assert.equal(s.quotes, 3);
  assert.equal(s.unverified, 2);
  assert.equal(s.ageMinutes.p50, 4);
  assert.deepEqual(s.bySport, { nba: { events: 1, quotes: 3 } });
});

test("a re-ingest replaces the event instead of stacking quotes", () => {
  const store = new QuoteStore();
  store.ingest(meta(), [row(), row({ line: 29.5 })], NOW);
  store.ingest(meta(), [row()], NOW + 60_000);
  assert.equal(store.quotes("nba", "g1").length, 2);
  assert.equal(store.lastFetchedAt("nba", "g1"), NOW + 60_000);
});

test("a ladder holds every rung for one player, market and side, sorted", () => {
  const store = new QuoteStore();
  store.ingest(meta(), [row({ line: 30.5, alt: true }), row({ line: 26.5, alt: true }), row()], NOW);
  const over = store.ladders("nba", "g1").find(l => l.side === "Over")!;
  assert.deepEqual(over.rungs.map(r => r.line), [26.5, 28.5, 30.5]);
});

test("eviction keeps the newest events and prune drops started games", () => {
  const store = new QuoteStore(2);
  store.ingest(meta({ gameId: "a" }), [row()], NOW);
  store.ingest(meta({ gameId: "b" }), [row()], NOW + 1);
  store.ingest(meta({ gameId: "c" }), [row()], NOW + 2);
  assert.deepEqual(store.allEvents().map(e => e.gameId).sort(), ["b", "c"]);
  store.ingest(meta({ gameId: "old", startsAt: new Date(NOW - 3_600_000).toISOString() }), [row()], NOW + 3);
  assert.equal(store.prune(NOW + 4), 1);
});

test("plan: nearer games first, fresh and started or far games skipped, bounded per tick", () => {
  const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
  const events = [
    meta({ gameId: "soon", startsAt: at(30) }), meta({ gameId: "later", startsAt: at(300) }),
    meta({ gameId: "fresh", startsAt: at(30) }), meta({ gameId: "started", startsAt: at(-5) }),
    meta({ gameId: "far", startsAt: at(60 * 40) }), meta({ gameId: "day", startsAt: at(60 * 20) }),
  ];
  const last = (_s: string, g: string) => (g === "fresh" ? NOW - 2 * 60_000 : undefined);
  assert.deepEqual(planRefresh({ events, lastFetchedAt: last, now: NOW }).map(e => e.gameId), ["soon", "later", "day"]);
  assert.equal(planRefresh({ events, lastFetchedAt: last, now: NOW, maxPerTick: 1 }).length, 1);
});

test("plan: an event is due again once its tier interval has passed", () => {
  const events = [meta({ gameId: "x", startsAt: new Date(NOW + 30 * 60_000).toISOString() })];
  assert.equal(planRefresh({ events, lastFetchedAt: () => NOW - 9 * 60_000, now: NOW }).length, 0);
  assert.equal(planRefresh({ events, lastFetchedAt: () => NOW - 11 * 60_000, now: NOW }).length, 1);
});

test("tick ingests what it reads, counts failures, and never throws on a bad event", async () => {
  const store = new QuoteStore();
  const events = [meta({ gameId: "ok" }), meta({ gameId: "bad" }), meta({ gameId: "boom" })];
  const result = await runQuoteTick({ store, maxPerTick: 6, now: () => NOW, listEvents: async () => events,
    fetchProps: async m => {
      if (m.gameId === "bad") return null;
      if (m.gameId === "boom") throw new Error("x");
      return { props: [row()], oddsEventId: "f".repeat(32) };
    } });
  assert.deepEqual({ ...result }, { planned: 3, ingested: 1, failed: 2, quotes: 2, pruned: 0 });
  assert.equal(store.lastFetchedAt("nba", "ok"), NOW);
  assert.equal(store.lastFetchedAt("nba", "bad"), undefined);
});

test("health route is hidden until the store is enabled and exposes aggregates only", async t => {
  const { default: express } = await import("express");
  const { once } = await import("node:events");
  const { default: router } = await import("../src/routes/coach3.js");
  const { coach3Store } = await import("../src/coach3/quoteLoop.js");
  const app = express();
  app.use("/api", router);
  const server = app.listen(0);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const prior = process.env.COACH3_QUOTE_STORE;
  t.after(() => { server.close(); if (prior === undefined) delete process.env.COACH3_QUOTE_STORE; else process.env.COACH3_QUOTE_STORE = prior; });
  delete process.env.COACH3_QUOTE_STORE;
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/coach3/quotes/health`)).status, 404);
  process.env.COACH3_QUOTE_STORE = "1";
  coach3Store.ingest(meta({ gameId: "route" }), [row()], Date.now());
  const body = await (await fetch(`http://127.0.0.1:${port}/api/coach3/quotes/health`)).text();
  assert.match(body, /"stats"/);
  assert.doesNotMatch(body, /Luka|player_points|-115/);
});
