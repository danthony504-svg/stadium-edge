import type { PoolClient } from "@workspace/db";
import type { parseCoachCandidateLedgerChunk } from "./coachCandidateTracking.js";

type Chunk = NonNullable<ReturnType<typeof parseCoachCandidateLedgerChunk>>;

export async function persistCoachCandidateLedger(
  chunk: Chunk,
  db?: { connect: () => Promise<Pick<PoolClient, "query" | "release">> },
) {
  const client = await (db ?? (await import("@workspace/db")).pool).connect();
  try {
    await client.query("BEGIN");
    const receipt = await client.query(
      `INSERT INTO coach_candidate_requests AS r
        (request_id, terminal, requested, returned, total_chunks, omitted_observations, received_chunks)
       VALUES ($1, $2, $3, $4, $5, $6, ARRAY[$7::smallint])
       ON CONFLICT (request_id) DO UPDATE SET received_chunks = array_append(r.received_chunks, $7::smallint)
       WHERE r.expires_at > now() AND r.terminal = $2 AND r.requested = $3 AND r.returned = $4
         AND r.total_chunks = $5 AND r.omitted_observations = $6 AND NOT ($7 = ANY(r.received_chunks))
       RETURNING request_id`,
      [chunk.requestId, chunk.terminal, chunk.requested, chunk.returned, chunk.totalChunks,
        chunk.omittedObservations, chunk.chunkIndex],
    );
    if (receipt.rowCount) {
      await client.query(
        `INSERT INTO coach_candidate_ledger
          (request_id, candidate_key, stage, final_gate, reason, qualified, seated, identity, opponent_evidence)
         SELECT $1, candidate.* FROM jsonb_to_recordset($2::jsonb) AS candidate(
           candidate_key integer, stage text, final_gate text, reason text, qualified boolean,
           seated boolean, identity jsonb, opponent_evidence jsonb)`,
        [chunk.requestId, JSON.stringify(chunk.rows)],
      );
    } else {
      const repeat = await client.query(
        `SELECT 1 FROM coach_candidate_requests WHERE request_id = $1 AND expires_at > now()
         AND terminal = $2 AND requested = $3 AND returned = $4 AND total_chunks = $5
         AND omitted_observations = $6 AND $7 = ANY(received_chunks)`,
        [chunk.requestId, chunk.terminal, chunk.requested, chunk.returned, chunk.totalChunks,
          chunk.omittedObservations, chunk.chunkIndex],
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
  return result.rowCount ?? 0;
}

export async function readCoachCandidateLedger(client: Pick<PoolClient, "query">, requestId: string) {
  const result = await client.query(
    `SELECT r.request_id, r.terminal, r.requested, r.returned, r.omitted_observations, r.expires_at,
       r.total_chunks, r.received_chunks,
       cardinality(r.received_chunks) = r.total_chunks AND r.omitted_observations = 0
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
