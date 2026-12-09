/**
 * Coach v3 phase 2b-2: builds the grader's inputs on the server.
 *
 * Inputs are the same evidence the phone fetches before grading: each player's
 * game log with vs-opponent games, and each team's defense payload. They come
 * from this API's own sources, so grading needs no phone and no round trip.
 * A source that fails leaves that evidence absent. The grader then rejects
 * those rungs with a named reason, as it does on the phone. Nothing is invented.
 */
import type { EventMeta, StoredQuote } from "./quoteStore.js";
import type { Coach3GradeLeg, Coach3GradeRequest, Coach3GradeResult, Coach3Grader, Coach3Rung } from "./graderLoader.js";
import type { SimEntry } from "./simPool.js";

export type HistoryLoader = (sport: string, athleteId: string, opponentTeamId: string | undefined) => Promise<Record<string, unknown> | null>;
export type DefenseLoader = (sport: string, teamId: string) => Promise<Record<string, unknown> | null>;

export type InputDeps = {
  loadHistory: HistoryLoader;
  loadDefense: DefenseLoader;
  /** Max concurrent source reads. */
  concurrency?: number;
};

export type InputStats = { players: number; historyLoaded: number; teams: number; defenseLoaded: number };

type HistorySlice = {
  player: string;
  labels?: string[];
  recent: Array<{ date?: string; opp?: string; stats?: unknown }>;
  vsOpponent: Array<{ date?: string; stats?: unknown }>;
  minutesTrend: { l5: number | null; l10: number | null; season: number | null; direction: string | null } | null;
};

/** Same slice the phone builds from the shared prop-sim history payload. */
export function historySlice(player: string, h: Record<string, any>): HistorySlice {
  const mt = h.minutesTrend;
  return {
    player,
    labels: h.labels,
    recent: (h.recent ?? []).slice(0, 10).map((g: any) => ({ date: g.date ?? undefined, opp: g.opponentName ?? undefined, stats: g.stats })),
    vsOpponent: (h.vsOpponent ?? []).slice(0, 5).map((g: any) => ({ date: g.date ?? undefined, stats: g.stats })),
    minutesTrend: mt ? { l5: mt.l5 ?? null, l10: mt.l10 ?? null, season: mt.season ?? null, direction: mt.direction ?? null } : null,
  };
}

async function mapBounded<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export function rungFromQuote(q: StoredQuote): Coach3Rung {
  return { player: q.player, athleteId: q.athleteId, marketKey: q.marketKey, side: q.side, line: q.line, price: q.price,
    book: q.book, alt: q.alt, eventId: q.oddsEventId, providerUpdatedAt: q.providerUpdatedAt,
    playerTeamId: q.playerTeamId, position: q.position, edge: q.edge, bookSpread: q.bookSpread };
}

/** The team a player is facing, from the player's own team id. Null when it cannot be told. */
export function opponentTeamId(meta: EventMeta, playerTeamId: string | null | undefined): string | undefined {
  if (!playerTeamId) return undefined;
  if (playerTeamId === meta.homeTeamId) return meta.awayTeamId ?? undefined;
  if (playerTeamId === meta.awayTeamId) return meta.homeTeamId ?? undefined;
  return undefined;
}

export async function buildGradeRequest(
  meta: EventMeta,
  legs: ReadonlyArray<{ quote: StoredQuote; sim: Pick<SimEntry, "hitProbability" | "simulations" | "raw"> }>,
  deps: InputDeps,
): Promise<{ request: Coach3GradeRequest; stats: InputStats }> {
  const concurrency = deps.concurrency ?? 4;
  const players = new Map<string, { player: string; athleteId: string; oppId: string | undefined }>();
  for (const { quote: q } of legs) {
    if (!q.athleteId) continue;
    players.set(`${q.player}#${q.athleteId}`, { player: q.player, athleteId: q.athleteId, oppId: opponentTeamId(meta, q.playerTeamId) });
  }
  const playerHistory: Record<string, unknown> = {};
  const loaded = await mapBounded([...players.entries()], concurrency, async ([key, p]) => {
    try {
      const h = await deps.loadHistory(meta.sport, p.athleteId, p.oppId);
      return h ? [key, historySlice(p.player, h)] as const : null;
    } catch { return null; }
  });
  for (const row of loaded) if (row) playerHistory[row[0]] = row[1];

  const teamIds = [meta.homeTeamId, meta.awayTeamId].filter((x): x is string => !!x);
  const defenses = await mapBounded(teamIds, concurrency, async (teamId) => {
    try {
      const def = await deps.loadDefense(meta.sport, teamId);
      return def ? { teamId, teamName: teamId === meta.homeTeamId ? meta.home : meta.away, def } : null;
    } catch { return null; }
  });
  const teamDefenses = defenses.filter((d): d is NonNullable<typeof d> => !!d);

  const request: Coach3GradeRequest = {
    event: { sport: meta.sport, home: meta.home, away: meta.away, startsAt: meta.startsAt, homeTeamId: meta.homeTeamId ?? null,
      awayTeamId: meta.awayTeamId ?? null, homeAbbr: meta.homeAbbr ?? null, awayAbbr: meta.awayAbbr ?? null },
    legs: legs.map((l): Coach3GradeLeg => ({ rung: rungFromQuote(l.quote),
      sim: { hitProbability: l.sim.hitProbability, simulations: l.sim.simulations, nullReason: typeof l.sim.raw?.nullReason === "string" ? l.sim.raw.nullReason : null } })),
    playerHistory,
    teamDefenses,
  };
  return { request, stats: { players: players.size, historyLoaded: Object.keys(playerHistory).length, teams: teamIds.length, defenseLoaded: teamDefenses.length } };
}

export async function gradeEventLegs(grader: Coach3Grader, meta: EventMeta,
  legs: Parameters<typeof buildGradeRequest>[1], deps: InputDeps): Promise<{ results: Coach3GradeResult[]; stats: InputStats }> {
  const { request, stats } = await buildGradeRequest(meta, legs, deps);
  return { results: grader.gradePropBatch(request), stats };
}

/** Default sources: this server's own game-log loader and team-defense route. */
export function defaultInputDeps(): InputDeps {
  return {
    loadHistory: async (sport, athleteId, oppId) => {
      const m = await import("../lib/authoritativePlayerHistory.js");
      const { history } = await m.loadAuthoritativePlayerHistory(sport, athleteId);
      return history ? (m.toEnrichmentHistory(history, oppId) as unknown as Record<string, unknown>) : null;
    },
    loadDefense: async (sport, teamId) => {
      try {
        const q = new URLSearchParams({ sport, teamId });
        const r = await fetch(`http://127.0.0.1:${process.env.PORT || "5000"}/api/sports/team-defense?${q}`, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok) { await r.text().catch(() => {}); return null; }
        return (await r.json()) as Record<string, unknown>;
      } catch { return null; }
    },
  };
}
