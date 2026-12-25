/** Read-only operator preflight. Never prints configuration values or tokens. */
export const COACH_LEDGER_TABLES = [
  "coach_candidate_requests", "coach_candidate_ledger",
  "coach_candidate_aggregates", "coach_candidate_write_minutes",
] as const;
export async function coachLedgerReadiness(
  query: (names: readonly string[]) => Promise<readonly string[]>,
  secret = process.env.COACH_LEDGER_HMAC_SECRET,
) {
  const signingReady = Boolean(secret && Buffer.byteLength(secret) >= 32);
  try {
    const tables = await query(COACH_LEDGER_TABLES);
    const missingTables = COACH_LEDGER_TABLES.filter(table => !tables.includes(table));
    return { signingReady, databaseReachable: true, missingTables, ready: signingReady && !missingTables.length };
  } catch {
    return { signingReady, databaseReachable: false, missingTables: null, ready: false };
  }
}
