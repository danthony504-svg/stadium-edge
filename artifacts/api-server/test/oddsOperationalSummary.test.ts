import assert from "node:assert/strict";
import test from "node:test";
import { saveDailyOddsOperationalSummary } from "../src/lib/oddsOperationalSummary.js";

type Database = Parameters<typeof saveDailyOddsOperationalSummary>[0];
const day = "2026-12-22";

test("daily odds totals survive a missing ledger migration without fabricating coverage", async () => {
  const calls: string[] = [];
  const expected = {
    cacheLookups: 64, cacheMisses: 11, budgetBlocks: 153, groundingFailures: 0,
    coachRequestStarts: {
      signedIn: 1, guest: 1, total: 2, ledgersReceived: null, ledgerCoverage: "schema_missing",
      bySportUtcHour: [{ sport: "nba", utcHour: 13, signedIn: 1, guest: 1, ledgersReceived: null }],
    },
  };
  const db = { async query(sql: string, params?: unknown[]) {
    calls.push(sql);
    if (calls.length === 1) {
      assert.match(sql, /to_regclass\('public\.coach_candidate_requests'\)/);
      return { rows: [{ ledger_available: false }] };
    }
    assert.doesNotMatch(sql, /JOIN\s+(?:public\.)?coach_candidate_requests/);
    assert.match(sql, /NULL::bigint AS "ledgersReceived"/);
    assert.match(sql, /'ledgersReceived', NULL::bigint/);
    assert.match(sql, /'ledgerCoverage', 'schema_missing'/);
    assert.match(sql, /ON CONFLICT\(key\) DO NOTHING RETURNING value/);
    assert.deepEqual(params, [
      `ops:odds-daily:${day}:summary`, `ops:odds-daily:${day}:`,
      ["cacheLookups", "cacheMisses", "budgetBlocks", "groundingFailures"],
      `ops:odds-daily:${day}:coach-start:`,
    ]);
    return { rows: [{ value: expected }] };
  } } as Database;
  assert.deepEqual(await saveDailyOddsOperationalSummary(db, day), expected);
  assert.equal(calls.length, 2);
});

test("migrated ledger counts stay numeric, and duplicate daily summaries are not emitted", async () => {
  let writes = 0;
  const expected = {
    cacheLookups: 7, cacheMisses: 0, budgetBlocks: 0, groundingFailures: 0,
    coachRequestStarts: { signedIn: 0, guest: 0, total: 0, ledgersReceived: 0,
      ledgerCoverage: "available", bySportUtcHour: [] },
  };
  const db = { async query(sql: string) {
    if (sql.includes("to_regclass")) return { rows: [{ ledger_available: true }] };
    assert.match(sql, /LEFT JOIN public\.coach_candidate_requests l/);
    assert.match(sql, /count\(l\.request_id\) AS "ledgersReceived"/);
    assert.match(sql, /'ledgersReceived', coalesce\(sum\("ledgersReceived"\), 0\)/);
    assert.match(sql, /'ledgerCoverage', 'available'/);
    return { rows: ++writes === 1 ? [{ value: expected }] : [] };
  } } as Database;
  assert.deepEqual(await saveDailyOddsOperationalSummary(db, day), expected);
  assert.equal(await saveDailyOddsOperationalSummary(db, day), undefined);
  assert.equal(writes, 2);
});

test("unknown schema-check result fails closed instead of saving misleading coverage", async () => {
  let calls = 0;
  const db = { async query() { calls++; return { rows: [] }; } } as Database;
  await assert.rejects(saveDailyOddsOperationalSummary(db, day), /ledger_schema_check_failed/);
  assert.equal(calls, 1);
});
