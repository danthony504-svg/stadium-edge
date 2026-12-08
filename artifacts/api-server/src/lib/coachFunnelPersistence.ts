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
