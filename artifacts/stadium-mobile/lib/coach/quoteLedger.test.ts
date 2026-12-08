import assert from "node:assert/strict";
import test from "node:test";
import { createCoachQuoteLedger } from "./quoteLedger.ts";

const main = { sport: "nba", marketType: "player_points", lineKind: "main" } as const;

test("assigns distinct IDs to identical ingested quote lines", () => {
  const ledger = createCoachQuoteLedger("request-a");
  const first = ledger.ingest(main);
  const second = ledger.ingest(main);
  assert.notEqual(first, second);
  ledger.settle(first, 0, "seated");
  ledger.settle(second, 0, "dedup");
  assert.deepEqual(ledger.finish().rows.map(row => row.disposition), ["seated", "dedup"]);
});

test("an earlier seating pass does not settle a quote", () => {
  const ledger = createCoachQuoteLedger("request-b");
  const quote = ledger.ingest(main);
  ledger.provisional(quote, 1, "correlation", "excluded");
  ledger.provisional(quote, 2, "correlation", "pass");
  assert.throws(() => ledger.settle(quote, 1, "correlation"), /Stale Coach quote pass/);
  ledger.settle(quote, 2, "seated");
  assert.throws(() => ledger.settle(quote, 2, "player_cap"), /already has a terminal disposition/);
  assert.deepEqual(ledger.finish().rows.map(row => [row.pass, row.disposition]), [[2, "seated"]]);
});

test("refuses to finish while any ingested quote lacks a terminal disposition", () => {
  const ledger = createCoachQuoteLedger("request-c");
  const id = ledger.ingest({ ...main, sport: "nfl", marketType: "player_sacks", lineKind: "alternate" });
  assert.throws(() => ledger.finish(), /lacks a terminal disposition: request-c:1/);
  ledger.settle(id, 0, "opponent_history_too_short");
  assert.equal(ledger.finish().rows.length, 1);
});
