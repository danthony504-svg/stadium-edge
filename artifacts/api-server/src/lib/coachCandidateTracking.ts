const stages = new Set(['posted', 'eligible', 'scope_excluded', 'simulation', 'grading', 'delivery_blocked', 'selected', 'not_evaluated']);
const dispositions = new Set(['selected', 'excluded', 'evaluated_not_selected', 'evaluation_incomplete', 'not_evaluated']);
const terminals = new Set(['completed', 'timed_out', 'cancelled', 'error']);
const integer = (v: unknown, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const code = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && /^[a-zA-Z0-9_.:-]*$/.test(v);
/** Strict projection: no names, user asks, arbitrary errors, or provider payloads. */
export function parseCoachCandidateChunk(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Record<string, any>;
  if (b.version !== 1 || !code(b.requestId, 100) || !b.requestId || !terminals.has(b.terminal)
    || !integer(b.requested, 15) || !integer(b.returned, 15) || !integer(b.omittedObservations, 1_000_000)
    || !integer(b.totalChunks, 40) || b.totalChunks < 1 || !integer(b.chunkIndex, 39) || b.chunkIndex >= b.totalChunks
    || b.coverage !== 'observed_pipeline_candidates' || !Array.isArray(b.rows) || b.rows.length > 100) return null;
  const seen = new Set<number>();
  const rows = [];
  for (const r of b.rows) {
    if (!r || !integer(r.candidateId, 1000) || r.candidateId < 1 || seen.has(r.candidateId)
      || (r.kind !== 'prop' && r.kind !== 'game_line') || !dispositions.has(r.disposition)
      || !['sport', 'eventId', 'athleteId', 'market', 'side', 'selection', 'game', 'sportsbook'].every(k => code(r[k], 96))
      || !(r.line === null || (typeof r.line === 'number' && Number.isFinite(r.line)))
      || !(r.odds === null || (typeof r.odds === 'number' && Number.isFinite(r.odds)))
      || !integer(r.omittedTransitions, 1_000_000) || !Array.isArray(r.observations) || r.observations.length < 1 || r.observations.length > 8) return null;
    const observations = [];
    for (const o of r.observations) {
      if (!o || !stages.has(o.stage) || !code(o.reason, 240)) return null;
      observations.push({ stage: o.stage as string, reason: o.reason as string });
    }
    seen.add(r.candidateId);
    rows.push({ candidateId: r.candidateId as number, kind: r.kind as string, sport: r.sport as string,
      eventId: r.eventId as string, athleteId: r.athleteId as string, market: r.market as string,
      selection: r.selection as string, game: r.game as string, sportsbook: r.sportsbook as string, side: r.side as string, line: r.line as number | null, odds: r.odds as number | null,
      disposition: r.disposition as string, omittedTransitions: r.omittedTransitions as number, observations });
  }
  return { version: 1, requestId: b.requestId as string, terminal: b.terminal as string, requested: b.requested as number,
    returned: b.returned as number, omittedObservations: b.omittedObservations as number, chunkIndex: b.chunkIndex as number,
    totalChunks: b.totalChunks as number, coverage: 'observed_pipeline_candidates', evidenceSource: 'client_reported', rows };
}

const has = (value: unknown, allowed: string[]) => typeof value === "string" && allowed.includes(value);
const nullableCount = (value: unknown) => value === null || integer(value, 100_000);

export function isCoachCandidateRequestId(value: unknown): value is string {
  return code(value, 100) && !!value;
}

export const coachLedgerLimits = { priority: 4000, aggregates: 800, samples: 200, perReasonSamples: 20,
  chunks: 50, perChunk: 100, rowsPerMinute: 10_000 } as const;

/** Validate and project v3 telemetry before persistence. Ignore unrecognized fields. */
export function parseCoachCandidateLedgerChunk(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const b = raw as Record<string, any>;
  if (b.version !== 3 || !isCoachCandidateRequestId(b.requestId) || !terminals.has(b.terminal)
    || !integer(b.requested, 15) || !integer(b.returned, 15) || !integer(b.omittedObservations, 1_000_000)
    || !integer(b.totalChunks, coachLedgerLimits.chunks) || b.totalChunks < 1 || !integer(b.chunkIndex, coachLedgerLimits.chunks - 1) || b.chunkIndex >= b.totalChunks
    || !["droppedPriorityRows", "droppedAggregateObservations", "unsampledEvidence"].every(k => integer(b[k], 1_000_000))
    || !Array.isArray(b.rows) || !Array.isArray(b.aggregates)
    || !integer(b.expectedEntries, coachLedgerLimits.chunks * coachLedgerLimits.perChunk)
    || b.rows.length + b.aggregates.length !== Math.min(coachLedgerLimits.perChunk,
      Math.max(0, b.expectedEntries - b.chunkIndex * coachLedgerLimits.perChunk))
    || b.totalChunks !== Math.max(1, Math.ceil(b.expectedEntries / coachLedgerLimits.perChunk))) return null;
  const seen = new Set<number>();
  const rows = [];
  for (const r of b.rows) {
    if (!r || !integer(r.candidateKey, 50_000) || r.candidateKey < 1 || seen.has(r.candidateKey)
      || !stages.has(r.stage) || !code(r.finalGate, 50) || !code(r.reason, 240)
      || typeof r.sampled !== "boolean" || (r.sampled && (r.qualified || r.seated || !r.opponentEvidence))
      || typeof r.qualified !== "boolean" || typeof r.seated !== "boolean" || (r.seated && !r.qualified)
      || !['sport', 'eventId', 'athleteId', 'market', 'side', 'sportsbook'].every(k => code(r[k], 96))
      || ![r.line, r.odds].every(v => v === null || (typeof v === "number" && Number.isFinite(v)))) return null;
    const e = r.opponentEvidence;
    if (e !== null && (!e || !has(e.mappingResult, ["resolved", "unresolved"])
      || !(e.opponentTeamId === null || (typeof e.opponentTeamId === "string" && /^[0-9]{1,24}$/.test(e.opponentTeamId)))
      || (e.mappingResult === "resolved") !== (e.opponentTeamId !== null)
      || !has(e.packState, ["pending", "missing", "loaded"]) || !code(e.allowanceKey, 96)
      || !has(e.rowLookup, ["not_checked", "missing", "thin", "unusable", "usable"])
      || !nullableCount(e.sampleCount) || !nullableCount(e.requiredMinimum))) return null;
    seen.add(r.candidateKey);
    rows.push({
      candidate_key: r.candidateKey, stage: r.stage, final_gate: r.finalGate, reason: r.reason,
      qualified: r.qualified, seated: r.seated, sampled: r.sampled,
      identity: { sport: r.sport, eventId: r.eventId, athleteId: r.athleteId,
        market: r.market, side: r.side, sportsbook: r.sportsbook, line: r.line, odds: r.odds },
      opponent_evidence: e === null ? null : { opponentTeamId: e.opponentTeamId, mappingResult: e.mappingResult,
        packState: e.packState, allowanceKey: e.allowanceKey, rowLookup: e.rowLookup,
        sampleCount: e.sampleCount, requiredMinimum: e.requiredMinimum },
    });
  }
  const aggregates = [];
  const aggregateKeys = new Set<string>();
  for (const item of b.aggregates) {
    if (!item || !code(item.gate, 50) || !code(item.reason, 240) || !code(item.market, 96)
      || !code(item.team, 96) || !integer(item.count, 50_000) || item.count < 1) return null;
    const key = JSON.stringify([item.gate, item.reason, item.market, item.team]);
    if (aggregateKeys.has(key)) return null;
    aggregateKeys.add(key);
    aggregates.push({ gate: item.gate as string, reason: item.reason as string, market: item.market as string,
      team: item.team as string, candidate_count: item.count as number });
  }
  return { requestId: b.requestId as string, terminal: b.terminal as string, requested: b.requested as number,
    returned: b.returned as number, omittedObservations: b.omittedObservations as number, chunkIndex: b.chunkIndex as number,
    totalChunks: b.totalChunks as number, expectedEntries: b.expectedEntries as number, droppedPriorityRows: b.droppedPriorityRows as number,
    droppedAggregateObservations: b.droppedAggregateObservations as number, unsampledEvidence: b.unsampledEvidence as number,
    rows, aggregates };
}
