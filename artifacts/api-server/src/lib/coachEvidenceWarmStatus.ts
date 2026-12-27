/** Operational evidence warmer coverage only: never a pick count or a paid refresh. */
export const COACH_EVIDENCE_SPORTS = ["nfl", "ncaaf", "nba", "wnba", "ncaab", "nhl", "soccer", "mlb"] as const;
export const EVIDENCE_WARM_FRESH_MS = 45 * 60_000;
export type WarmTeamGap = { teamId: string; phase: "warm" | "cache"; reason: "pack_unavailable" | "schedule_sample_below_minimum" | "schedule_sample_below_position_minimum" | "position_unavailable" | "position_sample_below_minimum" | "official_position_sample_below_minimum" | "official_source_unavailable" | "cache_not_ready" | "check_failed"; maxPositionGames?: number; completedScheduleGames?: number; scheduleSources?:number; scheduleSeason?:number; providerGroupId?:string;officialBoxGames?:number;officialPositionGames?:number };
export type WarmSportSummary = { sport: string; boardUnavailable: true } | {
  sport: string; boardIncomplete: boolean; upcomingGames: number; unmappedGames: number;
  invalidGameTimes: number; teams: number; attempted: number; settled: number;
  cachedUnattempted?:number; cachedPositionUnattempted?:number;
  unavailable: number; positionExpected: boolean; positionSettled: number;
  teamGaps?: WarmTeamGap[];
};
export type WarmCycle = { completedAt: number; summary: WarmSportSummary[] };
export function describeCoachEvidenceWarm(cycle: WarmCycle | null, disabled: boolean, running: boolean, now = Date.now(), lastFailedAt: number | null = null) {
  const rows = cycle?.summary ?? [];
  const missingSports = COACH_EVIDENCE_SPORTS.filter(s => !rows.some(r => r.sport === s));
  const ageMs = cycle ? now - cycle.completedAt : null;
  const gaps = rows.some(r => "boardUnavailable" in r || r.boardIncomplete || r.unmappedGames > 0 ||
    r.invalidGameTimes > 0 || r.unavailable > 0 ||
    (r.positionExpected && r.positionSettled !== r.attempted) ||
    (r.teams > 0 && r.attempted === 0));
  const active = rows.some(r => !("boardUnavailable" in r) && r.upcomingGames > 0);
  const rotating = rows.some(r => !("boardUnavailable" in r) && r.attempted < r.teams);
  const state = disabled ? "disabled" : lastFailedAt !== null && (!cycle || lastFailedAt >= cycle.completedAt) ? "failed" : !cycle ? "not_started" :
    ageMs === null || ageMs < 0 || ageMs > EVIDENCE_WARM_FRESH_MS ? "stale" :
    missingSports.length || gaps ? "incomplete" :
    !active ? "no_upcoming_games" : rotating ? "rotating_sample_ready" : "sample_ready";
  const fullCoverageState = !["sample_ready","rotating_sample_ready","no_upcoming_games"].includes(state) ? "incomplete"
    : rows.some(r=>!("boardUnavailable" in r)&&r.attempted<r.teams&&
      (r.cachedUnattempted===undefined||r.cachedPositionUnattempted===undefined)) ? "unverified"
    : rows.some(r=>!("boardUnavailable" in r)&&
      (r.settled+(r.cachedUnattempted??0)!==r.teams||
       (r.positionExpected&&r.positionSettled+(r.cachedPositionUnattempted??0)!==r.teams)))?"incomplete":"complete";
  return { schema: "coach-evidence-warmer-v1", scope: "opponent_packs_only",
    checkedAt: now, completedAt: cycle?.completedAt ?? null, maxAgeMs: EVIDENCE_WARM_FRESH_MS,
    running, state, fullCoverageState, lastFailedAt, missingSports, bySport: rows };
}
