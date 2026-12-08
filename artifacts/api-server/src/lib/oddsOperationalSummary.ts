import { pruneCoachFunnels } from "./coachFunnelPersistence.js";
import { logger } from "./logger.js";

const prefix = "ops:odds-daily:";
type Counter = "cacheLookups" | "cacheMisses" | "budgetBlocks" | "groundingFailures" | "unreconciledCoachFunnels";
const counters: Counter[] = ["cacheLookups", "cacheMisses", "budgetBlocks", "groundingFailures", "unreconciledCoachFunnels"];
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

export function countOddsOperationalEvent(counter: Counter, now = new Date()): void {
  void import("@workspace/db").then(({ pool }) => pool.query(
    `INSERT INTO public.app_kv(key, value) VALUES($1, '1'::jsonb)
     ON CONFLICT(key) DO UPDATE SET
       value = to_jsonb((app_kv.value #>> '{}')::bigint + 1), updated_at = now()`,
    [`${prefix}${utcDay(now)}:${counter}`],
  )).catch(() => logger.warn({ counter }, "odds operational counter write failed"));
}

export async function logDailyOddsOperationalSummary(now = new Date()): Promise<void> {
  const day = utcDay(new Date(now.getTime() - 86_400_000));
  const key = `${prefix}${day}:`;
  try {
    const { pool } = await import("@workspace/db");
    const { rows } = await pool.query<{ value: Record<Counter, number> }>(
      `INSERT INTO public.app_kv(key, value)
       SELECT $1, jsonb_object_agg(counter, coalesce(app_kv.value, '0'::jsonb))
       FROM unnest($3::text[]) AS counts(counter)
       LEFT JOIN public.app_kv ON app_kv.key = $2 || counter
       ON CONFLICT(key) DO NOTHING RETURNING value`,
      [`${key}summary`, key, counters],
    );
    if (process.env.COACH_FUNNEL_WRITES_ENABLED === "1") await pruneCoachFunnels(now);
    if (!rows[0]) return;
    logger.info({ utcDay: day, ...rows[0].value }, "odds operational daily summary");
    await pool.query("DELETE FROM public.app_kv WHERE key >= $1 AND key < $2", [
      prefix, `${prefix}${utcDay(new Date(now.getTime() - 30 * 86_400_000))}`,
    ]);
  } catch {
    logger.warn({ utcDay: day }, "odds operational daily summary failed");
  }
}
