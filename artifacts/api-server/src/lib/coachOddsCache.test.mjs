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
