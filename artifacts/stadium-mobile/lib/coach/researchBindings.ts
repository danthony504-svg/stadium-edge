import type { EspnGame, OddsGame, PropPoolEntry } from "../api.ts";
import { teamNameMatches } from "../injuries.ts";
import { normalizeTeamAbbr } from "../resolvePropPlayerSides.ts";

type VerifiedEspnGame = EspnGame & { homeTeamId: string; awayTeamId: string; homeTeam: string; awayTeam: string };
export type ResearchEventBinding = { odds: OddsGame; game: VerifiedEspnGame };
const key = (sport: unknown, eventId: unknown) => JSON.stringify([sport, eventId]);
const labelKey = (label: unknown) => String(label ?? "").trim().toLowerCase()
  .replace(/\s+at\s+/g, " @ ").replace(/\s*@\s*/g, " @ ").replace(/\s+/g, " ");

/** Only a unique same-sport, same-orientation, nearby pregame ESPN event is authoritative. */
export function researchEventBindings(oddsGames: readonly OddsGame[], games: readonly EspnGame[], now: number) {
  const result = new Map<string, ResearchEventBinding>();
  const ambiguous = new Set<string>();
  for (const odds of oddsGames) {
    const matches = games.filter(game => game.sport === odds.sport && game.state === "pre" &&
      Date.parse(game.startsAt) > now &&
      Math.abs(Date.parse(game.startsAt) - Date.parse(odds.commenceTime)) <= 30 * 60_000 &&
      game.homeTeam && game.awayTeam &&
      teamNameMatches(game.homeTeam, odds.homeTeam) && teamNameMatches(game.awayTeam, odds.awayTeam));
    const k = key(odds.sport, odds.id);
    if (!odds.id || matches.length !== 1 || ambiguous.has(k)) {
      result.delete(k); ambiguous.add(k); continue;
    }
    const game = matches[0]!;
    if (!game.id || !game.homeTeamId?.trim() || !game.awayTeamId?.trim() || game.homeTeamId === game.awayTeamId ||
        !game.homeTeam?.trim() || !game.awayTeam?.trim()) {
      result.delete(k); ambiguous.add(k); continue;
    }
    const prior = result.get(k);
    if (prior && (prior.game.id !== game.id ||
        Date.parse(prior.odds.commenceTime) !== Date.parse(odds.commenceTime))) {
      result.delete(k); ambiguous.add(k); continue;
    }
    result.set(k, { odds, game: { ...game, homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId,
      homeTeam: game.homeTeam, awayTeam: game.awayTeam } });
  }
  return result;
}

/** Validate the exact provider row and roster side, not a display-name guess. */
export function verifiedResearchPropBinding(row: PropPoolEntry, bindings: ReadonlyMap<string, ResearchEventBinding>): ResearchEventBinding | undefined {
  const bound = bindings.get(key(row.sport, row.eventId));
  if (!bound || !row.playerTeamId || !row.teamAbbr?.trim() ||
      Date.parse(row.startsAt ?? "") !== Date.parse(bound.odds.commenceTime)) return;
  const { game, odds } = bound;
  const home = row.playerTeamId === game.homeTeamId;
  if (!home && row.playerTeamId !== game.awayTeamId) return;
  const labels = [game.name, game.shortName, `${game.awayTeam} @ ${game.homeTeam}`,
    `${odds.awayTeam} @ ${odds.homeTeam}`];
  if (game.awayAbbr && game.homeAbbr) labels.push(`${game.awayAbbr} @ ${game.homeAbbr}`);
  const rowLabel = labelKey(row.game);
  if (!rowLabel || !labels.some(label => labelKey(label) === rowLabel)) return;
  // IDs outrank name heuristics, but an explicitly contradictory official
  // roster abbreviation is not accepted as verified identity.
  const own = normalizeTeamAbbr(home ? game.homeAbbr : game.awayAbbr);
  const opponent = normalizeTeamAbbr(home ? game.awayAbbr : game.homeAbbr);
  const abbr = normalizeTeamAbbr(row.teamAbbr);
  if (opponent && abbr === opponent && own !== opponent) return;
  return bound;
}

export function researchEventKey(binding: ResearchEventBinding): string {
  return key(binding.game.sport, binding.game.id);
}
