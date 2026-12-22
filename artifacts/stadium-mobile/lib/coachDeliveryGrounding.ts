import { marketFamily } from "./altLinePool.ts";
/**
 * Final delivery gate — strip proven player/team/game mismatches before the
 * ticket ships, refill only from already-qualified candidates, and leave
 * honest shortfall when the pool cannot recover.
 *
 * Unknown identity (missing abbr / unparseable game) is NOT a mismatch and
 * must not be removed. Observe-only reliability reporting stays separate.
 */

type GroundablePick = CoachReliabilityGroundingPick & { eventId?: string | null; pick?: string | null; odds?: number | null; startsAt?: string | null };
import {
  pickHasPlayerGameGroundingMismatch,
  type CoachReliabilityGroundingPick,
} from "./coachReliabilityGrounding.ts";
import { marketLadderKey } from "./marketLadderKey.ts";
import { maxLegsPerGame, maxPropsPerGame, wouldExceedMaxLegsPerGame,
  wouldExceedMaxPropsPerGame, wouldRepeatPlayerProp } from "./parlayCorrelationScore.ts";
import { wouldStackSameTeamTeamTotals } from "./coachP0UnvalidatedTotals.ts";
import { wouldConflictOppositeSideSamePeriod } from "./postLeanFinalFill.ts";
import { pickLegFingerprint } from "./parlayReachCore.ts";

export type DeliveryGroundingResult<T extends GroundablePick> = {
  picks: T[];
  /** Legs removed because player/team did not bind onto the pick's game. */
  removedCount: number;
  /** Qualified replacements seated after removals. */
  replacedCount: number;
  /** max(0, target − final length) after remove + replace. */
  shortfall: number;
  /** First mismatched game label among removed legs, else null. */
  affectedGame: string | null;
};

function asGroundingPick(p: GroundablePick): CoachReliabilityGroundingPick {
  return {
    game: p.game,
    teamAbbr: p.teamAbbr,
    player: p.player,
    isProp: p.isProp,
    propMarketKey: p.propMarketKey,
    athleteId: p.athleteId,
    market: p.market,
    sport: p.sport,
  };
}

/** Player props cannot be delivered when their team has not been identified.
 * This is stricter than observe-only mismatch telemetry: unknown is not a
 * proven mismatch, but it is also not verified evidence for a ticket. */
function lacksPlayerTeamEvidence(p: GroundablePick): boolean {
  const prop = p.isProp === true ||
    !!String(p.propMarketKey ?? "").trim() ||
    !!String(p.athleteId ?? "").trim();
  return prop && !!String(p.game ?? "").trim() && !!String(p.player ?? "").trim() && !String(p.teamAbbr ?? "").trim();
}

function unsafePlayerGameSeat(p: GroundablePick): boolean {
  return lacksPlayerTeamEvidence(p) ||
    pickHasPlayerGameGroundingMismatch(asGroundingPick(p));
}

/** Exclude proven mismatches and player props without team evidence. */
export function filterPicksForPlayerGameGrounding<T extends GroundablePick>(
  picks: readonly T[],
): T[] {
  return picks.filter((p) => !unsafePlayerGameSeat(p));
}

/**
 * After final slate/team belts: remove proven mismatches, top up from
 * qualified leftovers that also pass grounding, report shortfall vs target.
 */
export function applyDeliveryGroundingGate<T extends GroundablePick>(opts: {
  picks: readonly T[];
  qualifiedCandidates?: readonly T[] | null;
  target: number;
  legsPerGameCap?: number | null;
  maxPropsPerGameCap?: number | null;
  enforceLongTicketLimits?: boolean;
  /** Optional request-local authority, populated only after exact event/roster verification. */
  verifiedPlayerGameBinding?: (pick: T) => boolean;
  /** Use the verified event identity instead of display labels for prop exposure. */
  verifiedPropEventKey?: (pick: T) => string | undefined;
  onRejected?: (pick: T, reason: string) => void;
}): DeliveryGroundingResult<T> {
  const target =
    typeof opts.target === "number" && Number.isFinite(opts.target)
      ? Math.max(0, Math.floor(opts.target))
      : 0;
  // Grounding is the LAST refill path. It must use the same hard ticket
  // constraints as staging; a different line/price is not an independent seat.
  const shape = (p: GroundablePick) => ({ ...p, game: p.game ?? "", market: p.market ?? "",
    pick: p.pick ?? "", player: p.player ?? undefined, propMarketKey: p.propMarketKey ?? undefined, athleteId: p.athleteId ?? undefined, isProp: p.isProp === true, sport: p.sport ?? "", odds: p.odds ?? 0 });
  const cutoff = Date.now() + 30 * 60_000;
  const unsafeSeat = (p: T) => !opts.verifiedPlayerGameBinding?.(p) && unsafePlayerGameSeat(p);
  const blockedReason = (p: T, ticket: T[]): string | null => {
    const candidate = shape(p), current = ticket.map(shape);
    if (opts.enforceLongTicketLimits) {
      const startsAt = p.startsAt ? Date.parse(p.startsAt) : NaN;
      if (startsAt <= cutoff) return "game_start_within_30_minutes";
      const family = marketFamily(candidate.market).split(":").at(-1);
      if (!p.isProp && family && ["spread", "total", "moneyline"].includes(family)) {
        const count = current.filter(leg => !leg.isProp &&
          marketFamily(leg.market).split(":").at(-1) === family).length;
        if (count >= 5) return `game_market_family_cap:${family}`;
      }
    }
    // Provisional buffers can lack a market/game; absence is not a duplicate.
    if (!candidate.game || !candidate.market || !candidate.pick) return null;
    if (current.some(x => marketLadderKey(x) === marketLadderKey(candidate))) return "duplicate_market_ladder";
    if (wouldRepeatPlayerProp(candidate, current)) return "same_player_exposure";
    const propCap = opts.maxPropsPerGameCap ?? maxPropsPerGame(target);
    const eventKey = candidate.isProp ? opts.verifiedPropEventKey?.(p) : undefined;
    if (eventKey !== undefined
      ? ticket.filter(leg => leg.isProp && opts.verifiedPropEventKey?.(leg) === eventKey).length >= propCap
      : wouldExceedMaxPropsPerGame(candidate, current, propCap)) return "same_game_prop_cap";
    if (wouldExceedMaxLegsPerGame(candidate, current, maxLegsPerGame(target, opts.legsPerGameCap))) return "same_game_line_cap";
    if (wouldStackSameTeamTeamTotals(candidate, current)) return "same_team_total_stack";
    if (wouldConflictOppositeSideSamePeriod(candidate, current)) return "opposite_side_same_period";
    return null;
  };
  const incoming = opts.picks.slice();
  let affectedGame: string | null = null;
  let removedCount = 0;
  const kept: T[] = [];
  for (const p of incoming) {
    if (unsafeSeat(p)) {
      opts.onRejected?.(p, "player_game_grounding");
      removedCount += 1;
      if (!affectedGame) {
        const g = String(p.game ?? "").trim();
        if (g) affectedGame = g.slice(0, 120);
      }
      continue;
    }
    const reason = blockedReason(p, kept);
    if (reason) opts.onRejected?.(p, reason);
    else kept.push(p);
  }

  const used = new Set(kept.map(pickLegFingerprint));
  const out = kept.slice();
  let replacedCount = 0;
  const pool = opts.qualifiedCandidates ?? [];
  if (out.length < target && pool.length) {
    for (const cand of pool) {
      if (out.length >= target) break;
      const fp = pickLegFingerprint(cand);
      if (used.has(fp)) continue;
      const reason = unsafeSeat(cand) ? "player_game_grounding" : blockedReason(cand, out);
      if (reason) { opts.onRejected?.(cand, reason); continue; }
      used.add(fp);
      out.push(cand);
      replacedCount += 1;
    }
  }

  const finalPicks = target > 0 ? out.slice(0, target) : out;
  return {
    picks: finalPicks,
    removedCount,
    replacedCount,
    shortfall: Math.max(0, target - finalPicks.length),
    affectedGame,
  };
}
