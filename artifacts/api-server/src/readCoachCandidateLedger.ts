import { readCoachCandidateLedger } from "./lib/coachCandidateLedgerStore.js";
import { isCoachCandidateRequestId } from "./lib/coachCandidateTracking.js";

const requestId = process.argv[2];
if (!isCoachCandidateRequestId(requestId) || process.argv.length !== 3) {
  console.error("Usage: pnpm coach:ledger <request-id>");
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
