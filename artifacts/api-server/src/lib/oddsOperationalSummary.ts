import type { PoolClient } from "@workspace/db";
import { logger } from "./logger.js";

const prefix = "ops:odds-daily:";
const startPrefix = "coach-start:";
const dayMs = 86_400_000;
type Counter = "cacheLookups" | "cacheMisses" | "budgetBlocks" | "groundingFailures";
const counters: Counter[] = ["cacheLookups", "cacheMisses", "budgetBlocks", "groundingFailures"];
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

type CoachStartBucket = {
  sport: string;
  utcHour: number;
  signedIn: number;
  guest: number;
  ledgersReceived: number | null;
};

type CoachRequestStarts = {
  signedIn: number;
  guest: number;
  total: number;
  ledgersReceived: number | null;
  ledgerCoverage: "available" | "schema_missing";
  bySportUtcHour: CoachStartBucket[];
};

export function countOddsOperationalEvent(counter: Counter, now = new Date()): void {
  void import("@workspace/db").then(({ pool }) => pool.query(
    `INSERT INTO public.app_kv(key, value) VALUES($1, '1'::jsonb)
     ON CONFLICT(key) DO UPDATE SET
       value = to_jsonb((app_kv.value #>> '{}')::bigint + 1), updated_at = now()`,
    [`${prefix}${utcDay(now)}:${counter}`],
  )).catch(() => logger.warn({ counter }, "odds operational counter write failed"));
}

/** Dedupe retransmissions without folding unrelated requests or retaining a user identity. */
export async function recordCoachRequestStart(
  start: { requestId: string; sport: string; startedAt: Date },
  signedIn: boolean,
  database?: Pick<PoolClient, "query">,
): Promise<boolean> {
  const pool = database ?? (await import("@workspace/db")).pool;
  const { rowCount } = await pool.query(
    `INSERT INTO public.app_kv(key, value) VALUES($1, $2::jsonb)
     ON CONFLICT(key) DO NOTHING`,
    [`${prefix}${utcDay(start.startedAt)}:${startPrefix}${start.requestId}`, JSON.stringify({
      sport: start.sport, utcHour: start.startedAt.getUTCHours(), signedIn,
    })],
  );
  return rowCount === 1;
}

export async function saveDailyOddsOperationalSummary(database: Pick<PoolClient, "query">, day: string) {
  const key = `${prefix}${day}:`;
  // The independent odds counters must remain reportable before the optional
  // candidate-ledger migration is applied. An absent ledger is unknown, not zero.
  const schema = await database.query<{ ledger_available: boolean }>(
    "SELECT to_regclass('public.coach_candidate_requests') IS NOT NULL AS ledger_available",
  );
  const ledgerAvailable = schema.rows[0]?.ledger_available;
  if (typeof ledgerAvailable !== "boolean") throw new Error("ledger_schema_check_failed");
  const ledgerCount = ledgerAvailable ? 'count(l.request_id)' : 'NULL::bigint';
  const ledgerJoin = ledgerAvailable
    ? 'LEFT JOIN public.coach_candidate_requests l ON l.request_id = substr(s.key, length($4) + 1)'
    : '';
  const totalLedgers = ledgerAvailable ? 'coalesce(sum("ledgersReceived"), 0)' : 'NULL::bigint';
  const ledgerCoverage = ledgerAvailable ? 'available' : 'schema_missing';
  const { rows } = await database.query<{ value: Record<Counter, number> & { coachRequestStarts: CoachRequestStarts } }>(
    `WITH coach_buckets AS (
       SELECT s.value->>'sport' AS sport, (s.value->>'utcHour')::int AS "utcHour",
         count(*) FILTER (WHERE (s.value->>'signedIn')::boolean) AS "signedIn",
         count(*) FILTER (WHERE NOT (s.value->>'signedIn')::boolean) AS guest,
         ${ledgerCount} AS "ledgersReceived"
       FROM public.app_kv s
       ${ledgerJoin}
       WHERE s.key LIKE $4 || '%'
       GROUP BY 1, 2
     ), coach AS (
       SELECT jsonb_build_object(
         'signedIn', coalesce(sum("signedIn"), 0),
         'guest', coalesce(sum(guest), 0),
         'total', coalesce(sum("signedIn" + guest), 0),
         'ledgersReceived', ${totalLedgers},
         'ledgerCoverage', '${ledgerCoverage}',
         'bySportUtcHour', coalesce(jsonb_agg(to_jsonb(coach_buckets) ORDER BY "utcHour", sport), '[]'::jsonb)
       ) AS value FROM coach_buckets
     )
     INSERT INTO public.app_kv(key, value)
     SELECT $1, jsonb_object_agg(counter, coalesce(app_kv.value, '0'::jsonb))
       || jsonb_build_object('coachRequestStarts', (SELECT value FROM coach))
     FROM unnest($3::text[]) AS counts(counter)
     LEFT JOIN public.app_kv ON app_kv.key = $2 || counter
     ON CONFLICT(key) DO NOTHING RETURNING value`,
    [`${key}summary`, key, counters, `${key}${startPrefix}`],
  );
  return rows[0]?.value;
}

export async function logDailyOddsOperationalSummary(now = new Date()): Promise<void> {
  const day = utcDay(new Date(now.getTime() - dayMs));
  try {
    const { pool } = await import("@workspace/db");
    const summary = await saveDailyOddsOperationalSummary(pool, day);
    if (!summary) return;
    logger.info({ utcDay: day, ...summary }, "odds operational daily summary");
    await pool.query("DELETE FROM public.app_kv WHERE key >= $1 AND key < $2", [
      prefix, `${prefix}${utcDay(new Date(now.getTime() - 30 * dayMs))}`,
    ]);
  } catch (error) {
    // SQLSTATE is useful for diagnosing schema/permission failures without
    // logging raw SQL, error details, connection strings or credentials.
    const code = (error as { code?: unknown } | null)?.code;
    const sqlState = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
    logger.warn({ utcDay: day, sqlState }, "odds operational daily summary failed");
  }
}
