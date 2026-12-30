/** A known inactive tournament list is not a missing cache. Never invent an
 * active tennis tournament from a hardcoded seasonal placeholder. */
export function activeTennisOddsKeys(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(row => row !== null &&
    typeof row === "object" && typeof row.key === "string" &&
    typeof row.active === "boolean")) return null;
  return [...new Set(value.filter(row => row.active && row.key.startsWith("tennis_"))
    .map(row => row.key as string))];
}
export class TennisCalendarUnavailable extends Error {
  constructor() { super("Tennis odds calendar unavailable"); }
}

/** Only league keys explicitly supported by Stadium Edge may enter soccer. */
export const CONFIGURED_SOCCER_ODDS_KEYS = [
  "soccer_fifa_world_cup", "soccer_uefa_champs_league", "soccer_france_ligue_one",
  "soccer_brazil_campeonato", "soccer_japan_j_league", "soccer_italy_serie_b",
  "soccer_spain_segunda_division",
] as const;

export function activeConfiguredSoccerOddsKeys(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(row => row !== null &&
    typeof row === "object" && typeof row.key === "string" &&
    typeof row.active === "boolean")) return null;
  const active = new Set(value.filter(row => row.active === true).map(row => row.key));
  return CONFIGURED_SOCCER_ODDS_KEYS.filter(key => active.has(key));
}

export class SoccerCalendarUnavailable extends Error {
  constructor() { super("Soccer odds calendar unavailable"); }
}
