import type { OddsGame } from "./api.ts";
import { rowMatchesAllowedSports } from "./coachAskSportScope.ts";
import { sportLabel } from "./sports.ts";
import { formatCoachPropFunnel, type CoachPropFunnel } from "./coachPropFunnel.ts";

/** The caller supplies the already-filtered pregame board. */
export function countLoadedPregameGames(games: readonly OddsGame[], allowedSports: readonly string[]): number {
  const loaded = new Set<string>();
  for (const game of games) {
    if (!game.id || !rowMatchesAllowedSports(game.sport, { allowedSports })) continue;
    if (game.markets?.some(market => market.outcomes?.some(
      outcome => Number.isFinite(outcome.price) && Math.abs(outcome.price) >= 100,
    ))) loaded.add(game.sport + ":" + game.id);
  }
  return loaded.size;
}

export type ShortfallInput = {
  requested: number;
  delivered: number;
  researchReasons?: readonly string[];
  pregameBoard?: { games: number; sports: readonly string[]; maxLegsPerGame: number };
  includeProps?: boolean;
  propPoolSize?: number;
  propCounts?: Readonly<Record<string, number>>;
  propWarning?: string;
  propFunnel?: CoachPropFunnel;
  gameLineRejections?: readonly string[];
  gameLinesHeld?: number;
};

// Legacy audit reason labels remain readable; research-only callers pass their
// measured reasons directly, never infer a failed simulation or quality floor.
const LABELS: Readonly<Record<string, string>> = {
  quality_confidence_floor: "below the confidence floor",
  quality_grade_floor: "below the grade floor",
  quality_non_positive_edge: "without positive edge",
  opponent_evidence_missing: "missing opponent evidence",
  pack_pending: "opponent data still loading",
  pack_missing: "opponent data unavailable",
  row_missing: "missing exact-market evidence",
  row_thin: "insufficient opponent sample",
  mapping_failed: "unverified event or team mapping",
  quote_timestamp_unverified: "missing verified quote timestamp",
  quote_stale: "stale quotes",
  "ticket_constraint:same_game_prop_cap": "held by per-game prop limit",
  "ticket_constraint:same_player_exposure": "duplicate player",
};
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function describeShortfall(input: ShortfallInput): string {
  if (input.delivered >= input.requested) return "";
  const lines: string[] = [];
  if (input.includeProps !== false) {
    const limited = input.propCounts?.simulation_rate_limited;
    if (count(limited)) lines.push("Coach hit a temporary limit while checking player props. Some props weren't evaluated. Try again in a minute. Player prop sides affected: " + limited + ".");
    const funnel = input.propFunnel;
    if (count(funnel?.totals.cacheMissEvents)) {
      const misses = funnel.totals.cacheMissEvents;
      lines.push("The server reported a prop cache miss for " + misses + " " + (misses === 1 ? "event." : "events."));
    }
    if (input.propWarning && !funnel?.totals.cacheMissEvents) lines.push(input.propWarning);
    if (funnel) {
      const summary = formatCoachPropFunnel(funnel);
      if (summary) lines.push(summary);
      else lines.push("Prop coverage was incomplete; exact board totals are unavailable.");
    }
    const reasons = Object.entries(input.propCounts ?? {})
      .filter(([key, n]) => Object.hasOwn(LABELS, key) && count(n))
      .sort((a, b) => b[1] - a[1])
      .map(([key, n]) => n + " " + LABELS[key]);
    if (reasons.length) {
      const prefix = !funnel && count(input.propPoolSize) ? input.propPoolSize + " in the prop pool. " : "";
      lines.push(prefix + "Of the sides reviewed: " + reasons.join("; ") + ".");
    } else if (!funnel && !input.propWarning && input.propPoolSize === 0) {
      lines.push("No player props were loaded for this request.");
    } else if (!funnel && count(input.propPoolSize) && !input.researchReasons?.length && !count(limited)) {
      lines.push("No rejection reasons were recorded for the reviewed prop sides.");
    }
  }
  const board = input.pregameBoard;
  if (board && board.games * board.maxLegsPerGame < input.requested) {
    const scope = board.sports.length ? " " + board.sports.map(sportLabel).join(" / ") : "";
    lines.push("Only " + board.games + scope + " " + (board.games === 1 ? "game" : "games") + " on the board in the next 48 hours.");
  }
  lines.push(...(input.researchReasons ?? []));
  for (const reason of input.gameLineRejections ?? []) lines.push("Game lines: " + reason);
  if (count(input.gameLinesHeld)) lines.push(input.gameLinesHeld + " spread and total lines are held.");
  return lines.length ? "Why it came up short:\n" + [...new Set(lines)].map(line => "- " + line).join("\n") : "";
}
