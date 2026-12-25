import { readCoachCandidateLedger } from "./lib/coachCandidateLedgerStore.js";
import { isCoachCandidateRequestId } from "./lib/coachCandidateTracking.js";

import { coachLedgerReadiness } from "./lib/coachLedgerReadiness.js";

const requestId = process.argv[2];
if (requestId === "--preflight" && process.argv.length === 3) {
  const result = await coachLedgerReadiness(async names => {
    const { pool } = await import("@workspace/db");
    try {
      const found = await pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ANY($1::text[])", [names]);
      return found.rows.map(row => row.table_name);
    } finally { await pool.end(); }
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ready) process.exitCode = 1;
} else if (!isCoachCandidateRequestId(requestId) || process.argv.length !== 3) {
  console.error("Usage: pnpm coach:ledger <request-id> | --preflight");
  process.exitCode = 2;
} else {
  try {
    const { pool } = await import("@workspace/db");
    try {
      const ledger = await readCoachCandidateLedger(pool, requestId);
      if (ledger) console.log(JSON.stringify(ledger, null, 2));
      else {
        console.error("No unexpired candidate ledger for this request. Possible causes include a guest request, failed token minting, a missing signing secret, an upload cap being reached, or a Postgres outage.");
        process.exitCode = 1;
      }
    } finally {
      await pool.end();
    }
  } catch {
    console.error("Could not read candidate ledger. Check the database connection and ledger migration.");
    process.exitCode = 1;
  }
}
