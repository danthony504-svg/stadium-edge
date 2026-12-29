// Only historical, completed-game evidence uses these TTLs; posted odds do not.
const HOUR = 60 * 60_000;
export const COACH_OPPONENT_LOCAL_CAPACITY = 512;

export function historicalOpponentPackTtl(input: {
  ncaab: boolean;
  hasRows: boolean;
  verifiedThinSchedule: boolean;
  positionReady: boolean;
  verifiedCurrentSeason: boolean;
}): number {
  if (!input.ncaab) return input.hasRows ? HOUR : 60_000;
  if (input.verifiedThinSchedule) return 30 * 60_000;
  if (!input.hasRows) return 60_000;
  if (!input.positionReady) return 15 * 60_000;
  // At 40 teams per 15 minutes, a 221-team board takes at least six
  // batches (90 minutes). A one-hour expiry guarantees churn.
  // Extend only already verified current-season position packs; thin,
  // empty, legacy, or unverifiable evidence keeps its previous expiry.
  return input.verifiedCurrentSeason ? 3 * HOUR : HOUR;
}
