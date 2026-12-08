/**
 * Reconciliation uses exact posted quote lines, including their event, selection,
 * threshold, side, book and price. A shared draw counts once in simulationDraws
 * and once in simulated for each distinct quote line it successfully scores.
 * Draws, ladder rungs and player/market/side groups are diagnostic counts and
 * do not enter the reconciliation equation.
 */
export const coachFunnelCounters = [
  "rawLinesLoaded", "linesScreened", "distinctPlayerMarketSideGroups",
  "registrySupported", "sufficientHistory", "simulated", "passEdge",
  "passGradingSignals", "removedByDedup", "removedByQuoteAge",
  "removedByCorrelation", "removedByPlayerCap", "removedByGameCap",
  "qualified", "finalLegs", "ladderRungs", "rungsSharingDraw", "simulationDraws",
] as const;

export const coachFunnelExclusionReasons = [
  "dedup", "quote_expired", "quote_timestamp_unverified", "correlation",
  "player_cap", "game_cap", "edge", "grading_signals", "binding",
  "grounding", "confidence", "exposure", "unsupported_market",
  "insufficient_history", "evidence_not_loaded", "scoring_failed", "deadline",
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

export function parseCoachFunnelCohort(input: unknown): CoachFunnelCohort | null {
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
  const excluded = reasonEntries.reduce((total, [, count]) => total + (count as number), 0);
  if (counts.simulated !== counts.qualified + excluded
      || counts.linesScreened > counts.rawLinesLoaded
      || counts.rungsSharingDraw > counts.ladderRungs) return null;
  return { ...counts, unit, sport, marketType, lineKind, simulatedExclusions: Object.fromEntries(reasonEntries) as Reasons };
}
