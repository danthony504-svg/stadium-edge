/**
 * Coach v3 server grader. Bundled by build-coach3-grader.mjs into
 * dist/coach3Grader.mjs. Every number here comes from the mobile modules:
 * the rubric, the final AI score, the prop provenance rules and the
 * qualification floors. Nothing is re-implemented, so the floors cannot drift.
 */
import { parsedPickFromPoolEntry, propSimLookupKey } from "../../stadium-mobile/lib/propSelection.ts";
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

export type Coach3GradeLeg = {
  /** Mobile PropPoolEntry: the exact rung as posted by the book. */
  entry: Loose;
  /** Exact-market sim for that rung. */
  sim: { hitProbability: number | null; simulations: number | null; nullReason?: string | null };
};

export type Coach3GradeRequest = {
  legs: Coach3GradeLeg[];
  /** Extra pool rows for scoring context (line shopping). Defaults to the legs. */
  propPool?: Loose[];
  realOdds?: Loose[];
  playerHistory?: Record<string, Loose>;
  oppRushDefense?: Record<string, Loose>;
  espnGames?: Loose[];
  /** Entries of game label to team ids. */
  teamIdEntries?: Array<[string, Loose]>;
  injuryTeams?: Loose[];
  mlbPlatoon?: Record<string, Loose>;
  mlbGameEnv?: Record<string, Loose>;
  matchupHistory?: Record<string, Loose>;
  matchupInjuries?: Record<string, Loose>;
};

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
  const teamIdMap = new Map<string, Loose>(req.teamIdEntries ?? []);
  const propPool = req.propPool ?? req.legs.map((l) => l.entry);
  const propSimulations = new Map<string, Loose>();
  const picks: Loose[] = [];
  for (const leg of req.legs) {
    const pick = parsedPickFromPoolEntry(leg.entry);
    picks.push(pick);
    const key = propSimLookupKey(pick, leg.entry);
    if (!key) continue;
    const prov = exactMarket10kProvenance({
      hitProbability: leg.sim.hitProbability,
      simulations: leg.sim.simulations,
      sport: leg.entry.sport,
      marketKey: leg.entry.marketKey,
      nullReason: leg.sim.nullReason ?? null,
      athleteId: leg.entry.athleteId,
      eventId: leg.entry.eventId,
      side: leg.entry.side,
      line: leg.entry.line,
    });
    propSimulations.set(key, {
      hitProbability: prov.hitProbability,
      nullReason: prov.nullReason,
      simulations: leg.sim.simulations,
      probabilityProvenance: prov,
    });
  }

  const scored = attachPickScores(picks, {
    realOdds: req.realOdds,
    propPool,
    matchupHistory: req.matchupHistory,
    matchupInjuries: req.matchupInjuries,
    playerHistory: req.playerHistory,
    injuryTeams: req.injuryTeams,
    mlbPlatoon: req.mlbPlatoon,
    mlbGameEnv: req.mlbGameEnv,
    oppRushDefense: req.oppRushDefense,
    espnGames: req.espnGames,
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
        espnGames: req.espnGames, teamIdMap,
      }),
      map: req.oppRushDefense,
    });
    const ownPack = ownTeamPackForProp({
      sport: sportKey,
      ownTeamId: ownTeamIdForProp({
        sport: sportKey, game: pick.game, teamAbbr: poolRow?.teamAbbr,
        espnGames: req.espnGames, teamIdMap,
      }),
      map: req.oppRushDefense,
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
