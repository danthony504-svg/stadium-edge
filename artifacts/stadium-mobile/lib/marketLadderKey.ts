// Stable per-market ladder keys — shared by exhaustion collapse and ticket
// assembly so two alt rungs of the same side never share a Coach ticket.
// Identity uses canonical game + team nickname so "Cowboys -5.5" and
// "Dallas Cowboys -8.5" collapse to one full-game seating ladder.

import type { ParsedPick } from "../components/PickCard.tsx";
import { propMarketLabel } from "./propMarketLabel.ts";
import { propSharedDistributionMarketKey } from "./propSharedDistribution.ts";
import { marketFamily } from "./altLinePool.ts";
import { isTeamTotalMarket } from "./coachP0UnvalidatedTotals.ts";
import { parseMarketPeriod } from "./simMarketSupport.ts";
import { canonicalGameKey } from "./gameSimScoring.ts";

const norm = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function teamNick(team: string): string {
  const parts = norm(team).split(" ").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/**
 * Side identity for ladder seating — over/under or team nickname.
 * Full names ("Dallas Cowboys") and nicknames ("Cowboys") share one key.
 */
function pickSideKey(pick: string): string {
  const p = norm(pick);
  if (/\bover\b/.test(p)) return "over";
  if (/\bunder\b/.test(p)) return "under";
  const t = pick
    .replace(/\s*(ml|moneyline)\s*$/i, "")
    .replace(/\s*[+-]?\d+(?:\.\d+)?\s*$/, "")
    .trim();
  const nick = teamNick(t);
  return nick || norm(t);
}

/** Team-total side: nickname + over/under (not bare over/under). */
function teamTotalSideKey(pick: string): string {
  const side = /\bunder\b/i.test(pick) ? "under" : /\bover\b/i.test(pick) ? "over" : "na";
  const stripped = pick
    .replace(/\b(over|under|o|u)\b/gi, " ")
    .replace(/[+-]?\d+(?:\.\d+)?/g, " ")
    .trim();
  const nick = teamNick(stripped);
  return `${nick || "team"}|${side}`;
}

/** Extract posted line/point from a pick label for score-key uniqueness. */
export function postedLineKey(pick: {
  pick: string;
  propLine?: number | null;
}): string {
  if (pick.propLine != null && Number.isFinite(pick.propLine)) {
    return String(pick.propLine);
  }
  const m = String(pick.pick ?? "").match(/([+-]?\d+(?:\.\d+)?)/);
  return m?.[1] ?? "na";
}

function ladderEventKey(pick: { game: string; sport?: string; espnEventId?: string | null; eventId?: string | null }) {
  if (pick.espnEventId) return `espn:${pick.sport ?? ""}:${pick.espnEventId}`;
  if (pick.eventId) return `provider:${pick.sport ?? ""}:${pick.eventId}`;
  return canonicalGameKey(pick.game);
}

/** Stable key for one posted market ladder (game line family or player prop market). */
export function marketLadderKey(pick: {
  game: string;
  sport?: string;
  espnEventId?: string | null;
  eventId?: string | null;
  market: string;
  pick: string;
  isProp?: boolean;
  player?: string | null;
  propSide?: string | null;
  propMarketKey?: string | null;
}): string {
  const gameKey = ladderEventKey(pick);
  if (pick.isProp) {
    const player = norm(pick.player ?? pick.pick.split(/\s+/)[0] ?? "");
    // Strip alt suffix so main + alt rungs of the same participant+stat+side
    // share one seating ladder (score pool still distinguishes via score key).
    const market = norm(pick.propMarketKey
      ? propMarketLabel(propSharedDistributionMarketKey(pick.propMarketKey))
      : pick.market)
      .replace(/\balternate\b/g, " ")
      .replace(/\balt\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const side =
      pick.propSide ??
      (/\bover\b/i.test(pick.pick) ? "Over" : /\bunder\b/i.test(pick.pick) ? "Under" : "");
    return `${gameKey}|prop|${player}|${market}|${side}`.toLowerCase();
  }
  const fam = marketFamily(pick.market);
  // Team totals are a distinct settlement family from game totals.
  if (isTeamTotalMarket(pick.market)) {
    const period = fam.includes(":") ? fam.split(":")[0] + ":" : "";
    return `${gameKey}|${period}teamtotal|${teamTotalSideKey(pick.pick)}`.toLowerCase();
  }
  // Period + settlement family from marketFamily (e.g. spread, q2:spread).
  return `${gameKey}|${fam}|${pickSideKey(pick.pick)}`.toLowerCase();
}

/** Ticket-only grouping: opposing handicap sides are a middle, not independent legs.
 * Keep side/line identities unchanged in the scored candidate pool.
 */
export function ticketMarketLadderKey(pick: Parameters<typeof marketLadderKey>[0]): string {
  if (!pick.isProp && marketFamily(pick.market).endsWith("spread")) {
    return `${ladderEventKey(pick)}|${parseMarketPeriod(pick.market)}|spread-ticket`;
  }
  return marketLadderKey(pick);
}

/**
 * Score-pool key: correlation ladder + distinct posted threshold.
 * Distinct alt lines (67.5 vs 149.5) score independently; ticket seating still
 * uses {@link marketLadderKey} / {@link wouldRepeatMarketLadder} so only one
 * correlated rung lands on a ticket.
 */
export function marketLadderScoreKey(pick: {
  game: string;
  sport?: string;
  espnEventId?: string | null;
  eventId?: string | null;
  market: string;
  pick: string;
  isProp?: boolean;
  player?: string | null;
  propSide?: string | null;
  propMarketKey?: string | null;
  propLine?: number | null;
}): string {
  return `${marketLadderKey(pick)}|${postedLineKey(pick)}`;
}

/** True when `candidate` shares a market ladder already on the ticket. */
export function wouldRepeatMarketLadder(
  candidate: Parameters<typeof marketLadderKey>[0],
  ticket: readonly Parameters<typeof marketLadderKey>[0][],
): boolean {
  if (!ticket.length) return false;
  const key = ticketMarketLadderKey(candidate);
  return ticket.some((p) => ticketMarketLadderKey(p) === key);
}

/**
 * Keep one rung per market ladder on a finished ticket (highest composite wins).
 * Phone: Colts +4.5 and Colts +3.5 1H alt spreads on the same ticket.
 * Phone: Cowboys -5.5 FG and Dallas Cowboys -8.5 FG on the same ticket.
 */
export function dedupePicksByMarketLadder<T extends ParsedPick>(picks: T[]): T[] {
  if (picks.length <= 1) return picks;
  const best = new Map<string, T>();
  const order: string[] = [];
  for (const p of picks) {
    const key = ticketMarketLadderKey(p);
    const prev = best.get(key);
    if (!prev) {
      best.set(key, p);
      order.push(key);
      continue;
    }
    const prevRank = prev.finalAiScore?.composite ?? prev.scores?.composite ?? 0;
    const nextRank = p.finalAiScore?.composite ?? p.scores?.composite ?? 0;
    if (nextRank > prevRank) best.set(key, p);
  }
  return order.map((k) => best.get(k)!).filter(Boolean);
}
