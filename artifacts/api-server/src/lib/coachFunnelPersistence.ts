import { logger } from "./logger.js";
import type { parseCoachFunnelRecord } from "./coachFunnelContract.js";

const FUNNEL_MAX_ROWS = 10_000;
const FUNNEL_RETENTION_DAYS = 7;
const retentionCutoff = (now: Date, maxAgeDays = FUNNEL_RETENTION_DAYS) =>
  new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString();

export async function persistCoachFunnel(
  record: NonNullable<ReturnType<typeof parseCoachFunnelRecord>>,
  now = new Date(),
  maxRows = FUNNEL_MAX_ROWS,
): Promise<"accepted" | "capacity"> {
  const { pool } = await import("@workspace/db");
  const utcDay = now.toISOString().slice(0, 10);
  const client = await pool.connect();
  let counted: number | null;
  try {
    await client.query("BEGIN");
    // Serialize capacity admission across API instances. Count after acquiring
    // the lock so each transaction sees the preceding committed insert.
    await client.query("SELECT pg_advisory_xact_lock(641018, 1)");
    // Expire before admission so stale requests cannot exhaust the row cap,
    // even when the notification service has been down.
    await client.query(
      `DELETE FROM public.app_kv
       WHERE starts_with(key, 'ops:coach-funnel:') AND value->>'receivedAt' < $1`,
      [retentionCutoff(now)],
    );
    const key = `ops:coach-funnel:${record.requestId}`;
    const { rows: [state] } = await client.query<{ duplicate: boolean; full: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM public.app_kv WHERE key = $1) AS duplicate,
              EXISTS (SELECT 1 FROM public.app_kv WHERE starts_with(key, 'ops:coach-funnel:')
                      OFFSET $2 LIMIT 1) AS full`,
      [key, maxRows - 1],
    );
    if (state.duplicate || state.full) {
      await client.query("COMMIT");
      return state.duplicate ? "accepted" : "capacity";
    }
    counted = (await client.query(
    `WITH written AS (
       INSERT INTO public.app_kv(key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT(key) DO NOTHING RETURNING key
     )
     INSERT INTO public.app_kv(key, value)
     SELECT $3, '1'::jsonb FROM written WHERE $4::boolean
     ON CONFLICT(key) DO UPDATE SET
       value = to_jsonb((app_kv.value #>> '{}')::bigint + 1), updated_at = now()`,
    [`ops:coach-funnel:${record.requestId}`, JSON.stringify({ ...record, receivedAt: now.toISOString() }),
      `ops:odds-daily:${utcDay}:unreconciledCoachFunnels`, !record.reconciled],
    )).rowCount;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (counted && !record.reconciled) {
    logger.error({
      requestId: record.requestId, remainder: record.remainder, unsettledQuotes: record.unsettledQuotes,
      ...(record.delivery ? { delivery: record.delivery } : {}),
      unreconciledCohorts: record.cohorts.filter(row => row.remainder !== 0)
        .map(({ sport, marketType, lineKind, remainder }) => ({ sport, marketType, lineKind, remainder })),
    }, "Coach funnel failed reconciliation");
  }
  return "accepted";
}

// Provisional retention for review. The cap is enforced on each cleanup run.
export async function pruneCoachFunnels(
  now = new Date(),
  { maxAgeDays = FUNNEL_RETENTION_DAYS, maxRows = FUNNEL_MAX_ROWS } = {},
): Promise<number> {
  const { pool } = await import("@workspace/db");
  const cutoff = retentionCutoff(now, maxAgeDays);
  const result = await pool.query(
    `WITH ranked AS (
       SELECT key, value->>'receivedAt' AS received_at,
              row_number() OVER (ORDER BY value->>'receivedAt' DESC, key DESC) AS position
       FROM public.app_kv
       WHERE starts_with(key, 'ops:coach-funnel:')
     )
     DELETE FROM public.app_kv AS stored USING ranked
     WHERE stored.key = ranked.key AND (ranked.received_at < $1 OR ranked.position > $2)`,
    [cutoff, maxRows],
  );
  return result.rowCount ?? 0;
}
