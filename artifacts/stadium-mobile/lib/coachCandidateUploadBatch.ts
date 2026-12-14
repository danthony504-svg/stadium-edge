import type { CandidateReport, CandidateRow } from "./coachCandidateTracking.ts";

const MAX_PRIORITY_ROWS = 4000;
const MAX_AGGREGATES = 800;
const MAX_SAMPLES = 200;
const MAX_SAMPLES_PER_REASON = 20;
const CHUNK_SIZE = 100;

function priority(row: CandidateRow): number {
  if (row.disposition === "selected") return 4;
  if (row.qualified) return 3;
  const last = row.observations.at(-1)!;
  if (last.stage === "delivery_blocked" || last.finalGate === "quote_freshness"
    || last.finalGate === "ticket_constraint") return 2;
  return row.evidencePassed ? 1 : 0;
}

function project(row: CandidateRow, sampled: boolean) {
  const last = row.observations.at(-1)!;
  const qualificationOnly = row.qualified && last.reason === "qualified_for_staging";
  return {
    candidateKey: row.candidateId, stage: last.stage, finalGate: qualificationOnly ? "seating" : last.finalGate,
    reason: qualificationOnly ? "qualified_no_seat_observed" : last.reason, sampled,
    qualified: row.qualified, seated: row.disposition === "selected",
    sport: row.sport, eventId: row.eventId, athleteId: row.athleteId, market: row.market, side: row.side,
    sportsbook: row.sportsbook, line: row.line, odds: row.odds,
    opponentEvidence: row.opponentEvidence ? {
      ...row.opponentEvidence,
      allowanceKey: row.opponentEvidence.allowanceKey.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 96),
    } : null,
  };
}

type Aggregate = { gate: string; reason: string; market: string; team: string; count: number };
type Row = ReturnType<typeof project>;

export function buildCoachCandidateChunks(report: CandidateReport) {
  const ranked = report.rows.filter(row => priority(row) > 0).sort((a, b) => priority(b) - priority(a));
  const retained = ranked.slice(0, MAX_PRIORITY_ROWS);
  const aggregates = new Map<string, Aggregate>();
  const samplesByReason = new Map<string, number>();
  const samples: Row[] = [];
  let droppedAggregateObservations = 0;
  let unsampledEvidence = 0;
  for (const row of report.rows) {
    if (priority(row)) continue;
    const { finalGate: gate, reason } = row.observations.at(-1)!;
    const team = (row.team ? `${row.sport}:${row.team}` : row.opponentEvidence?.opponentTeamId
      ? `${row.sport}:opp:${row.opponentEvidence.opponentTeamId}` : `${row.sport}:unknown`).slice(0, 96);
    const key = JSON.stringify([gate, reason, row.market, team]);
    const existing = aggregates.get(key);
    if (existing) existing.count++;
    else if (aggregates.size < MAX_AGGREGATES) aggregates.set(key, { gate, reason, market: row.market, team, count: 1 });
    else droppedAggregateObservations++;

    if (!row.opponentEvidence) continue;
    const sampleKey = JSON.stringify([gate, reason]);
    const count = samplesByReason.get(sampleKey) ?? 0;
    if (samples.length >= MAX_SAMPLES || count >= MAX_SAMPLES_PER_REASON) {
      unsampledEvidence++;
      continue;
    }
    samplesByReason.set(sampleKey, count + 1);
    samples.push(project(row, true));
  }

  const items: Array<Row | Aggregate> = [...retained.map(row => project(row, false)), ...aggregates.values(), ...samples];
  const totalChunks = Math.max(1, Math.ceil(items.length / CHUNK_SIZE));
  return Array.from({ length: totalChunks }, (_, chunkIndex) => {
    const batch = items.slice(chunkIndex * CHUNK_SIZE, (chunkIndex + 1) * CHUNK_SIZE);
    return {
      version: 3, requestId: report.requestId, terminal: report.terminal, requested: report.requested,
      returned: report.returned, omittedObservations: report.omittedObservations, chunkIndex, totalChunks,
      expectedEntries: items.length, droppedPriorityRows: ranked.length - retained.length, droppedAggregateObservations, unsampledEvidence,
      rows: batch.filter((item): item is Row => "candidateKey" in item),
      aggregates: batch.filter((item): item is Aggregate => "count" in item),
    };
  });
}
