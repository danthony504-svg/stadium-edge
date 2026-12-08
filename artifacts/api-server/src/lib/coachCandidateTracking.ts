const stages = new Set(['posted', 'eligible', 'scope_excluded', 'simulation', 'grading', 'delivery_blocked', 'selected', 'not_evaluated']);
const dispositions = new Set(['selected', 'excluded', 'evaluated_not_selected', 'evaluation_incomplete', 'not_evaluated']);
const terminals = new Set(['completed', 'timed_out', 'cancelled', 'error']);
const integer = (v: unknown, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const code = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && /^[a-zA-Z0-9_.:-]*$/.test(v);
const nullableNumber = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
function quoteCheck(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const checkedAtMs = nullableNumber(row.checkedAtMs, 1, 4_102_444_800_000);
  const maxAgeMinutes = nullableNumber(row.maxAgeMinutes, 0, 240);
  if (checkedAtMs == null || maxAgeMinutes == null) return undefined;
  const sourceUpdatedAtMs = nullableNumber(row.sourceUpdatedAtMs, 1, 4_102_444_800_000);
  const kickoffAtMs = nullableNumber(row.kickoffAtMs, 1, 4_102_444_800_000);
  return {
    sourceUpdatedAtMs, kickoffAtMs, checkedAtMs, maxAgeMinutes,
    quoteAgeMs: sourceUpdatedAtMs == null || sourceUpdatedAtMs > checkedAtMs ? null : checkedAtMs - sourceUpdatedAtMs,
    timeToKickoffMs: kickoffAtMs == null ? null : kickoffAtMs - checkedAtMs,
  };
}
function selectedAudit(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  return {
    quoteId: typeof row.quoteId === "string" && row.quoteId.length <= 512 && /^[A-Za-z0-9_.:%!~*'()-]+$/.test(row.quoteId) ? row.quoteId : null,
    espnEventId: code(row.espnEventId, 96) ? row.espnEventId : null,
    simHit: nullableNumber(row.simHit, 0, 1),
    rawEdge: nullableNumber(row.rawEdge, -100, 100),
    grade: typeof row.grade === "string" && /^(?:[A-D][+-]?|F)$/.test(row.grade) ? row.grade : null,
    signalCoverage: nullableNumber(row.signalCoverage, 0, 100),
    missingSignals: Array.isArray(row.missingSignals) ? row.missingSignals.filter(v => code(v, 48)).slice(0, 16) : [],
    modelVersion: code(row.modelVersion, 96) ? row.modelVersion : null,
    guardVersion: code(row.guardVersion, 96) ? row.guardVersion : null,
  };
}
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
      const freshness = o.stage === "delivery_blocked" ? quoteCheck(o.quoteCheck) : undefined;
      observations.push({ stage: o.stage as string, reason: o.reason as string, ...(freshness ? { quoteCheck: freshness } : {}) });
    }
    seen.add(r.candidateId);
    rows.push({ candidateId: r.candidateId as number, kind: r.kind as string, sport: r.sport as string,
      eventId: r.eventId as string, athleteId: r.athleteId as string, market: r.market as string,
      selection: r.selection as string, game: r.game as string, sportsbook: r.sportsbook as string, side: r.side as string, line: r.line as number | null, odds: r.odds as number | null,
      disposition: r.disposition as string, ...(r.disposition === "selected" && r.selectedAudit ? { selectedAudit: selectedAudit(r.selectedAudit) } : {}), omittedTransitions: r.omittedTransitions as number, observations });
  }
  return { version: 1, requestId: b.requestId as string, terminal: b.terminal as string, requested: b.requested as number,
    returned: b.returned as number, omittedObservations: b.omittedObservations as number, chunkIndex: b.chunkIndex as number,
    totalChunks: b.totalChunks as number, coverage: 'observed_pipeline_candidates', evidenceSource: 'client_reported', rows };
}
