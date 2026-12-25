/**
 * Greenfield Coach board-context helpers — injuries + early player form.
 * Real ESPN/Odds feeds only; missing data stays absent (never invented).
 * Kept off selection logic: callers pass maps into the existing scan.
 */

import {
  getInjuries,
  getPlayerHistory,
  type EspnGame,
  type InjuryTeam,
  type PropPoolEntry,
} from "./api.ts";
import { buildGameInjuryReport, type GameInjuryReport } from "./injuries.ts";
import type { PlayerHistorySlice } from "./pickScoreContext.ts";
import { normalizeHistorySport } from "./coachFootballPropsOnlyGrade.ts";

function gameLabel(away: string, home: string): string {
  return `${away} @ ${home}`;
}

/** Flatten per-sport injury teams for propInjuryScore fallback. */
export function flattenInjuryTeams(
  bySport: Record<string, InjuryTeam[]>,
): InjuryTeam[] {
  const out: InjuryTeam[] = [];
  for (const rows of Object.values(bySport)) {
    for (const t of rows) out.push(t);
  }
  return out;
}

/**
 * Build "Away @ Home" → GameInjuryReport for ESPN games on the board.
 * Only games with a real betting-relevant injury report are keyed.
 */
export function buildMatchupInjuriesForGames(
  espnGames: EspnGame[],
  injuriesBySport: Record<string, InjuryTeam[]>,
): Record<string, GameInjuryReport> {
  const out: Record<string, GameInjuryReport> = {};
  for (const g of espnGames) {
    const sport = String(g.sport ?? "").toLowerCase();
    const away = String(g.awayTeam ?? "").trim();
    const home = String(g.homeTeam ?? "").trim();
    if (!sport || !away || !home) continue;
    const teams = injuriesBySport[sport];
    if (!teams?.length) continue;
    const report = buildGameInjuryReport(sport, teams, away, home);
    if (report) out[gameLabel(away, home)] = report;
  }
  return out;
}

/** Fetch ESPN injury reports for the sports present on the board (parallel). */
export async function loadBoardInjuries(
  sports: readonly string[],
  signal?: AbortSignal,
): Promise<{
  injuriesBySport: Record<string, InjuryTeam[]>;
  matchupInjuries: Record<string, GameInjuryReport>;
  injuryTeams: InjuryTeam[];
}> {
  const unique = [...new Set(sports.map((s) => s.toLowerCase()).filter(Boolean))];
  const injuriesBySport: Record<string, InjuryTeam[]> = {};
  await Promise.all(
    unique.map(async (sport) => {
      try {
        injuriesBySport[sport] = await getInjuries(sport, signal);
      } catch {
        injuriesBySport[sport] = [];
      }
    }),
  );
  return {
    injuriesBySport,
    matchupInjuries: {},
    injuryTeams: flattenInjuryTeams(injuriesBySport),
  };
}

/** Attach matchup injury reports once ESPN games are known. */
export function attachMatchupInjuries(
  espnGames: EspnGame[],
  injuriesBySport: Record<string, InjuryTeam[]>,
): Record<string, GameInjuryReport> {
  return buildMatchupInjuriesForGames(espnGames, injuriesBySport);
}

/**
 * Prefetch recent game logs for prop candidates so Form can score before
 * the first MC enrich wave. Cap + concurrency keep this off the critical path.
 * Prefers HR / hits / skill-market athletes so Form lands on staged Coach cards.
 */
export async function prefetchPropPlayerHistory(
  entries: PropPoolEntry[],
  opts?: { signal?: AbortSignal; maxPlayers?: number; concurrency?: number; deadlineFallback?: Record<string, PlayerHistorySlice>; fairByGame?: boolean },
): Promise<Record<string, PlayerHistorySlice>> {
  const maxPlayers = opts?.maxPlayers ?? 24;
  const concurrency = opts?.concurrency ?? 6;
  const signal = opts?.signal;
  const formPriority = (e: PropPoolEntry): number => {
    const m = String(e.marketKey ?? "").toLowerCase();
    if (m.includes("home_run") || m.includes("anytime_td") || m.includes("goal_scorer")) return 0;
    if (m.includes("hits") || m.includes("total_bases") || m.includes("rush_yds") || m.includes("pass_yds") || m.includes("reception"))
      return 1;
    if (m.includes("points") || m.includes("rebounds") || m.includes("assists") || m.includes("threes")) return 2;
    return 3;
  };
  const sorted = [...entries].sort((a, b) => formPriority(a) - formPriority(b));
  if (opts?.fairByGame) {
    const byGame = new Map<string, PropPoolEntry[]>();
    const seen = new Set<string>();
    for (const row of sorted) {
      if (!row.athleteId || !row.player) continue;
      const key = row.sport + "#" + row.athleteId;
      if (seen.has(key)) continue;
      seen.add(key);
      const game = row.sport + "#" + row.game;
      const list = byGame.get(game) ?? [];
      list.push(row); byGame.set(game, list);
    }
    sorted.length = 0;
    while ([...byGame.values()].some(rows => rows.length)) {
      for (const rows of byGame.values()) { const row = rows.shift(); if (row) sorted.push(row); }
    }
  }
  const unique = new Map<string, PropPoolEntry>();
  for (const e of sorted) {
    const id = e.athleteId ? String(e.athleteId) : "";
    if (!id || !e.player) continue;
    const key = `${e.player}#${id}`;
    if (!unique.has(key)) unique.set(key, e);
    if (unique.size >= maxPlayers) break;
  }
  const rows = [...unique.values()];
  const out: Record<string, PlayerHistorySlice> = opts?.deadlineFallback ?? {};
  for (let i = 0; i < rows.length; i += concurrency) {
    if (signal?.aborted) break;
    const batch = rows.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (e) => {
        const athleteId = String(e.athleteId);
        const sport = normalizeHistorySport(e.sport);
        if (!sport) return;
        try {
          const h = await getPlayerHistory(
            { sport, athleteId, name: e.player },
            signal,
          );
          if (signal?.aborted || !h || !Array.isArray(h.recent)) return;
          if (opts?.fairByGame && (h.sport !== sport || (sport !== "soccer" && h.athleteId !== athleteId))) return;
          out[`${e.player}#${athleteId}`] = {
            player: e.player,
            labels: h.labels,
            recent: h.recent.slice(0, 10).map((g) => ({
              date: g.date,
              opp: g.opponentName,
              stats: g.stats,
            })),
            vsOpponent: (h.vsOpponent ?? []).slice(0, 5).map((g) => ({
              date: g.date,
              stats: g.stats,
            })),
          };
        } catch {
          /* honest — Form stays missing */
        }
      }),
    );
  }
  return out;
}
