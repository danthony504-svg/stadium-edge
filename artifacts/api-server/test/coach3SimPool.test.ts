import assert from "node:assert/strict";
import test from "node:test";
import { QuoteStore, type EventMeta } from "../src/coach3/quoteStore.js";
import { SimPool, rungKey } from "../src/coach3/simPool.js";
import { pickSimEvents, planEventSim } from "../src/coach3/simPlanner.js";
import { runSimTick } from "../src/coach3/simLoop.js";

const NOW = Date.parse("2026-12-08T20:00:00Z");
const meta = (gameId: string, minutes = 60): EventMeta => ({ sport: "nba", gameId, home: "H", away: "A", startsAt: new Date(NOW + minutes * 60_000).toISOString() });
const row = (over: Record<string, unknown> = {}) => ({ player: "P One", athleteId: "1", market: "player_points", line: 20.5, overPrice: -110, underPrice: -110,
  overBook: "A", underBook: "A", alt: false, overSourceUpdatedAt: new Date(NOW).toISOString(), underSourceUpdatedAt: new Date(NOW).toISOString(), ...over });
const key = (line: number, side: "Over" | "Under") => rungKey({ sport: "nba", gameId: "g1", athleteId: "1", player: "P One", marketKey: "player_points", side, line });

test("one job covers every rung of a ladder and counts rungs, not rows", () => {
  const store = new QuoteStore();
  store.ingest(meta("g1"), [row(), row({ line: 22.5 }), row({ line: 24.5 })], NOW);
  const job = planEventSim(meta("g1"), store.ladders("nba", "g1"), new SimPool(), NOW)!;
  assert.equal(job.rungs.length, 6);
  assert.deepEqual([...new Set(job.rungs.map(r => r.line))], [20.5, 22.5, 24.5]);
});

test("a fresh sim at the same price is not redone; a price move or an old sim is", () => {
  const store = new QuoteStore();
  store.ingest(meta("g1"), [row()], NOW);
  const pool = new SimPool();
  const entry = (side: "Over" | "Under", at: number, price: number) => ({ sport: "nba", gameId: "g1", player: "P One", athleteId: "1", marketKey: "player_points",
    side, line: 20.5, simulatedPrice: price, simulatedAt: at, hitProbability: 0.55, simulations: 10000, raw: {} });
  pool.set(entry("Over", NOW - 60_000, -110));
  pool.set(entry("Under", NOW - 60_000, -110));
  assert.equal(planEventSim(meta("g1"), store.ladders("nba", "g1"), pool, NOW), null);
  pool.set(entry("Over", NOW - 7 * 3_600_000, -110));
  assert.deepEqual(planEventSim(meta("g1"), store.ladders("nba", "g1"), pool, NOW)!.rungs.map(r => r.side), ["Over"]);
  pool.set(entry("Over", NOW - 60_000, -110));
  pool.set(entry("Under", NOW - 60_000, -140));
  assert.deepEqual(planEventSim(meta("g1"), store.ladders("nba", "g1"), pool, NOW)!.rungs.map(r => r.side), ["Under"]);
});

test("events never simulated go first, then soonest start; started games are skipped", () => {
  const pool = new SimPool();
  pool.markGameSimulated("nba", "done", NOW - 1000);
  const order = pickSimEvents([meta("done", 10), meta("late", 300), meta("soon", 30), meta("started", -5)], pool, NOW, 3).map(e => e.gameId);
  assert.deepEqual(order, ["soon", "late", "done"]);
});

test("a tick stores sim results with the price they were run at, and survives failures", async () => {
  const store = new QuoteStore();
  store.ingest(meta("g1"), [row(), row({ line: 22.5, overPrice: -130 })], NOW);
  const pool = new SimPool();
  const sent: number[] = [];
  const result = await runSimTick({ store, pool, now: () => NOW, maxEvents: 2,
    simulate: async job => { sent.push(job.rungs.length); return job.rungs.map(r => ({ player: r.player, market: r.marketKey, line: r.line, side: r.side, hitProbability: r.side === "Over" ? 0.6 : 0.4, simulations: 10000, provenance: "x" })); } });
  assert.equal(result.rungsStored, 4);
  assert.deepEqual(sent, [4]);
  assert.equal(pool.get(key(22.5, "Over"))!.simulatedPrice, -130);
  assert.equal(pool.get(key(22.5, "Over"))!.hitProbability, 0.6);
  assert.equal(pool.get(key(22.5, "Under"))!.raw.provenance, "x");
  assert.equal(pool.get(key(22.5, "Over"))!.simulations, 10000);
  assert.equal(pool.stats(NOW).withHit, 4);
  const again = await runSimTick({ store, pool, now: () => NOW, maxEvents: 2, simulate: async () => { throw new Error("must not run"); } });
  assert.equal(again.events, 0);
  const failing = new QuoteStore();
  failing.ingest(meta("g2"), [row()], NOW);
  const bad = await runSimTick({ store: failing, pool: new SimPool(), now: () => NOW, maxEvents: 1, simulate: async () => { throw new Error("x"); } });
  assert.equal(bad.failed, 1);
});
