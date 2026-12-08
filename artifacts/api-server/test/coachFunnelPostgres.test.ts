import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { coachFunnelCounters, parseCoachFunnelRecord } from "../src/lib/coachFunnelContract.ts";
import { logger } from "../src/lib/logger.ts";
import { persistCoachFunnel, pruneCoachFunnels } from "../src/lib/coachFunnelPersistence.ts";

test("Postgres persists once per request and counts unreconciled writes on their UTC day", {
  skip: process.env.COACH_FUNNEL_EPHEMERAL_PG !== "1",
}, async t => {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/coach_funnel_test");
  const { pool } = await import("@workspace/db");
  t.after(() => pool.end());
  await pool.query(await readFile(new URL("../../../lib/db/migrations/20261023_create_app_kv.sql", import.meta.url), "utf8"));
  const error = t.mock.method(logger, "error", () => {});
  const before = new Date("2026-12-07T23:59:59.999Z");
  const after = new Date("2026-12-08T00:00:00.000Z");
  const run = (requestId: string, simulated: number) => {
    const result = parseCoachFunnelRecord({
      requestId,
      cohorts: [{
        ...Object.fromEntries(coachFunnelCounters.map(counter => [counter, 0])),
        unit: "quote_line", sport: "nba", marketType: "player_points", lineKind: "main",
        quoteSidesReceivedByCoach: 2, linesScreened: 2, simulated, qualified: 1, finalLegs: 1,
        simulatedExclusions: { edge: 1 },
      }],
    });
    assert.ok(result);
    return result;
  };
  const good = run("verified", 2);
  const bad = parseCoachFunnelRecord({
    requestId: "unreconciled",
    cohorts: [run("positive", 3).cohorts[0], { ...run("negative", 1).cohorts[0], sport: "nhl" }],
  });
  assert.ok(bad);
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
  assert.equal(entries.get("ops:coach-funnel:unreconciled")?.value.remainder, 0);
  assert.equal(entries.get("ops:coach-funnel:next-day")?.value.remainder, -1);
  assert.equal(entries.get("ops:odds-daily:2026-12-07:unreconciledCoachFunnels")?.value, 1);
  assert.equal(entries.get("ops:odds-daily:2026-12-08:unreconciledCoachFunnels")?.value, 1);
  assert.equal(error.mock.callCount(), 2);
  assert.deepEqual(error.mock.calls[0].arguments, [{
    requestId: "unreconciled", remainder: 0, unsettledQuotes: [],
    unreconciledCohorts: [
      { sport: "nba", marketType: "player_points", lineKind: "main", remainder: 1 },
      { sport: "nhl", marketType: "player_points", lineKind: "main", remainder: -1 },
    ],
  }, "Coach funnel failed reconciliation"]);
  for (const row of rows.filter(row => row.key.startsWith("ops:coach-funnel:"))) {
    t.diagnostic(`${row.key} JSONB bytes=${row.bytes}`);
  }
  assert.equal(await pruneCoachFunnels(new Date("2026-12-15T00:00:00.000Z")), 2);
  await persistCoachFunnel(run("fresh", 2), new Date("2026-12-14T00:00:00.000Z"));
  assert.equal(await pruneCoachFunnels(new Date("2026-12-15T00:00:00.000Z"), { maxRows: 1 }), 1);
  assert.equal(await pruneCoachFunnels(new Date("2026-12-15T00:00:00.000Z"), { maxRows: 1 }), 0);
  const remaining = await pool.query("SELECT key FROM public.app_kv ORDER BY key");
  assert.deepEqual(remaining.rows.map(row => row.key), [
    "ops:coach-funnel:fresh",
    "ops:odds-daily:2026-12-07:unreconciledCoachFunnels",
    "ops:odds-daily:2026-12-08:unreconciledCoachFunnels",
  ]);
  const cap = await Promise.all([
    persistCoachFunnel(run("cap-a", 2), after, 2),
    persistCoachFunnel(run("cap-b", 2), after, 2),
  ]);
  assert.deepEqual([...cap].sort(), ["accepted", "capacity"]);
  assert.equal(await persistCoachFunnel(run("fresh", 2), after, 2), "accepted");
  assert.equal((await pool.query(
    "SELECT count(*)::int AS total FROM public.app_kv WHERE starts_with(key, 'ops:coach-funnel:')",
  )).rows[0].total, 2);
  const unsettled = parseCoachFunnelRecord({
    requestId: "unsettled", cohorts: [run("balanced", 2).cohorts[0]],
    unsettledQuotes: [{ quoteId: "unsettled:1", stage: "screening" }],
  });
  assert.ok(unsettled);
  assert.equal(unsettled.reconciled, false);
  assert.equal(await persistCoachFunnel(unsettled, after), "accepted");
  const persisted = await pool.query("SELECT value FROM public.app_kv WHERE key = $1", ["ops:coach-funnel:unsettled"]);
  assert.equal(persisted.rows[0].value.reconciled, false);
  assert.deepEqual(persisted.rows[0].value.unsettledQuotes, unsettled.unsettledQuotes);
  assert.deepEqual(error.mock.calls.at(-1)?.arguments, [{
    requestId: "unsettled", remainder: 0, unreconciledCohorts: [],
    unsettledQuotes: [{ quoteId: "unsettled:1", stage: "screening" }],
  }, "Coach funnel failed reconciliation"]);
  const daily = await pool.query("SELECT value FROM public.app_kv WHERE key = $1",
    ["ops:odds-daily:2026-12-08:unreconciledCoachFunnels"]);
  assert.equal(daily.rows[0].value, 2);
  const childEnv = { ...process.env, EXPO_PUBLIC_DOMAIN: "fixture.invalid" };
  delete childEnv.NODE_TEST_CONTEXT;
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import", "./test/register-hooks.mjs", "--test", "--test-reporter=spec", "lib/coachPropSimCoverage.test.ts",
  ], {
    cwd: new URL("../../stadium-mobile/", import.meta.url),
    env: childEnv,
  });
  const marker = "persistable_funnel ";
  const line = stdout.split("\n").find(row => row.includes(marker));
  assert.ok(line, "the scanner fixture must emit a finalized record");
  const { record, terminalRows } = JSON.parse(line.slice(line.indexOf(marker) + marker.length));
  const scannerRecord = parseCoachFunnelRecord(record);
  assert.ok(scannerRecord);
  assert.equal(scannerRecord.reconciled, true);
  assert.equal(scannerRecord.remainder, 0);
  assert.equal(terminalRows.length, 49);
  assert.equal(await persistCoachFunnel(scannerRecord, after), "accepted");
  const storedScan = await pool.query("SELECT value FROM public.app_kv WHERE key = $1",
    [`ops:coach-funnel:${scannerRecord.requestId}`]);
  assert.equal(storedScan.rows[0].value.reconciled, true);
  assert.equal(storedScan.rows[0].value.remainder, 0);
  t.diagnostic(`persisted_scanner_dispositions ${JSON.stringify(terminalRows)}`);
  const { default: express } = await import("express");
  const { default: reliability } = await import("../src/routes/reliability.ts");
  const app = express();
  app.use(express.json());
  app.use("/api", reliability);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  if (!server.listening) await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previousIntake = process.env.COACH_FUNNEL_WRITES_ENABLED;
  process.env.COACH_FUNNEL_WRITES_ENABLED = "1";
  t.after(() => {
    if (previousIntake === undefined) delete process.env.COACH_FUNNEL_WRITES_ENABLED;
    else process.env.COACH_FUNNEL_WRITES_ENABLED = previousIntake;
  });
  const seededDay = new Date().toISOString().slice(0, 10);
  const seededKey = `ops:odds-daily:${seededDay}:unreconciledCoachFunnels`;
  await pool.query(
    `INSERT INTO public.app_kv(key, value) VALUES ($1, '7'::jsonb)
     ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value`,
    [seededKey],
  );
  const beforeHttp = new Map((await pool.query(
    "SELECT key, value FROM public.app_kv WHERE key LIKE 'ops:odds-daily:%:unreconciledCoachFunnels'",
  )).rows.map(row => [row.key, row.value]));
  const sizedRequests = [2, 4, 6, 8, 10].map(rungs => ({ requestId: `coach-wide-size-${rungs}`, rungs }));
  const volumeRequests = [465, 475, 485].map(volumeRows => ({
    requestId: `coach-volume-${volumeRows}`, rungs: 4, volumeRows,
  }));
  for (const { requestId, rungs, volumeRows } of [
    { requestId: "coach-entry-retry", rungs: 0 }, { requestId: "coach-entry-unsettled", rungs: 0 },
    ...sizedRequests, ...volumeRequests,
  ]) {
    const skipSettlement = requestId === "coach-entry-unsettled" ? "1" : "0";
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--import", "./test/register-hooks.mjs", "--test", "--test-reporter=spec", "lib/coach/coachFunnelEntryPoint.test.ts",
    ], {
      cwd: new URL("../../stadium-mobile/", import.meta.url),
      env: { ...childEnv, COACH_FIXTURE_SKIP_SETTLEMENT: skipSettlement, COACH_FIXTURE_REQUEST_ID: requestId,
        COACH_FIXTURE_WIDE_RUNGS: String(rungs),
        COACH_FIXTURE_VOLUME_ROWS: String(volumeRows ?? 0),
        COACH_FUNNEL_FIXTURE_ENDPOINT: `http://127.0.0.1:${address.port}/api/reliability/coach-funnel` },
    });
    const trace = stdout.split("\n").find(line => line.includes("coach_entry "));
    assert.ok(trace);
    t.diagnostic(trace);
  }
  const routed = await pool.query(
    "SELECT key, value FROM public.app_kv WHERE key = ANY($1) ORDER BY key",
    [["ops:coach-funnel:coach-entry-retry", "ops:coach-funnel:coach-entry-unsettled"]],
  );
  assert.equal(routed.rows.length, 2);
  assert.equal(routed.rows[0].value.reconciled, true);
  assert.equal(routed.rows[0].value.remainder, 0);
  assert.deepEqual(routed.rows[0].value.delivery, {
    returnedLegs: 3, seatedQuoteIds: ["coach-entry-retry:1", "coach-entry-retry:24", "coach-entry-retry:23"], missingDeliveredLegs: [],
  });
  assert.equal(routed.rows[1].value.reconciled, false);
  assert.deepEqual(routed.rows[1].value.unsettledQuotes, [{ quoteId: "coach-entry-unsettled:12", stage: "board_fetch" }]);
  const dailyKey = `ops:odds-daily:${routed.rows[1].value.receivedAt.slice(0, 10)}:unreconciledCoachFunnels`;
  const currentCounter = await pool.query("SELECT value FROM public.app_kv WHERE key = $1", [dailyKey]);
  assert.equal(dailyKey, seededKey);
  assert.equal(beforeHttp.get(dailyKey), 7);
  assert.equal(currentCounter.rows[0].value, 8);
  const sizes = await pool.query<{ bytes: number }>(
    `SELECT pg_column_size(value) AS bytes FROM public.app_kv
     WHERE key = ANY($1) AND value->>'reconciled' = 'true' ORDER BY bytes`,
    [sizedRequests.map(({ requestId }) => `ops:coach-funnel:${requestId}`)],
  );
  const bytes = sizes.rows.map(row => row.bytes);
  assert.equal(bytes.length, 5);
  t.diagnostic(`wide_mixed_funnel_size ${JSON.stringify({
    bytes, median: bytes[2], max: bytes[4], dailyAt100: bytes[2]! * 100,
    dailyMaxAt100: bytes[4]! * 100,
  })}`);
  const volume = await pool.query<{
    request_id: string;
    bytes: number;
    cohorts: Array<{ sport: string; linesScreened: number; quoteSidesReceivedByCoach: number }>;
  }>(
    `SELECT value->>'requestId' AS request_id, pg_column_size(value) AS bytes, value->'cohorts' AS cohorts
     FROM public.app_kv WHERE key = ANY($1) AND value->>'reconciled' = 'true' AND value->>'remainder' = '0'
     ORDER BY bytes, key`,
    [volumeRequests.map(({ requestId }) => `ops:coach-funnel:${requestId}`)],
  );
  assert.equal(volume.rows.length, volumeRequests.length);
  const samples = volume.rows.map(({ request_id, bytes, cohorts }) => ({
    requestId: request_id, bytes, cohorts: cohorts.length, sports: new Set(cohorts.map(row => row.sport)).size,
    received: cohorts.reduce((sum, row) => sum + row.quoteSidesReceivedByCoach, 0),
    screened: cohorts.reduce((sum, row) => sum + row.linesScreened, 0),
  }));
  for (const sample of samples) {
    assert.ok(sample.screened >= 3700 && sample.screened <= 3950);
  }
  const [, median, max] = samples;
  assert.ok(median && max);
  t.diagnostic(`coach_volume_size ${JSON.stringify({
    samples, median: median.bytes, max: max.bytes, dailyAt100: median.bytes * 100,
    dailyMaxAt100: max.bytes * 100,
  })}`);
  const missingDelivery = await fetch(`http://127.0.0.1:${address.port}/api/reliability/coach-funnel`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "missing-delivery", cohorts: [],
      delivery: { returnedLegs: 1, seatedQuoteIds: [], missingDeliveredLegs: [1] } }),
  });
  assert.equal(missingDelivery.status, 202);
  const deliveryRow = await pool.query("SELECT value FROM public.app_kv WHERE key = $1",
    ["ops:coach-funnel:missing-delivery"]);
  assert.equal(deliveryRow.rows[0].value.reconciled, false);
  assert.deepEqual(deliveryRow.rows[0].value.delivery.missingDeliveredLegs, [1]);
  assert.equal(error.mock.calls.at(-1)?.arguments[0].requestId, "missing-delivery");
  assert.deepEqual(error.mock.calls.at(-1)?.arguments[0].delivery.missingDeliveredLegs, [1]);
  const newest = await pool.query<{ received_at: string }>(
    "SELECT max(value->>'receivedAt') AS received_at FROM public.app_kv WHERE starts_with(key, 'ops:coach-funnel:')",
  );
  const later = new Date(Date.parse(newest.rows[0]!.received_at) + 8 * 86_400_000);
  assert.equal(await persistCoachFunnel(run("write-expiry", 2), later, 1), "accepted");
  const afterExpiry = await pool.query(
    "SELECT key FROM public.app_kv WHERE starts_with(key, 'ops:coach-funnel:') ORDER BY key",
  );
  assert.deepEqual(afterExpiry.rows, [{ key: "ops:coach-funnel:write-expiry" }]);
});
