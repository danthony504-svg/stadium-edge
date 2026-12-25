import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coachLedgerReadiness } from "../src/lib/coachLedgerReadiness.js";
import { readCoachCandidateLedger } from "../src/lib/coachCandidateLedgerStore.js";

test("signed ledger upload and read against disposable Postgres", { skip: process.env.COACH_LEDGER_LOCAL_ROUNDTRIP !== "1" }, async () => {
  const dbUrl = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(dbUrl.hostname, "127.0.0.1", "only a disposable loopback database is allowed");
  assert.equal(dbUrl.port, "55439");
  const { pool } = await import("@workspace/db");
  const express = (await import("express")).default;
  const router = (await import("../src/routes/reliability.js")).default;
  try {
    for (const name of ["20261213_create_coach_candidate_ledger.sql", "20261214_harden_coach_candidate_ledger.sql"]) {
      await pool.query(readFileSync("../../lib/db/migrations/" + name, "utf8"));
    }
    const preflight = await coachLedgerReadiness(async names => (await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=ANY($1::text[])", [names])).rows.map(r=>r.table_name));
    assert.equal(preflight.ready, true);
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => {
      if (req.get("Authorization") === "Bearer local-fixture-session") Object.assign(req, { auth: () => ({ userId: "fixture", tokenType: "session_token", isAuthenticated: true }) });
      next();
    });
    app.use("/api", router);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(r => server.once("listening",r));
    try {
      const url = "http://127.0.0.1:" + (server.address() as { port: number }).port + "/api/reliability/coach-candidates";
      const post = (suffix: string, body: object, bearer: string) => fetch(url + suffix, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + bearer }, body: JSON.stringify(body) });
      const requestId = "offline-dec24-ledger-roundtrip";
      const mint = await post("/start", { requestId }, "local-fixture-session");
      assert.equal(mint.status, 200);
      const { token } = await mint.json() as { token: string };
      const rows = [{ candidateKey: 1, sampled: false, stage: "selected", finalGate: "ticket", reason: "seated", qualified: true, seated: true, sport: "nfl", eventId: "evt", athleteId: "19", market: "player_pass_completions", side: "Over", sportsbook: "Book", line: 16.5, odds: -110, opponentEvidence: null }];
      const aggregates = [{ gate: "opponent_evidence", reason: "pack_not_checked", market: "player_pass_completions", team: "nfl:12", count: 80 }];
      const upload = await post("", { version: 3, requestId, terminal: "completed", requested: 10, returned: 1, omittedObservations: 0, chunkIndex: 0, totalChunks: 1, expectedEntries: 2, droppedPriorityRows: 0, droppedAggregateObservations: 0, unsampledEvidence: 80, rows, aggregates }, token);
      assert.ok(upload.ok, "upload status " + upload.status + " " + await upload.text());
      const ledger = await readCoachCandidateLedger(pool, requestId);
      assert.deepEqual(ledger?.qualified_keys, [1]);
      assert.deepEqual(ledger?.seated_keys, [1]);
    } finally { await new Promise<void>((r,j) => server.close(e => e ? j(e) : r())); }
  } finally { await pool.end(); }
});
