import { logger } from "./logger.js";
import type { parseCoachFunnelRecord } from "./coachFunnelContract.js";

export async function persistCoachFunnel(
  record: NonNullable<ReturnType<typeof parseCoachFunnelRecord>>,
  now = new Date(),
): Promise<void> {
  const { pool } = await import("@workspace/db");
  const utcDay = now.toISOString().slice(0, 10);
  const result = await pool.query(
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
  );
  if (result.rowCount && !record.reconciled) {
    logger.error({
      requestId: record.requestId, remainder: record.remainder,
      unreconciledCohorts: record.cohorts.filter(row => row.remainder !== 0)
        .map(({ sport, marketType, lineKind, remainder }) => ({ sport, marketType, lineKind, remainder })),
    }, "Coach funnel failed reconciliation");
  }
}

// Provisional retention for review. The cap is enforced on each cleanup run.
export async function pruneCoachFunnels(
  now = new Date(),
  { maxAgeDays = 7, maxRows = 10_000 } = {},
): Promise<number> {
  const { pool } = await import("@workspace/db");
  const cutoff = new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString();
  const result = await pool.query(
    `WITH ranked AS (
       SELECT key, value->>'receivedAt' AS received_at,
              row_number() OVER (ORDER BY value->>'receivedAt' DESC, key DESC) AS position
       FROM public.app_kv
       WHERE key >= 'ops:coach-funnel:' AND key < 'ops:coach-funnel;'
     )
     DELETE FROM public.app_kv AS stored USING ranked
     WHERE stored.key = ranked.key AND (ranked.received_at < $1 OR ranked.position > $2)`,
    [cutoff, maxRows],
  );
  return result.rowCount ?? 0;
}
