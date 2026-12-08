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
  ledger.provisional(id, 1, "game_cap", "pass");
  assert.deepEqual(ledger.unsettledQuotes(), [{ quoteId: id, stage: "game_cap" }]);
  assert.throws(() => ledger.finish(), /lacks a terminal disposition: request-c:1/);
  ledger.settle(id, 1, "opponent_history_too_short");
  assert.equal(ledger.finish().rows.length, 1);
});

test("retry reuses occurrence IDs, including exact duplicate lines", () => {
  const ledger = createCoachQuoteLedger("request-retry");
  const firstFetch = ledger.beginIngestion();
  const ids = [firstFetch("book-event-side-price", main), firstFetch("book-event-side-price", main)];
  const retry = ledger.beginIngestion();
  assert.deepEqual([retry("book-event-side-price", main), retry("book-event-side-price", main)], ids);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ledger.size, 2);
});

test("the request settles an early exit and uses the latest proposed final-pass outcome", () => {
  const ledger = createCoachQuoteLedger("last-pass");
  const early = ledger.ingest(main);
  const late = ledger.ingest(main);
  ledger.propose(early, 1, "opponent_history_too_short");
  ledger.propose(late, 1, "qualified_not_seated");
  ledger.provisional(late, 2, "game_cap", "excluded");
  ledger.propose(late, 2, "game_cap");
  ledger.settleProposals();
  assert.deepEqual(ledger.finish().rows.map(row => [row.pass, row.disposition]), [
    [1, "opponent_history_too_short"], [2, "game_cap"],
  ]);
});

test("snapshot preserves unresolved quotes and the simulated cohort remainder", () => {
  const ledger = createCoachQuoteLedger("snapshot");
  const seat = ledger.ingest(main);
  const unresolved = ledger.ingest(main);
  for (const id of [seat, unresolved]) ledger.recordGate(id, "simulation", "completed");
  ledger.propose(seat, 1, "seated");
  ledger.settleProposals();
  const record = ledger.snapshotFunnel();
  assert.deepEqual(record.unsettledQuotes, [{ quoteId: unresolved, stage: "simulation" }]);
  assert.equal(record.cohorts[0]?.simulated, 2);
  assert.equal(record.cohorts[0]?.qualified, 1);
});
