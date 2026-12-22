import { hasOpponentMarketEvidence } from "./opponentMarketGate.ts";
import type { FootballOppDefenseSlice } from "./footballRushDefense.ts";

export function opponentEvidenceDiagnostic(input: {
  opponentTeamId: string | null;
  pending: boolean;
  pack: FootballOppDefenseSlice | null;
  market: string;
  sport?: string | null;
  goalieContext?: boolean;
  passed?: boolean;
  requiresShotsAgainst?: boolean;
}) {
  const { opponentTeamId, pack } = input;
  const market = input.market.replace(/_alternate$/, "");
  const shots = input.sport === "nhl" && market === "player_shots_on_goal";
  const allowanceKey = input.goalieContext ? "goalie_context" : input.requiresShotsAgainst ? "shots_against" : market;
  const rows = pack?.opponentMarkets?.filter(row => row.market === market) ?? [];
  const usableRow = rows.find(row => hasOpponentMarketEvidence(input.sport ?? "", market, [row]));
  const samples = (input.requiresShotsAgainst ? [] : rows).map(row => row.sampleSize).filter(Number.isSafeInteger);
  const football = input.sport === "nfl" || input.sport === "ncaaf";
  const fallback = shots ? pack?.shotsAgainstSample : football && market === "player_rush_yds"
    ? pack?.rush?.sampleSize : football && market === "player_pass_yds" ? pack?.pass?.sampleSize : undefined;
  if (fallback != null && Number.isSafeInteger(fallback)) samples.push(fallback);
  // Goalie context accepts a goalie field or prior head-to-head history, not a
  // team allowance sample. It has no allowance sample minimum.
  const requiredMinimum = input.goalieContext ? null : 3;
  const sampleCount = input.goalieContext ? null : input.passed && usableRow && !input.requiresShotsAgainst
    ? usableRow.sampleSize : samples.length ? Math.max(...samples) : null;
  const rowPresent = !input.goalieContext && (fallback != null || (!input.requiresShotsAgainst && rows.length > 0));
  const rowLookup = input.passed ? "usable" : !rowPresent ? "missing"
    : sampleCount != null && requiredMinimum != null && sampleCount < requiredMinimum ? "thin" : "unusable";
  const packState = input.pending && !input.passed && !rowPresent && !input.goalieContext && !input.requiresShotsAgainst
    ? "pending" : pack ? "loaded" : input.pending ? "pending" : "missing";
  const reason = input.passed && rowLookup === "usable" && opponentTeamId ? "usable" : !opponentTeamId ? "mapping_failed" : packState === "pending" ? "pack_pending"
    : packState === "missing" ? "pack_missing" : rowLookup === "thin" ? "row_thin" : "row_missing";
  return { opponentTeamId, mappingResult: opponentTeamId ? "resolved" : "unresolved",
    packState, allowanceKey, rowLookup: packState === "loaded" ? rowLookup : "not_checked",
    sampleCount, requiredMinimum, reason } as const;
}
// The legacy builder requires three games; research-only evaluation requires five.
export type CoachOpponentEvidenceDiagnostic = Omit<ReturnType<typeof opponentEvidenceDiagnostic>, "requiredMinimum"> & {
  readonly requiredMinimum: number | null;
};
