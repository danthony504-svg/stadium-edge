import assert from "node:assert/strict";
import test from "node:test";
import { parseCoachRequestStart } from "../src/lib/coachReliabilityIngest.js";
import { recordCoachRequestStart, saveDailyOddsOperationalSummary } from "../src/lib/oddsOperationalSummary.js";

test("Coach start ingest validates the request and time and keeps sport bounded", () => {
  const now = new Date("2026-12-14T00:00:05Z");
  const start = { eventType: "parlay_requested", requestId: "fixture-1", sportCategory: "ncaab",
    startedAtMs: Date.parse("2026-12-13T23:59:59Z") };
  assert.deepEqual(parseCoachRequestStart(start, now), {
    requestId: "fixture-1", sport: "ncaab", startedAt: new Date(start.startedAtMs),
  });
  assert.equal(parseCoachRequestStart({ ...start, sportCategory: "private free text" }, now)?.sport, "unspecified");
  assert.equal(parseCoachRequestStart({ ...start, requestId: "bad id" }, now), null);
  assert.equal(parseCoachRequestStart({ ...start, startedAtMs: now.getTime() - 600_001 }, now), null);
  assert.equal(parseCoachRequestStart({ ...start, startedAtMs: now.getTime() + 60_001 }, now), null);
  assert.equal(parseCoachRequestStart({ ...start, eventType: "parlay_fulfilled" }, now), null);
});

const databaseUrl = process.env.TEST_DATABASE_URL;
const localDatabase = !!databaseUrl && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(databaseUrl).hostname);

test("daily summary counts unique starts by auth, sport and UTC hour and matches received ledgers", {
  skip: localDatabase ? false : "requires migrated localhost TEST_DATABASE_URL",
}, async () => {
  process.env.DATABASE_URL = databaseUrl;
  const { pool } = await import("@workspace/db");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL TIME ZONE 'America/Chicago'");
    const day = "2099-12-13";
    const nextDay = "2099-12-14";
    const key = (name: string) => `ops:odds-daily:${day}:${name}`;
    const start = (requestId: string, sport: string, hour: string, signedIn: boolean) =>
      recordCoachRequestStart({ requestId, sport, startedAt: new Date(hour) }, signedIn, client);
    assert.equal(await start("fixture-start-1", "nba", `${day}T23:15:00Z`, true), true);
    assert.equal(await start("fixture-start-1", "nba", `${day}T23:15:00Z`, false), false);
    assert.equal(await start("fixture-start-2", "nba", `${day}T23:59:59Z`, false), true);
    assert.equal(await start("fixture-start-3", "ncaab", `${day}T03:00:00Z`, true), true);
    assert.equal(await start("fixture-next-day", "nba", `${nextDay}T00:00:00Z`, false), true);
    await client.query("INSERT INTO public.app_kv(key,value) VALUES ($1, '7'::jsonb)", [key("cacheLookups")]);
    await client.query(`INSERT INTO coach_candidate_requests
      (request_id, terminal, requested, returned, total_chunks, omitted_observations, received_chunks)
      VALUES ('fixture-start-1','completed',2,1,2,0,ARRAY[0]::smallint[]),
             ('fixture-no-start','completed',2,1,1,0,ARRAY[0]::smallint[])`);
    assert.deepEqual(await saveDailyOddsOperationalSummary(client, day), {
      cacheLookups: 7, cacheMisses: 0, budgetBlocks: 0, groundingFailures: 0,
      coachRequestStarts: {
        total: 3, signedIn: 2, guest: 1, ledgersReceived: 1, ledgerCoverage: "available",
        bySportUtcHour: [
          { sport: "ncaab", utcHour: 3, signedIn: 1, guest: 0, ledgersReceived: 0 },
          { sport: "nba", utcHour: 23, signedIn: 1, guest: 1, ledgersReceived: 1 },
        ],
      },
    });
    assert.equal(await saveDailyOddsOperationalSummary(client, day), undefined);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
