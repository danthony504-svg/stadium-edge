/**
 * Reconciliation uses exact posted quote lines, including their event, selection,
 * threshold, side, book and price. A shared draw counts once in simulationDraws
 * and once in simulated for each distinct quote line it successfully scores.
 * Draws, ladder rungs and player/market/side groups are diagnostic counts and
 * do not enter the reconciliation equation.
 */
export const coachFunnelCounters = [
  "quoteSidesReceivedByCoach", "linesScreened", "distinctPlayerMarketSideGroups",
  "registrySupported", "sufficientHistory", "simulated", "passEdge",
  "passGradingSignals", "removedByDedup", "removedByQuoteAge",
  "removedByCorrelation", "removedByPlayerCap", "removedByGameCap",
  "qualified", "finalLegs", "ladderRungs", "rungsSharingDraw", "simulationDraws",
] as const;

// recommendation_gate identifies a game line rejected after qualification
// but before seating, caps, and correlation. It is separate from grade_floor.
export const coachFunnelExclusionReasons = [
  "dedup", "quote_expired", "quote_timestamp_unverified", "correlation",
  "player_cap", "game_cap", "edge", "calibration_hold", "grade_floor", "recommendation_gate", "grading_signals", "binding",
  "grounding", "confidence", "exposure", "unsupported_market",
  "insufficient_history", "evidence_not_loaded", "scoring_failed", "deadline",
  "out_of_scope_sport", "excluded_team", "request_team_scope", "request_market_type", "duplicate_market_ladder",
  "screening", "duplicate_quote", "wrong_team", "threshold_unavailable",
  "opponent_model_unsupported", "opponent_history_too_short", "opponent_binding_failed", "opponent_evidence_warming",
] as const;

type Counts = Record<typeof coachFunnelCounters[number], number>;
type Reasons = Partial<Record<typeof coachFunnelExclusionReasons[number], number>>;
export type CoachFunnelCohort = Counts & {
  unit: "quote_line";
  sport: string;
  marketType: string;
  lineKind: "main" | "alternate";
  simulatedExclusions: Reasons;
};

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value);
const reasonSet = new Set<string>(coachFunnelExclusionReasons);

function parseCohortShape(input: unknown): CoachFunnelCohort | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  const { unit, sport, marketType, lineKind, simulatedExclusions } = row;
  if (unit !== "quote_line" || !isKey(sport) || !isKey(marketType) || (lineKind !== "main" && lineKind !== "alternate")
      || !simulatedExclusions || typeof simulatedExclusions !== "object" || Array.isArray(simulatedExclusions)) return null;
  const reasonEntries = Object.entries(simulatedExclusions);
  if (reasonEntries.some(([reason, count]) => !reasonSet.has(reason) || !isCount(count))) return null;
  const countEntries = coachFunnelCounters.map(key => [key, row[key]] as const);
  if (countEntries.some(([, count]) => !isCount(count))) return null;
  const counts = Object.fromEntries(countEntries) as Counts;
  if (counts.linesScreened > counts.quoteSidesReceivedByCoach
      || counts.rungsSharingDraw > counts.ladderRungs) return null;
  return { ...counts, unit, sport, marketType, lineKind, simulatedExclusions: Object.fromEntries(reasonEntries) as Reasons };
}

export function coachFunnelRemainder(row: CoachFunnelCohort): number {
  return row.simulated - row.qualified
    - Object.values(row.simulatedExclusions).reduce((total, count) => total + count, 0);
}

export function parseCoachFunnelCohort(input: unknown): CoachFunnelCohort | null {
  const row = parseCohortShape(input);
  return row && coachFunnelRemainder(row) === 0 ? row : null;
}

export function parseCoachFunnelRecord(input: unknown) {
  if (!input || typeof input !== "object") return null;
  const { requestId, cohorts, unsettledQuotes = [], delivery } = input as Record<string, unknown>;
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(requestId)
      || !Array.isArray(cohorts) || cohorts.length > 256
      || !Array.isArray(unsettledQuotes) || unsettledQuotes.length > 1_000) return null;
  const unsettled = [];
  const quoteIds = new Set<string>();
  for (const quote of unsettledQuotes) {
    if (!quote || typeof quote !== "object") return null;
    const { quoteId, stage } = quote as Record<string, unknown>;
    if (typeof quoteId !== "string" || !quoteId.startsWith(`${requestId}:`)
        || !/^[a-zA-Z0-9_-]{1,120}:[1-9][0-9]{0,7}$/.test(quoteId)
        || quoteIds.has(quoteId) || !isKey(stage)) return null;
    quoteIds.add(quoteId);
    unsettled.push({ quoteId, stage });
  }
  const rows = [];
  const seen = new Set<string>();
  for (const entry of cohorts) {
    const row = parseCohortShape(entry);
    if (!row) return null;
    const key = [row.sport, row.marketType, row.lineKind].join(":");
    if (seen.has(key)) return null;
    seen.add(key);
    rows.push({ ...row, remainder: coachFunnelRemainder(row) });
  }
  let checkedDelivery: { returnedLegs: number; seatedQuoteIds: string[]; missingDeliveredLegs: number[] } | undefined;
  if (delivery !== undefined) {
    if (!delivery || typeof delivery !== "object") return null;
    const { returnedLegs, seatedQuoteIds, missingDeliveredLegs } = delivery as Record<string, unknown>;
    if (!isCount(returnedLegs) || returnedLegs > 15 || !Array.isArray(seatedQuoteIds)
        || !Array.isArray(missingDeliveredLegs) || seatedQuoteIds.length + missingDeliveredLegs.length !== returnedLegs
        || new Set(seatedQuoteIds).size !== seatedQuoteIds.length
        || new Set(missingDeliveredLegs).size !== missingDeliveredLegs.length
        || seatedQuoteIds.some(id => typeof id !== "string" || !id.startsWith(`${requestId}:`)
          || !/^[a-zA-Z0-9_-]{1,120}:[1-9][0-9]{0,7}$/.test(id))
        || missingDeliveredLegs.some(index => !isCount(index) || index < 1 || index > returnedLegs)) return null;
    checkedDelivery = { returnedLegs, seatedQuoteIds, missingDeliveredLegs };
  }
  const deliveryMatches = !checkedDelivery || (checkedDelivery.missingDeliveredLegs.length === 0
    && rows.reduce((total, row) => total + row.finalLegs, 0) === checkedDelivery.returnedLegs);
  return {
    requestId, cohorts: rows, unsettledQuotes: unsettled, ...(checkedDelivery ? { delivery: checkedDelivery } : {}),
    remainder: rows.reduce((total, row) => total + row.remainder, 0),
    reconciled: deliveryMatches && unsettled.length === 0 && rows.every(row => row.remainder === 0),
  };
}
