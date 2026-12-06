import test from "node:test";
import assert from "node:assert/strict";
import { paceOddsProvider } from "./oddsProviderPacing.ts";

test("metered calls are paced and use at most three concurrent requests", async () => {
  const starts = [];
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 5 }, () => paceOddsProvider(async () => {
    starts.push(Date.now());
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 700));
    active--;
    return new Response(null);
  })));
  assert.equal(starts.length, 5);
  assert.equal(peak, 3);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] - starts[i - 1] >= 180);
  }
});
