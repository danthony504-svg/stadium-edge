import type { PoolClient } from "@workspace/db";
import { coachLedgerLimits, type parseCoachCandidateLedgerChunk } from "./coachCandidateTracking.js";

type Chunk = NonNullable<ReturnType<typeof parseCoachCandidateLedgerChunk>>;

export function coachLedgerRetentionDays(config = process.env.COACH_LEDGER_RETENTION_DAYS): number {
  const days = Number(config);
  return Number.isSafeInteger(days) && days >= 1 && days <= 30 ? days : 7;
}

export class CoachLedgerMinuteLimit extends Error {}
export class CoachLedgerRequestLimit extends Error {}

async function reserveCoachLedgerRows(client: Pick<PoolClient, "query">, count: number) {
  if (!count) return;
  const reservation = await client.query(
    `INSERT INTO coach_candidate_write_minutes AS m (minute_start, row_count)
     VALUES (date_trunc('minute', clock_timestamp()), $1::integer)
     ON CONFLICT (minute_start) DO UPDATE SET row_count = m.row_count + EXCLUDED.row_count
     WHERE m.row_count + EXCLUDED.row_count <= $2 RETURNING minute_start`,
    [count, coachLedgerLimits.rowsPerMinute],
  );
  if (!reservation.rowCount) throw new CoachLedgerMinuteLimit();
}

export async function persistCoachCandidateLedger(
  chunk: Chunk,
  db?: { connect: () => Promise<Pick<PoolClient, "query" | "release">> },
) {
  const client = await (db ?? (await import("@workspace/db")).pool).connect();
  try {
    await client.query("BEGIN");
    const samples = chunk.rows.filter(row => row.sampled).length;
    const priority = chunk.rows.length - samples;
    const metadata = [chunk.requestId, chunk.terminal, chunk.requested, chunk.returned, chunk.totalChunks,
      chunk.omittedObservations, chunk.chunkIndex, chunk.droppedPriorityRows, chunk.droppedAggregateObservations,
      chunk.unsampledEvidence, chunk.expectedEntries];
    const receipt = await client.query(
      `INSERT INTO coach_candidate_requests AS r
        (request_id, terminal, requested, returned, total_chunks, omitted_observations, received_chunks,
         dropped_priority_rows, dropped_aggregate_observations, unsampled_evidence, expected_entries, priority_rows,
         sample_rows, aggregate_rows, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY[$7::smallint], $8, $9, $10, $11, $12, $13, $14,
         now() + make_interval(days => $15::integer))
       ON CONFLICT (request_id) DO UPDATE SET
         received_chunks = array_append(r.received_chunks, $7::smallint),
         priority_rows = r.priority_rows + EXCLUDED.priority_rows,
         sample_rows = r.sample_rows + EXCLUDED.sample_rows,
         aggregate_rows = r.aggregate_rows + EXCLUDED.aggregate_rows
       WHERE r.expires_at > now() AND r.terminal = $2 AND r.requested = $3 AND r.returned = $4
         AND r.total_chunks = $5 AND r.omitted_observations = $6 AND NOT ($7 = ANY(r.received_chunks))
         AND r.dropped_priority_rows = $8 AND r.dropped_aggregate_observations = $9 AND r.unsampled_evidence = $10 AND r.expected_entries = $11
       RETURNING priority_rows, sample_rows, aggregate_rows`,
      [...metadata, priority, samples, chunk.aggregates.length, coachLedgerRetentionDays()],
    );
    if (receipt.rowCount) {
      const counts = receipt.rows[0];
      if (counts.priority_rows > coachLedgerLimits.priority || counts.sample_rows > coachLedgerLimits.samples
        || counts.aggregate_rows > coachLedgerLimits.aggregates) throw new CoachLedgerRequestLimit();

      await reserveCoachLedgerRows(client, 1 + chunk.rows.length + chunk.aggregates.length);
      if (chunk.rows.length) await client.query(
        `INSERT INTO coach_candidate_ledger
          (request_id, candidate_key, stage, final_gate, reason, qualified, seated, sampled, identity, opponent_evidence)
         SELECT $1, candidate.* FROM jsonb_to_recordset($2::jsonb) AS candidate(
           candidate_key integer, stage text, final_gate text, reason text, qualified boolean,
           seated boolean, sampled boolean, identity jsonb, opponent_evidence jsonb)`,
        [chunk.requestId, JSON.stringify(chunk.rows)],
      );
      if (samples) {
        const excessive = await client.query(
          `SELECT 1 FROM coach_candidate_ledger WHERE request_id = $1 AND sampled
           GROUP BY final_gate, reason HAVING count(*) > $2 LIMIT 1`,
          [chunk.requestId, coachLedgerLimits.perReasonSamples],
        );
        if (excessive.rowCount) throw new CoachLedgerRequestLimit();
      }
      if (chunk.aggregates.length) await client.query(
        `INSERT INTO coach_candidate_aggregates (request_id, gate, reason, market, team, candidate_count)
         SELECT $1, grouped.* FROM jsonb_to_recordset($2::jsonb) AS grouped(
           gate text, reason text, market text, team text, candidate_count integer)`,
        [chunk.requestId, JSON.stringify(chunk.aggregates)],
      );
    } else {
      const repeat = await client.query(
        `SELECT 1 FROM coach_candidate_requests WHERE request_id = $1 AND expires_at > now()
         AND terminal = $2 AND requested = $3 AND returned = $4 AND total_chunks = $5
         AND omitted_observations = $6 AND $7 = ANY(received_chunks)
         AND dropped_priority_rows = $8 AND dropped_aggregate_observations = $9 AND unsampled_evidence = $10 AND expected_entries = $11`,
        metadata,
      );
      if (!repeat.rowCount) { await client.query("ROLLBACK"); return false; }
    }
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function pruneCoachCandidateLedger() {
  const { pool } = await import("@workspace/db");
  const result = await pool.query("DELETE FROM coach_candidate_requests WHERE expires_at <= now()");
  await pool.query("DELETE FROM coach_candidate_write_minutes WHERE minute_start < now() - interval '1 day'");
  return result.rowCount ?? 0;
}

export async function readCoachCandidateLedger(client: Pick<PoolClient, "query">, requestId: string) {
  const result = await client.query(
    `SELECT r.request_id, r.terminal, r.requested, r.returned, r.omitted_observations, r.expires_at,
       r.total_chunks, r.received_chunks, r.dropped_priority_rows, r.dropped_aggregate_observations,
       r.unsampled_evidence, r.priority_rows, r.sample_rows, r.aggregate_rows, r.expected_entries,
       r.expected_entries - (r.priority_rows + r.sample_rows + r.aggregate_rows) AS missing_entries,
       COALESCE((SELECT jsonb_agg(to_jsonb(a) - 'request_id' ORDER BY a.gate, a.reason, a.market, a.team)
         FROM coach_candidate_aggregates a WHERE a.request_id = r.request_id), '[]') AS aggregates,
       cardinality(r.received_chunks) = r.total_chunks AND r.omitted_observations = 0
         AND r.dropped_priority_rows = 0 AND r.dropped_aggregate_observations = 0
         AND count(l.candidate_key) FILTER (WHERE l.seated) = r.returned AS complete,
       COALESCE(jsonb_agg(l.candidate_key ORDER BY l.candidate_key) FILTER (WHERE l.qualified), '[]') AS qualified_keys,
       COALESCE(jsonb_agg(l.candidate_key ORDER BY l.candidate_key) FILTER (WHERE l.seated), '[]') AS seated_keys,
       COALESCE(jsonb_agg(to_jsonb(l) - 'request_id' ORDER BY l.candidate_key)
         FILTER (WHERE l.candidate_key IS NOT NULL), '[]') AS rows
     FROM coach_candidate_requests r LEFT JOIN coach_candidate_ledger l USING (request_id)
     WHERE r.request_id = $1 AND r.expires_at > now() GROUP BY r.request_id`, [requestId],
  );
  return result.rows[0] ?? null;
}
