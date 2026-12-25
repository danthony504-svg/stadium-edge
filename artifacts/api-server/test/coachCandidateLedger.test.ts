import test from "node:test";
import assert from "node:assert/strict";
import { parseCoachCandidateLedgerChunk } from "../src/lib/coachCandidateTracking.js";
import { readCoachCandidateLedger } from "../src/lib/coachCandidateLedgerStore.js";

const evidence = { opponentTeamId: "12", mappingResult: "resolved", packState: "loaded",
  allowanceKey: "player_shots", rowLookup: "thin", sampleCount: 2, requiredMinimum: 3, secret: "discard" };
const side = { candidateKey: 1, sampled: false, stage: "grading", finalGate: "opponent_evidence", reason: "row_thin",
  qualified: false, seated: false, sport: "soccer", eventId: "evt", athleteId: "19", market: "player_shots",
  side: "Over", sportsbook: "Book", line: 2.5, odds: -110, opponentEvidence: evidence, raw: "discard" };
const envelope = { version: 3, aggregates: [], expectedEntries: 1, droppedPriorityRows: 0, droppedAggregateObservations: 0, unsampledEvidence: 0, requestId: "greenfield-1", terminal: "completed", requested: 7,
  returned: 0, omittedObservations: 0, chunkIndex: 0, totalChunks: 1 };

test("projects evidence and per-side disposition while discarding unknown payload fields", () => {
  const chunk = parseCoachCandidateLedgerChunk({ ...envelope, rows: [side] });
  assert.ok(chunk);
  assert.equal(chunk.rows[0].reason, "row_thin");
  assert.equal(chunk.rows[0].opponent_evidence?.sampleCount, 2);
  assert.equal(chunk.rows[0].candidate_key, 1);
  assert.doesNotMatch(JSON.stringify(chunk), /discard|secret/);
});

test("rejects malformed diagnostic identities, duplicate candidate keys, and unqualified seating", () => {
  for (const rows of [[side, side], [{ ...side, seated: true }], [
    { ...side, opponentEvidence: { ...evidence, opponentTeamId: "https://secret" } },
  ]]) assert.equal(parseCoachCandidateLedgerChunk({ ...envelope, rows }), null);
});

test("one request read selects only unexpired rows and returns both candidate-key lists", async () => {
  const expected = { qualified_keys: [1, 2], seated_keys: [1], rows: [] };
  const client = { async query(sql: string, params: unknown[]) {
    assert.match(sql, /expires_at > now\(\)/);
    assert.match(sql, /FILTER \(WHERE l.qualified\)/);
    assert.match(sql, /FILTER \(WHERE l.seated\)/);
    assert.deepEqual(params, ["greenfield-1"]);
    return { rows: [expected] };
  } } as Parameters<typeof readCoachCandidateLedger>[0];
  assert.deepEqual(await readCoachCandidateLedger(client, "greenfield-1"), expected);
});

test("candidate rows and chunk receipt commit together, rolling back on an insert failure", async () => {
  const { persistCoachCandidateLedger } = await import("../src/lib/coachCandidateLedgerStore.js");
  const chunk = parseCoachCandidateLedgerChunk({ ...envelope, rows: [side] });
  assert.ok(chunk);
  for (const fail of [false, true]) {
    const commands: string[] = [];
    const client = {
      async query(sql: string, params?: unknown[]) {
        commands.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
        if (sql.includes("jsonb_to_recordset")) {
          assert.equal(params?.[0], "greenfield-1");
          assert.equal(JSON.parse(String(params?.[1]))[0].candidate_key, 1);
          if (fail) throw new Error("write failed");
        }
        return { rowCount: 1, rows: [{ priority_rows: 1, sample_rows: 0, aggregate_rows: 0 }] };
      },
      release() { commands.push("release"); },
    };
    const run = persistCoachCandidateLedger(chunk, {
      connect: async () => client as Awaited<ReturnType<NonNullable<Parameters<typeof persistCoachCandidateLedger>[1]>["connect"]>>,
    });
    if (fail) await assert.rejects(run, /write failed/);
    else assert.equal(await run, true);
    assert.deepEqual(commands, ["BEGIN", "INSERT INTO coach_candidate_requests", "INSERT INTO coach_candidate_write_minutes", "INSERT INTO coach_candidate_ledger",
      fail ? "ROLLBACK" : "COMMIT", "release"]);
  }
});

test("a nonblocking allowance read reports pending while sharing its original fetch", async () => {
  const { opponentMarketAllowanceWithState } = await import("../src/lib/loadOpponentMarketAllowance.js");
  const previousFetch = globalThis.fetch;
  let resolve!: () => void;
  const fetchBarrier = new Promise<void>(done => { resolve = done; });
  let calls = 0;
  globalThis.fetch = async input => {
    assert.match(String(input), /site\.api\.espn\.com.*\/teams\/984127\/schedule$/);
    calls++;
    await fetchBarrier;
    return Response.json({ events: [] });
  };
  try {
    assert.deepEqual(await opponentMarketAllowanceWithState("nfl", "984127"), { rows: [], state: "pending", positionAllowances: null, positionState: "pending" });
    assert.deepEqual(await opponentMarketAllowanceWithState("nfl", "984127"), { rows: [], state: "pending", positionAllowances: null, positionState: "pending" });
    const settled = opponentMarketAllowanceWithState("nfl", "984127", true);
    resolve();
    assert.deepEqual(await settled, { rows: [], state: "unavailable", positionAllowances: null, positionState: "unavailable" });
    assert.equal(calls, 1);
  } finally {
    resolve();
    await opponentMarketAllowanceWithState("nfl", "984127", true);
    globalThis.fetch = previousFetch;
  }
});

test("ledger token rejects missing, expired, tampered and mismatched credentials", async () => {
  const { mintCoachLedgerToken, verifyCoachLedgerToken, coachLedgerTokenLifetimeSeconds } =
    await import("../src/lib/coachCandidateLedgerToken.js");
  const secret = "local-only-signing-test-secret-32-characters";
  const now = 1_700_000_000_000;
  const token = mintCoachLedgerToken(secret, "coach-1", now);
  assert.equal(verifyCoachLedgerToken(secret, "coach-1", token, now), true);
  assert.equal(verifyCoachLedgerToken(secret, "coach-1", "", now), false);
  assert.equal(verifyCoachLedgerToken(secret, "coach-2", token, now), false);
  assert.equal(verifyCoachLedgerToken(secret, "coach-1", token, now + coachLedgerTokenLifetimeSeconds * 1000), false);
  assert.equal(verifyCoachLedgerToken(secret, "coach-1", token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), now), false);
});

test("the shared minute cap rolls back the receipt and never inserts candidate rows", async () => {
  const { CoachLedgerMinuteLimit, persistCoachCandidateLedger } = await import("../src/lib/coachCandidateLedgerStore.js");
  const chunk = parseCoachCandidateLedgerChunk({ ...envelope, rows: [side] });
  assert.ok(chunk);
  let rolledBack = false;
  const client = {
    async query(sql: string, params?: unknown[]) {
      assert.doesNotMatch(sql, /INSERT INTO coach_candidate_ledger/);
      if (sql.includes("coach_candidate_write_minutes")) {
        assert.deepEqual(params, [2, 10_000]);
        return { rowCount: 0 };
      }
      if (sql === "ROLLBACK") rolledBack = true;
      return { rowCount: 1, rows: [{ priority_rows: 1, sample_rows: 0, aggregate_rows: 0 }] };
    },
    release() {},
  };
  await assert.rejects(persistCoachCandidateLedger(chunk, {
    connect: async () => client as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof persistCoachCandidateLedger>[1]>["connect"]>>,
  }), CoachLedgerMinuteLimit);
  assert.equal(rolledBack, true);
});

test("retention defaults to seven days and permits explicit values from 1 to 30", async () => {
  const { coachLedgerRetentionDays } = await import("../src/lib/coachCandidateLedgerStore.js");
  for (const value of ["", "0", "31", "1.5", "abc"]) assert.equal(coachLedgerRetentionDays(value), 7);
  assert.equal(coachLedgerRetentionDays("1"), 1);
  assert.equal(coachLedgerRetentionDays("30"), 30);
});

test("projects aggregate counts and rejects over-cap entries", () => {
  const aggregate = { gate: "opponent_evidence", reason: "row_thin", market: "player_shots", team: "soccer:ABC", count: 75 };
  const chunk = parseCoachCandidateLedgerChunk({ ...envelope, expectedEntries: 2, rows: [side], aggregates: [aggregate] });
  assert.equal(chunk?.aggregates[0]?.candidate_count, 75);
  assert.equal(parseCoachCandidateLedgerChunk({ ...envelope, expectedEntries: 5001, rows: [side] }), null);
  assert.equal(parseCoachCandidateLedgerChunk({ ...envelope, totalChunks: 51, rows: [side] }), null);
});

test("HTTP requires a Coach session to mint and the correct ledger bearer to ingest", async () => {
  const previousDatabase = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  const express = (await import("express")).default;
  const { default: router } = await import("../src/routes/reliability.js");
  const { mintCoachLedgerToken } = await import("../src/lib/coachCandidateLedgerToken.js");
  const secret = "route-fixture-secret-longer-than-thirty-two-characters";
  const previous = process.env.COACH_LEDGER_HMAC_SECRET;
  process.env.COACH_LEDGER_HMAC_SECRET = secret;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.get("Authorization") === "Bearer fixture-session") {
      Object.assign(req, { auth: () => ({ userId: "fixture-user", tokenType: "session_token", isAuthenticated: true }) });
    }
    next();
  });
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => {
      server.on("listening", resolve).on("error", reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/reliability/coach-candidates`;
    const post = (path: string, body: object, bearer?: string) => fetch(url + path, {
      method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });
    assert.equal((await post("/start", { requestId: envelope.requestId })).status, 401);
    const minted = await post("/start", { requestId: envelope.requestId }, "fixture-session");
    assert.equal(minted.status, 200);
    const { token } = await minted.json() as { token: string };
    const payload = { ...envelope, rows: [side] };
    assert.equal((await post("", payload)).status, 401);
    assert.equal((await post("", payload, mintCoachLedgerToken(secret, envelope.requestId, Date.now() - 601_000))).status, 401);
    assert.equal((await post("", { ...payload, requestId: "another" }, token)).status, 401);
    // An authenticated, matching request reaches validation. No sandbox DB required.
    assert.equal((await post("", { ...payload, version: 2 }, token)).status, 400);
  } finally {
    if (previousDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabase;
    if (previous === undefined) delete process.env.COACH_LEDGER_HMAC_SECRET;
    else process.env.COACH_LEDGER_HMAC_SECRET = previous;
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test("read-only ledger preflight distinguishes missing signing config, tables and database outage", async () => {
  const { coachLedgerReadiness, COACH_LEDGER_TABLES } = await import("../src/lib/coachLedgerReadiness.js");
  const secret = "fixture-only-not-a-real-secret-32bytes";
  assert.deepEqual(await coachLedgerReadiness(async () => COACH_LEDGER_TABLES, secret),
    { signingReady: true, databaseReachable: true, missingTables: [], ready: true });
  assert.equal((await coachLedgerReadiness(async () => COACH_LEDGER_TABLES, "")).ready, false);
  assert.deepEqual((await coachLedgerReadiness(async () => [], secret)).missingTables, COACH_LEDGER_TABLES);
  const down = await coachLedgerReadiness(async () => { throw Error(secret); }, secret);
  assert.equal(down.databaseReachable, false);
  assert.doesNotMatch(JSON.stringify(down), /fixture-only/);
});
