import test from "node:test";
import assert from "node:assert/strict";
import { parseCoachCandidateLedgerChunk } from "../src/lib/coachCandidateTracking.js";
import { readCoachCandidateLedger } from "../src/lib/coachCandidateLedgerStore.js";

const evidence = { opponentTeamId: "12", mappingResult: "resolved", packState: "loaded",
  allowanceKey: "player_shots", rowLookup: "thin", sampleCount: 2, requiredMinimum: 3, secret: "discard" };
const side = { candidateKey: 1, stage: "grading", finalGate: "opponent_evidence", reason: "row_thin",
  qualified: false, seated: false, sport: "soccer", eventId: "evt", athleteId: "19", market: "player_shots",
  side: "Over", sportsbook: "Book", line: 2.5, odds: -110, opponentEvidence: evidence, raw: "discard" };
const envelope = { version: 2, requestId: "greenfield-1", terminal: "completed", requested: 7,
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
        return { rowCount: 1 };
      },
      release() { commands.push("release"); },
    };
    const run = persistCoachCandidateLedger(chunk, {
      connect: async () => client as Awaited<ReturnType<NonNullable<Parameters<typeof persistCoachCandidateLedger>[1]>["connect"]>>,
    });
    if (fail) await assert.rejects(run, /write failed/);
    else assert.equal(await run, true);
    assert.deepEqual(commands, ["BEGIN", "INSERT INTO coach_candidate_requests", "INSERT INTO coach_candidate_ledger",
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
    assert.deepEqual(await opponentMarketAllowanceWithState("nfl", "984127"), { rows: [], state: "pending" });
    assert.deepEqual(await opponentMarketAllowanceWithState("nfl", "984127"), { rows: [], state: "pending" });
    const settled = opponentMarketAllowanceWithState("nfl", "984127", true);
    resolve();
    assert.deepEqual(await settled, { rows: [], state: "settled" });
    assert.equal(calls, 1);
  } finally {
    resolve();
    globalThis.fetch = previousFetch;
  }
});
