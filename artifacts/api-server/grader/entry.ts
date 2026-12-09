/**
 * Coach v3 server grader. Bundled by build-coach3-grader.mjs into
 * dist/coach3Grader.mjs. Every number here comes from the mobile modules:
 * the rubric, the final AI score, the prop provenance rules and the
 * qualification floors. Nothing is re-implemented, so the floors cannot drift.
 */
import { parsedPickFromPoolEntry, propSimLookupKey } from "../../stadium-mobile/lib/propSelection.ts";
import { propMarketLabel } from "../../stadium-mobile/lib/propMarketLabel.ts";
import { teamDefensePack } from "../../stadium-mobile/lib/propDefenseEvidence.ts";
import { attachPickScores } from "../../stadium-mobile/lib/pickScoreContext.ts";
import {
  COACH_PIPELINE_VERSION,
  COACH_SIM_MIN_CONFIDENCE,
  COACH_SIM_MIN_GRADE,
  evaluateCoachQualification,
} from "../../stadium-mobile/lib/coach/qualifyCoachCandidate.ts";
import {
  exactMarket10kProvenance,
  propProvenanceAllowsSeating,
} from "../../stadium-mobile/lib/coachPropProbabilityProvenance.ts";
import {
  oppDefensePackForOpponent,
  opponentTeamIdForProp,
  ownTeamIdForProp,
  ownTeamPackForProp,
} from "../../stadium-mobile/lib/footballOppDefenseContext.ts";
import {
  shouldBlockRushOverVsDefense,
  shouldDropPropMissingOppDefense,
} from "../../stadium-mobile/lib/footballRushDefense.ts";

type Loose = any;

export type Coach3Event = {
  sport: string;
  home: string;
  away: string;
  startsAt: string;
  homeTeamId?: string | null;
  awayTeamId?: string | null;
  homeAbbr?: string | null;
  awayAbbr?: string | null;
};

/** One posted rung, as the server's quote store holds it. */
export type Coach3Rung = {
  player: string;
  athleteId: string | null;
  marketKey: string;
  side: "Over" | "Under";
  line: number;
  price: number;
  book: string | null;
  alt: boolean;
  eventId: string | null;
  providerUpdatedAt: string | null;
  playerTeamId?: string | null;
  position?: string | null;
  edge?: number | null;
  bookSpread?: number | null;
};

export type Coach3GradeLeg = {
  rung: Coach3Rung;
  sim: { hitProbability: number | null; simulations: number | null; nullReason?: string | null };
};

export type Coach3GradeRequest = {
  event: Coach3Event;
  legs: Coach3GradeLeg[];
  /** Player history slices keyed Player#athleteId, built on the server. */
  playerHistory?: Record<string, Loose>;
  /** Raw team-defense payloads for the two teams, from the team-defense route. */
  teamDefenses?: Array<{ teamId: string; teamName?: string | null; def: Loose }>;
  realOdds?: Loose[];
  injuryTeams?: Loose[];
  mlbPlatoon?: Record<string, Loose>;
  mlbGameEnv?: Record<string, Loose>;
  matchupHistory?: Record<string, Loose>;
  matchupInjuries?: Record<string, Loose>;
};

export function poolEntryFromRung(event: Coach3Event, r: Coach3Rung): Loose {
  const teamAbbr =
    r.playerTeamId && r.playerTeamId === event.homeTeamId ? event.homeAbbr ?? null
    : r.playerTeamId && r.playerTeamId === event.awayTeamId ? event.awayAbbr ?? null
    : null;
  return {
    sport: event.sport,
    game: `${event.away} @ ${event.home}`,
    marketLabel: propMarketLabel(r.marketKey),
    marketKey: r.marketKey,
    player: r.player,
    line: r.line,
    side: r.side,
    odds: r.price,
    athleteId: r.athleteId,
    playerTeamId: r.playerTeamId ?? null,
    position: r.position ?? null,
    teamAbbr,
    startsAt: event.startsAt,
    alt: r.alt,
    eventId: r.eventId,
    sportsbook: r.book,
    sourceUpdatedAt: r.providerUpdatedAt,
    edge: r.edge ?? null,
    bookSpread: r.bookSpread ?? null,
  };
}

export type Coach3GradeResult = {
  index: number;
  status: "qualified" | "rejected";
  reason: string;
  grade: string | null;
  confidencePct: number | null;
  edgePct: number | null;
  simHit: number | null;
  composite: number | null;
  pick: Loose | null;
};

export const COACH3_GRADER_FLOORS = {
  pipelineVersion: COACH_PIPELINE_VERSION,
  minConfidence: COACH_SIM_MIN_CONFIDENCE,
  minGrade: COACH_SIM_MIN_GRADE,
} as const;

export function gradePropBatch(req: Coach3GradeRequest): Coach3GradeResult[] {
  const ev = req.event;
  const gameLabel = `${ev.away} @ ${ev.home}`;
  const sport = String(ev.sport).toLowerCase();
  const teamIdEntries: Array<[string, Loose]> =
    ev.homeTeamId && ev.awayTeamId
      ? [[gameLabel, { sport, homeTeamId: ev.homeTeamId, awayTeamId: ev.awayTeamId, homeTeam: ev.home, awayTeam: ev.away }]]
      : [];
  const teamIdMap = new Map<string, Loose>(teamIdEntries);
  const espnGames: Loose[] = [{
    sport, homeTeam: ev.home, awayTeam: ev.away, homeTeamId: ev.homeTeamId ?? null, awayTeamId: ev.awayTeamId ?? null,
    homeAbbr: ev.homeAbbr ?? null, awayAbbr: ev.awayAbbr ?? null,
  }];
  const oppRushDefense: Record<string, Loose> = {};
  for (const t of req.teamDefenses ?? []) {
    const slice = t.def ? teamDefensePack(t.def, t.teamName ?? null) : null;
    if (slice) oppRushDefense[`${sport}#${t.teamId}`] = slice;
  }
  const entries = req.legs.map((l) => poolEntryFromRung(ev, l.rung));
  const propPool = entries;
  const propSimulations = new Map<string, Loose>();
  const picks: Loose[] = [];
  req.legs.forEach((leg, i) => {
    const entry = entries[i]!;
    const pick = parsedPickFromPoolEntry(entry);
    picks.push(pick);
    const key = propSimLookupKey(pick, entry);
    if (!key) return;
    const prov = exactMarket10kProvenance({
      hitProbability: leg.sim.hitProbability,
      simulations: leg.sim.simulations,
      sport: entry.sport,
      marketKey: entry.marketKey,
      nullReason: leg.sim.nullReason ?? null,
      athleteId: entry.athleteId,
      eventId: entry.eventId,
      side: entry.side,
      line: entry.line,
    });
    propSimulations.set(key, {
      hitProbability: prov.hitProbability,
      nullReason: prov.nullReason,
      simulations: leg.sim.simulations,
      probabilityProvenance: prov,
    });
  });

  const scored = attachPickScores(picks, {
    realOdds: req.realOdds,
    propPool,
    matchupHistory: req.matchupHistory,
    matchupInjuries: req.matchupInjuries,
    playerHistory: req.playerHistory,
    injuryTeams: req.injuryTeams,
    mlbPlatoon: req.mlbPlatoon,
    mlbGameEnv: req.mlbGameEnv,
    oppRushDefense,
    espnGames,
    teamIdMap,
    propSimulations,
  });

  return scored.map((pick: Loose, index: number): Coach3GradeResult => {
    const fa = pick.finalAiScore ?? null;
    const base = {
      index,
      grade: fa?.grade ?? null,
      confidencePct: fa?.confidencePct ?? null,
      edgePct: fa?.edgePct ?? null,
      simHit: fa?.simHit ?? null,
      composite: fa?.composite ?? null,
      pick,
    };
    const reject = (reason: string): Coach3GradeResult => ({ ...base, status: "rejected", reason });

    const poolRow = propPool.find(
      (e: Loose) => e.game === pick.game && e.player === pick.player && e.side === pick.propSide,
    );
    const sportKey = pick.sport ?? poolRow?.sport;
    const pack = oppDefensePackForOpponent({
      sport: sportKey,
      opponentTeamId: opponentTeamIdForProp({
        sport: sportKey, game: pick.game, teamAbbr: poolRow?.teamAbbr,
        espnGames: espnGames, teamIdMap,
      }),
      map: oppRushDefense,
    });
    const ownPack = ownTeamPackForProp({
      sport: sportKey,
      ownTeamId: ownTeamIdForProp({
        sport: sportKey, game: pick.game, teamAbbr: poolRow?.teamAbbr,
        espnGames: espnGames, teamIdMap,
      }),
      map: oppRushDefense,
    });
    const ph: Loose =
      (req.playerHistory &&
        ((pick.player && pick.athleteId && req.playerHistory[`${pick.player}#${pick.athleteId}`]) ||
          Object.entries(req.playerHistory).find(([k]) =>
            pick.athleteId ? k.endsWith(`#${pick.athleteId}`) : pick.player ? k.startsWith(`${pick.player}#`) : false,
          )?.[1])) || null;

    if (!fa) return reject("missing_score");
    if (
      shouldDropPropMissingOppDefense({
        sport: sportKey, market: pick.propMarketKey ?? pick.market, side: pick.propSide,
        line: pick.propLine, pack, vsOpponentGames: ph?.vsOpponent?.length ?? 0,
      })
    ) return reject("opponent_evidence_missing");
    if (
      shouldBlockRushOverVsDefense({
        sport: sportKey, market: pick.propMarketKey ?? pick.market, side: pick.propSide,
        defense: pack?.rush ?? null, pack, ownPack,
      })
    ) return reject("rush_over_defense_block");

    const prov = pick.propProbabilityProvenance ?? fa.propProbabilityProvenance ?? null;
    if (
      !propProvenanceAllowsSeating(prov, {
        athleteId: pick.athleteId, eventId: pick.eventId,
        propMarketKey: pick.propMarketKey ?? pick.market, propSide: pick.propSide, propLine: pick.propLine,
      })
    ) return reject("simulation_identity_or_evidence_invalid");

    const q = evaluateCoachQualification(
      { ...pick, isProp: true, propsOnlyTicket: false },
      { requestStyle: "normal", isProp: true },
    );
    return { ...base, status: q.status, reason: q.reason };
  });
}
