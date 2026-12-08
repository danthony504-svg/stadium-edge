import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { coachFunnelCounters, parseCoachFunnelRecord } from "../src/lib/coachFunnelContract.ts";
import { persistCoachFunnel } from "../src/lib/coachFunnelPersistence.ts";

test("Postgres persists once per request and counts unreconciled writes on their UTC day", {
  skip: process.env.COACH_FUNNEL_EPHEMERAL_PG !== "1",
}, async t => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/coach_funnel_test");
  const { pool } = await import("@workspace/db");
  t.after(() => pool.end());
  await pool.query(await readFile(new URL("../../../lib/db/migrations/20261023_create_app_kv.sql", import.meta.url), "utf8"));
  const before = new Date("2026-12-07T23:59:59.999Z");
  const after = new Date("2026-12-08T00:00:00.000Z");
  const run = (requestId: string, simulated: number) => {
    const result = parseCoachFunnelRecord({
      requestId,
      cohorts: [{
        ...Object.fromEntries(coachFunnelCounters.map(counter => [counter, 0])),
        unit: "quote_line", sport: "nba", marketType: "player_points", lineKind: "main",
        rawLinesLoaded: 2, linesScreened: 2, simulated, qualified: 1, finalLegs: 1,
        simulatedExclusions: { edge: 1 },
      }],
    });
    assert.ok(result);
    return result;
  };
  const good = run("verified", 2);
  const bad = run("unreconciled", 3);
  await persistCoachFunnel(good, before);
  await Promise.all([persistCoachFunnel(bad, before), persistCoachFunnel(bad, before)]);
  await persistCoachFunnel(bad, after);
  await persistCoachFunnel(run("next-day", 1), after);
  const { rows } = await pool.query(
    "SELECT key, value, pg_column_size(value) AS bytes FROM public.app_kv ORDER BY key",
  );
  const entries = new Map(rows.map(row => [row.key, row]));
  assert.equal(entries.size, 5);
  assert.equal(entries.get("ops:coach-funnel:verified")?.value.reconciled, true);
  assert.equal(entries.get("ops:coach-funnel:unreconciled")?.value.reconciled, false);
  assert.equal(entries.get("ops:coach-funnel:unreconciled")?.value.remainder, 1);
  assert.equal(entries.get("ops:coach-funnel:next-day")?.value.remainder, -1);
  assert.equal(entries.get("ops:odds-daily:2026-12-07:unreconciledCoachFunnels")?.value, 1);
  assert.equal(entries.get("ops:odds-daily:2026-12-08:unreconciledCoachFunnels")?.value, 1);
  for (const row of rows.filter(row => row.key.startsWith("ops:coach-funnel:"))) {
    t.diagnostic(`${row.key} JSONB bytes=${row.bytes}`);
  }
});
