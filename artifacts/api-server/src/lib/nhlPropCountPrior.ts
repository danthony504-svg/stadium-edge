/** Fit on 2025–26 NHL skaters using 2024–25 and 2022–24 records as predictors.
 * See the release notes for the marginal likelihood and fit results.
 */
const FIT = {
  F: {
    goals: { mean: 0.21868724, equivalentGames: 45.98575, priorSeasonWeight: 0.620437, smoothingGames: 10.246339 },
    assists: { mean: 0.29918072, equivalentGames: 42.35816, priorSeasonWeight: 0.626389, smoothingGames: 6.335986 },
    points: { mean: 0.51786796, equivalentGames: 23.999969, priorSeasonWeight: 0.693633, smoothingGames: 4.756295 },
  },
  D: {
    goals: { mean: 0.07729651, equivalentGames: 64.515274, priorSeasonWeight: 0.456722, smoothingGames: 20.974956 },
    assists: { mean: 0.26921379, equivalentGames: 42.041932, priorSeasonWeight: 0.524587, smoothingGames: 9.935735 },
    points: { mean: 0.34651031, equivalentGames: 30.408442, priorSeasonWeight: 0.539529, smoothingGames: 7.511235 },
  },
} as const;

const MARKETS = { player_goals: "goals", player_assists: "assists", player_points: "points" } as const;
export type CountRatePrior = { shape: number; rate: number };
export type NhlCountPriors = Partial<Record<keyof typeof MARKETS, CountRatePrior>>;

export function nhlCountPriorMarket(market: string): keyof typeof MARKETS | undefined {
  const base = market.replace(/_alternate$/, "");
  return Object.hasOwn(MARKETS, base) ? base as keyof typeof MARKETS : undefined;
}

type StatRow = { season?: { year?: number }; teamId?: string; position?: string; stats?: string[] };
export type NhlCareerStats = {
  filters?: Array<{ name?: string; value?: string }>;
  categories?: Array<{ displayName?: string; names?: string[]; statistics?: StatRow[] }>;
};

function int(value: string | undefined): number | null {
  return value != null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

export function nhlPriorsFromCareerStats(source: NhlCareerStats, currentSeason: number): NhlCountPriors {
  if (!source.filters?.some(filter => filter.name === "seasontype" && filter.value === "2")) return {};
  const category = source.categories?.find(row => row.displayName?.trim() === "Regular Season" &&
    row.names?.includes("goals"));
  if (!category) return {};
  const gamesIndex = category.names?.indexOf("games") ?? -1;
  const seasons = new Map<number, StatRow[]>();
  for (const row of category.statistics ?? []) {
    const year = row.season?.year;
    if (year == null || year > currentSeason) continue;
    const prior = seasons.get(year) ?? [];
    prior.push(row);
    seasons.set(year, prior);
  }
  const current = seasons.get(currentSeason);
  const previous = seasons.get(currentSeason - 1);
  const position = (current ?? previous)?.find(row => row.position)?.position;
  const cohort = position === "D" ? FIT.D : position && /^(?:C|LW|RW|W|F)$/.test(position) ? FIT.F : undefined;
  if (!cohort) return {};

  const result: NhlCountPriors = {};
  for (const [key, metric] of Object.entries(MARKETS) as Array<[keyof typeof MARKETS, typeof MARKETS[keyof typeof MARKETS]]>) {
    const valueIndex = category.names?.indexOf(metric) ?? -1;
    if (gamesIndex < 0 || valueIndex < 0) continue;
    const summarize = (rows: readonly StatRow[]) => {
      // A traded athlete may have one aggregate plus multiple club rows.
      const aggregate = rows.find(row => !row.teamId);
      const unique = aggregate ? [aggregate] : rows;
      return unique.reduce((totals, row) => {
        const games = int(row.stats?.[gamesIndex]);
        const count = int(row.stats?.[valueIndex]);
        return games && count != null
          ? { games: totals.games + games, count: totals.count + count }
          : totals;
      }, { games: 0, count: 0 });
    };
    const season = summarize(previous ?? []);
    const career = [...seasons].filter(([year]) => year < currentSeason - 1)
      .map(([, rows]) => summarize(rows))
      .reduce((sum, row) => ({ games: sum.games + row.games, count: sum.count + row.count }), { games: 0, count: 0 });
    const fit = cohort[metric];
    const rate = (sample: typeof season) =>
      (sample.count + fit.smoothingGames * fit.mean) / (sample.games + fit.smoothingGames);
    const center = season.games && career.games
      ? fit.priorSeasonWeight * rate(season) + (1 - fit.priorSeasonWeight) * rate(career)
      : season.games ? rate(season) : career.games ? rate(career) : fit.mean;
    result[key] = { shape: fit.equivalentGames * center, rate: fit.equivalentGames };
  }
  return result;
}
