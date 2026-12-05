import assert from "node:assert/strict";
import test from "node:test";
import { dedupePicksByMarketLadder, wouldRepeatMarketLadder } from "./marketLadderKey.ts";

test("Coach ticket assembly keeps rematch legs separate in either input order", () => {
  const first = { sport: "nba", game: "Away @ Home", market: "Spread", pick: "Home -5.5", odds: -110, espnEventId: "101" };
  const second = { ...first, espnEventId: "102" };
  const alternate = { ...first, pick: "Home -4.5" };
  for (const order of [[first, second], [second, first]]) {
    assert.deepEqual(dedupePicksByMarketLadder([...order, alternate]), order);
    assert.equal(wouldRepeatMarketLadder(second, [first]), false);
    assert.equal(wouldRepeatMarketLadder(alternate, [first]), true);
  }
});
