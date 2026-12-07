import { preparedContextRejectsProp } from "./preparedGameContext.ts";
/** Reject known bad or unidentified player-game rows before expensive Coach simulation. */
import type { EspnGame, PropPoolEntry } from "./api.ts";
import { pickHasPlayerGameGroundingMismatch } from "./coachReliabilityGrounding.ts";

export function filterUngroundedCoachPropPool<T extends PropPoolEntry>(entries: readonly T[], games: readonly EspnGame[] = [], onRejected?: (entry: T, reason: string) => void): T[] {
  return entries.filter((entry) => {
    const reject = (reason: string) => { onRejected?.(entry, reason); return false; };
    if (preparedContextRejectsProp(entry, games)) return reject("confirmed_lineup_exclusion");
    // Never simulate a named player against a known game if their team is unknown.
    // The final ticket belt remains an independent defense.
    if (entry.player?.trim() && entry.game?.trim() && !entry.teamAbbr?.trim()) return reject("missing_player_team");
    // Authoritative ESPN game team IDs, when available, outrank the display
    // abbreviation. Ambiguous game labels are not used for identity inference.
    const matchingGames = games.filter((g) =>
      g.sport?.toLowerCase() === entry.sport?.toLowerCase() &&
      [g.name, g.shortName].some((n) => String(n ?? "").trim().toLowerCase() === entry.game.trim().toLowerCase()),
    );
    const ownTeamId = String(entry.playerTeamId ?? "").trim();
    if (ownTeamId && matchingGames.length === 1) {
      const game = matchingGames[0]!;
      const home = String(game.homeTeamId ?? "").trim();
      const away = String(game.awayTeamId ?? "").trim();
      if (home && away && ownTeamId !== home && ownTeamId !== away) return reject("espn_player_team_mismatch");
    }
    return !pickHasPlayerGameGroundingMismatch({
      game: entry.game,
      teamAbbr: entry.teamAbbr,
      player: entry.player,
      sport: entry.sport,
      isProp: true,
      propMarketKey: entry.marketKey,
    }) || reject("player_team_label_mismatch");
  });
}
