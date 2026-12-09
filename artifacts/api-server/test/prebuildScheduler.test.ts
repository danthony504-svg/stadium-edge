import assert from "node:assert/strict";
import test from "node:test";
import { prebuildIntervalMs, startPrebuildScheduler, stopPrebuildScheduler } from "../src/lib/prebuildScheduler.js";

test("interval defaults to 15 minutes and never drops below 5", () => {
  assert.equal(prebuildIntervalMs(undefined), 15 * 60_000);
  assert.equal(prebuildIntervalMs("60000"), 5 * 60_000);
  assert.equal(prebuildIntervalMs("1200000"), 1_200_000);
  assert.equal(prebuildIntervalMs("abc"), 15 * 60_000);
});

test("scheduler stays off unless PREBUILD_IN_PROCESS=1", () => {
  delete process.env.PREBUILD_IN_PROCESS;
  let called = 0;
  startPrebuildScheduler(async () => { called++; });
  stopPrebuildScheduler();
  assert.equal(called, 0);
});
