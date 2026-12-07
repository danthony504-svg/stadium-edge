import { cachedJson } from "./sports.js";
import { nhlPriorsFromCareerStats, type NhlCareerStats, type NhlCountPriors } from "./nhlPropCountPrior.js";
import type { PlayerHistoryShape } from "./monteCarloBuild.js";
import {
  loadAuthoritativePlayerHistory,
  toPropSimHistoryShape,
} from "./authoritativePlayerHistory.js";

/**
 * Fetch ESPN game log for propsim — Phase 2.3 routes through the authoritative
 * shared history loader (single-flight + 30m TTL) so Coach enrich can reuse the
 * same underlying fetch without a second provider call.
 */
export async function fetchEspnPlayerHistory(
  sport: string,
  athleteId: string,
  opponentTeamId?: string,
  includeNhlPrior = false,
): Promise<PlayerHistoryShape | null> {
  const [{ history }, countPriors] = await Promise.all([
    loadAuthoritativePlayerHistory(sport, athleteId),
    sport === "nhl" && includeNhlPrior ? loadNhlPriors(athleteId) : undefined,
  ]);
  if (!history) return null;
  return { ...toPropSimHistoryShape(history, opponentTeamId), countPriors };
}


async function loadNhlPriors(athleteId: string): Promise<NhlCountPriors | undefined> {
  if (!/^\d+$/.test(athleteId)) return undefined;
  const now = new Date();
  const season = now.getUTCFullYear() + Number(now.getUTCMonth() >= 8);
  try {
    const stats = await cachedJson<NhlCareerStats>(`nhl-count-prior:v1:${athleteId}:${season}`, 86_400_000, async () => {
      const url = `https://site.web.api.espn.com/apis/common/v3/sports/hockey/nhl/athletes/${athleteId}/stats?seasontype=2`;
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      if (!response.ok) throw new Error("NHL regular-season career stats unavailable");
      return await response.json() as NhlCareerStats;
    });
    return nhlPriorsFromCareerStats(stats, season);
  } catch {
    return undefined;
  }
}
