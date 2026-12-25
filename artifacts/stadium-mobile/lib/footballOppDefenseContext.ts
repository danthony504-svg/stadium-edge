/**
 * Prefetch opponent defense packs for Coach board games.
 * Football gets real rush+pass yards allowed (box scores on the server).
 * Other sports get honest feed fields only (avgPointsAgainst + defensive
 * counting/rate stats) — never invented positional "allows X" splits.
 * Capped + concurrent so delivery budget stays intact.
 */

import { teamDefensePack } from "./propDefenseEvidence.ts";
import { getTeamDefense, type EspnGame, type TeamDefense } from "./api.ts";
import type {
  FootballOppDefenseSlice,
  RushDefenseSlice,
} from "./footballRushDefense.ts";

export type FootballOppDefenseMap = Record<string, FootballOppDefenseSlice>;
export { opponentTeamIdForProp, ownTeamIdForProp } from "./footballOppTeamId.ts";
export type { OppTeamIdEspnGame } from "./footballOppTeamId.ts";

export function opponentPackPending(map: FootballOppDefenseMap | null | undefined, sport: string | null | undefined, id: string | null) {
  if (!map || !id || !sport) return false;
  const key = teamKey(sport.toLowerCase(), id);
  return pendingLookups.get(map)?.has(key) === true || serverPending.get(map)?.has(key) === true;
}

export function allowanceRowsForAudit(
  map: FootballOppDefenseMap | null | undefined, sport: string | null | undefined, id: string | null,
): FootballOppDefenseSlice | null {
  if (!map || !sport || !id) return null;
  return thinPacks.get(map)?.get(teamKey(sport.toLowerCase(), id)) ?? null;
}

// The scoring mapper discards packs with only sub-minimum allowance rows.
// Retain those rows separately so the ledger can explain the existing gate.
const thinPacks = new WeakMap<FootballOppDefenseMap, Map<string, FootballOppDefenseSlice>>();
const serverPending = new WeakMap<FootballOppDefenseMap, Set<string>>();
const pendingLookups = new WeakMap<FootballOppDefenseMap, Set<string>>();

const notChecked = new WeakMap<FootballOppDefenseMap, Set<string>>();
export function opponentPackNotChecked(map: FootballOppDefenseMap, sport: string, id: string) {
  return notChecked.get(map)?.has(teamKey(sport, id)) === true;
}
const MAX_TEAMS = 24;
const CONCURRENCY = 4;

/** Sports we will load team-defense for on the Coach board. */
const DEFENSE_SPORTS = new Set([
  "nfl",
  "ncaaf",
  "nba",
  "wnba",
  "ncaab",
  "nhl",
  "soccer",
  "mlb",
]);

function teamKey(sport: string, teamId: string): string {
  return `${sport}#${teamId}`;
}

function sportPriority(sport: string): number {
  // Prefer football (box-score rush/pass) then basketball/NHL (opp D gates), then the rest.
  if (sport === "nfl" || sport === "ncaaf") return 0;
  if (sport === "nba" || sport === "wnba" || sport === "ncaab") return 1;
  if (sport === "nhl") return 1;
  if (sport === "soccer") return 2;
  return 3;
}

/**
 * Load opponent defense for unique home/away team ids on the Coach board.
 * Caps at MAX_TEAMS, prioritizing posted-prop games across leagues. Failures omit entries.
 */
export async function loadFootballOppRushDefense(opts: {
  espnGames: EspnGame[];
  signal?: AbortSignal;
  deadlineFallback?: FootballOppDefenseMap;
  researchOnly?: boolean;
  priorityGames?: readonly { sport?: string | null; game: string }[];
}): Promise<FootballOppDefenseMap> {
  const out: FootballOppDefenseMap = opts.deadlineFallback ?? {};
  const wanted: Array<{ sport: string; teamId: string; teamName: string | null; pri: number }> =
    [];
  const seen = new Set<string>();

  const candidates: Array<{
    sport: string;
    teamId: string;
    teamName: string | null;
    pri: number;
  }> = [];

  for (const g of opts.espnGames) {
    const sport = String(g.sport ?? "").toLowerCase();
    if (!DEFENSE_SPORTS.has(sport)) continue;
    const pairs: Array<{ id: string | null | undefined; name: string | null | undefined }> = [
      { id: g.homeTeamId, name: g.homeTeam ?? g.homeAbbr },
      { id: g.awayTeamId, name: g.awayTeam ?? g.awayAbbr },
    ];
    for (const p of pairs) {
      const id = p.id != null ? String(p.id) : "";
      if (!id) continue;
      const k = teamKey(sport, id);
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push({
        sport,
        teamId: id,
        teamName: p.name ? String(p.name) : null,
        pri: sportPriority(sport),
      });
    }
  }
  // Prioritize actual posted-prop games, then interleave leagues so a full
  // NFL slate cannot consume every opponent-evidence slot.
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9@]+/g, " ").trim();
  const priority = new Set((opts.priorityGames ?? []).map(g => `${g.sport}:${norm(g.game)}`));
  const priorityTeams = new Set<string>();
  for (const g of opts.espnGames) {
    if (!priority.has(`${g.sport}:${norm(`${g.awayTeam} @ ${g.homeTeam}`)}`)) continue;
    for (const id of [g.homeTeamId, g.awayTeamId]) if (id) priorityTeams.add(teamKey(g.sport, String(id)));
  }
  const ordered: typeof candidates = [];
  for (const preferred of [true, false]) {
    const leagues = new Map<string, typeof candidates>();
    for (const c of candidates) {
      if (priorityTeams.has(teamKey(c.sport,c.teamId)) !== preferred) continue;
      const rows=leagues.get(c.sport) ?? []; rows.push(c); leagues.set(c.sport,rows);
    }
    while ([...leagues.values()].some(rows=>rows.length)) {
      for (const rows of leagues.values()) { const c=rows.shift(); if(c) ordered.push(c); }
    }
  }
  for (const c of ordered) {
    wanted.push(c);
    if (wanted.length >= (opts.researchOnly ? 96 : MAX_TEAMS)) break;
  }

  const unchecked = new Set(ordered.map(w => teamKey(w.sport, w.teamId)));
  notChecked.set(out, unchecked);
  const pending = new Set<string>();
  const thin = new Map<string, FootballOppDefenseSlice>();
  thinPacks.set(out, thin);
  const pendingAllowance = new Set<string>();
  serverPending.set(out, pendingAllowance);
  pendingLookups.set(out, pending);
  if (opts.deadlineFallback) pendingLookups.set(opts.deadlineFallback, pending);
  for (let i = 0; i < wanted.length; i += CONCURRENCY) {
    if (opts.signal?.aborted) break;
    const batch = wanted.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (w) => {
        const key = teamKey(w.sport, w.teamId);
        unchecked.delete(key);
        pending.add(key);
        try {
          const def: TeamDefense = opts.researchOnly
            ? await getTeamDefense(w.sport, w.teamId, opts.signal, false, true)
            : await getTeamDefense(w.sport, w.teamId, opts.signal);
          // Do not trust a provider response bound to a different team or sport.
          if (def.sport !== w.sport || def.teamId !== w.teamId) return null;
          const slice = teamDefensePack(def, w.teamName);
          if (opts.signal?.aborted) return;
          if (def.opponentMarketState === "pending") pendingAllowance.add(key);
          if (slice) out[key] = slice;
          else if (def.opponentMarkets?.length) thin.set(key, { opponentMarkets: def.opponentMarkets });
        } catch {
          return null;
        } finally {
          // Keep requests interrupted by the deadline observable as pending.
          if (!opts.signal?.aborted) pending.delete(key);
        }
      }),
    );

  }
  return out;
}

export function rushDefenseForOpponent(opts: {
  sport?: string | null;
  opponentTeamId?: string | null;
  map?: FootballOppDefenseMap | null;
}): RushDefenseSlice | null {
  return oppDefensePackForOpponent(opts)?.rush ?? null;
}

export function oppDefensePackForOpponent(opts: {
  sport?: string | null;
  opponentTeamId?: string | null;
  map?: FootballOppDefenseMap | null;
}): FootballOppDefenseSlice | null {
  const sport = String(opts.sport ?? "").toLowerCase();
  const id = opts.opponentTeamId != null ? String(opts.opponentTeamId) : "";
  if (!sport || !id || !opts.map) return null;
  return opts.map[teamKey(sport, id)] ?? null;
}

/** Own-team pack from the same defense map (O-line / QB tendency — no extra fetch). */
export function ownTeamPackForProp(opts: {
  sport?: string | null;
  ownTeamId?: string | null;
  map?: FootballOppDefenseMap | null;
}): FootballOppDefenseSlice | null {
  return oppDefensePackForOpponent({
    sport: opts.sport,
    opponentTeamId: opts.ownTeamId,
    map: opts.map,
  });
}
