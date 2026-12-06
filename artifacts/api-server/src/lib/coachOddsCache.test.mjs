import test from "node:test";
import assert from "node:assert/strict";
import { cacheSet } from "./store.ts";
import { CoachOddsCacheMiss, readCoachOddsCache, rememberOddsCacheFill } from "./coachOddsCache.ts";

test("Coach reads a fresh shared board, including a legitimate empty board", async () => {
  const key = "coach-cache-test:fresh";
  const odds = [{ id: "one" }];
  await cacheSet(key, await rememberOddsCacheFill(key, 5_000, async () => odds), 5_000);
  assert.deepEqual(await readCoachOddsCache(key), odds);
  await cacheSet(key, [], 5_000);
  assert.deepEqual(await readCoachOddsCache(key), []);
});

test("Coach reports a cold or expired board before any fallback can run", async () => {
  let calls = 0;
  const fallback = { maxCredits: 3, ttlMs: 100, load: async () => { calls++; return []; } };
  await assert.rejects(readCoachOddsCache("coach-cache-test:cold", fallback), CoachOddsCacheMiss);
  const key = "coach-cache-test:stale";
  await rememberOddsCacheFill(key, 5_000, async () => []);
  await assert.rejects(readCoachOddsCache(key, fallback), CoachOddsCacheMiss);
  // A local or failed shared budget store must not permit spending credits.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});

test("warmed quotes expire; a capped refresh is deduplicated and fills only the next read", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const { createCoachOddsReader } = await import("./coachOddsCache.ts");
  const { cacheGet } = await import("./store.ts");
  const key = "coach-cache-test:expiry-refill";
  const reservations = [];
  const read = createCoachOddsReader(async (...args) => { reservations.push(args); return true; });
  const fetchNext = t.mock.fn(async signal => {
    assert.equal(signal.aborted, false);
    return [{ id: "new" }];
  });
  await cacheSet(key, await rememberOddsCacheFill(key, 5_000, async () => [{ id: "old" }]), 5_000);
  t.mock.timers.tick(5_001);
  const fallback = { maxCredits: 3, ttlMs: 5_000, load: fetchNext };
  const results = await Promise.allSettled([read(key, fallback), read(key, fallback)]);
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.ok(result.reason instanceof CoachOddsCacheMiss);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reservations, [["coach_stale_refresh", 3, 60, true]]);
  assert.equal(fetchNext.mock.callCount(), 1);
  assert.deepEqual(await cacheGet(key), [{ id: "new" }]);
  assert.deepEqual(await read(key), [{ id: "new" }]);
});

test("provider failure leaves the expired quote unavailable and prevents immediate retry", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 120_000 });
  const { createCoachOddsReader } = await import("./coachOddsCache.ts");
  const key = "coach-cache-test:provider-failure";
  const read = createCoachOddsReader(async () => true);
  const fallback = { maxCredits: 2, ttlMs: 1_000, load: t.mock.fn(async () => { throw new Error("provider 503"); }) };
  await cacheSet(key, await rememberOddsCacheFill(key, 1_000, async () => [{ id: "stale" }]), 1_000);
  t.mock.timers.tick(1_001);
  await assert.rejects(read(key, fallback), CoachOddsCacheMiss);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(read(key, fallback), CoachOddsCacheMiss);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fallback.load.mock.callCount(), 1);
});

test("Coach retention keeps a board across warm ticks without changing provider timestamps", async t => {
  const { rememberCoachOddsSource, readStoredCoachOdds } = await import("./coachOddsCache.ts");
  const now = Date.parse("2026-12-06T18:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const key = "coach-cache-test:retention";
  const quote = [{ id: "one", last_update: "2026-12-06T17:59:00Z" }];
  await cacheSet(key, await rememberCoachOddsSource(key, async () => quote), 5 * 60_000);
  t.mock.timers.tick(60 * 60_000);
  await assert.rejects(readCoachOddsCache(key), CoachOddsCacheMiss);
  assert.deepEqual(await readCoachOddsCache(key, undefined, true), quote);
  assert.deepEqual(await readStoredCoachOdds(key), quote);
  t.mock.timers.tick(3 * 60 * 60_000 + 1);
  assert.equal(await readStoredCoachOdds(key), undefined);
});
