/**
 * Parse market constraints from Coach asks so "rushing and passing yards"
 * cannot stage rush attempts, receptions-count, INTs, or game totals.
 *
 * Sport scoping stays elsewhere. This module is market-only and does not
 * change hold / delivery / UI — only which markets may enter the scan pool
 * and survive final ticket selection.
 */

import { threadWantsPropsOnly } from "./slate.ts";
import { normalizeCoachLegTypos } from "./coach/parseAsk.ts";
import {
  askAllowsNcaafPlayerProps,
  askIsCollegeFootballOnly,
} from "./boardScanPropDelivery.ts";
import { matchExplicitMarketLocks } from "./explicitMarketLock.ts";
import { footballSkillPropFamilies } from "./footballSkillPropIntent.ts";

export type CoachAskMarketConstraint = {
  /** A bare TD scorer ask means scoring Yes/Over, not a No bet. */
  touchdownScorersOnly?: boolean;
  /** Stage props only — no ML / spread / total game lines. */
  propsOnly: boolean;
  /**
   * Stage game lines / alts / periods only — drop player props.
   * Opposite of propsOnly. Used for "no player props" / "game lines only".
   */
  gameLinesOnly: boolean;
  fullGameOnly?: boolean;
  /**
   * Drop Over/Under game totals (keep ML / puck line / spread).
   * Phone: "Bet365 doesn't have over or under for NHL".
   */
  excludeTotals: boolean;
  /**
   * When the ask names a game count ("only from 2 games"), prefer filling
   * within that many matchups (raises per-game leg cap). null = unset.
   */
  maxGames: number | null;
  /**
   * Allowed Odds API market keys (canonical, without `_alternate` / period suffix).
   * Empty array = no market allowlist (all props OK when propsOnly).
   * null = no market constraint at all.
   */
  allowedMarketKeys: string[] | null;
};

const RUSH_YARDS_KEYS = ["player_rush_yds"] as const;
const REC_YARDS_KEYS = ["player_reception_yds"] as const;
const PASS_YARDS_KEYS = ["player_pass_yds"] as const;

/** Broader skill-prop families when the ask says "props" (not yards-only). */
const RUSH_PROP_KEYS = [
  "player_rush_yds",
  "player_rush_attempts",
  "player_rush_tds",
] as const;
const REC_PROP_KEYS = [
  "player_reception_yds",
  "player_receptions",
  "player_reception_tds",
] as const;
const PASS_PROP_KEYS = [
  "player_pass_yds",
  "player_pass_tds",
  "player_pass_interceptions",
  "player_pass_attempts",
  "player_pass_completions",
] as const;

/** MLB home-run prop family (mains + alts via canonical key). */
const HOME_RUN_PROP_KEYS = ["batter_home_runs"] as const;

/** First-TD / anytime-TD / FG / combo asks. */
const TD_PROP_KEYS = ["player_anytime_td"] as const;
const ANYTIME_TD_PROP_KEYS = ["player_anytime_td"] as const;
const FIRST_TD_PROP_KEYS = ["player_first_td"] as const;
const FG_PROP_KEYS = ["player_field_goals"] as const;
const FOOTBALL_COMBO_PROP_KEYS = [
  "player_pass_rush_yds",
  "player_rush_reception_yds",
  "player_rush_reception_tds",
  "player_pass_rush_reception_yds",
  "player_pass_rush_reception_tds",
] as const;
const MLB_BATTER_STAT_KEYS = [
  "batter_hits",
  "batter_total_bases",
  "batter_home_runs",
  "batter_rbis",
  "batter_runs",
  "batter_stolen_bases",
  "batter_hits_runs_rbis",
] as const;
const MLB_PITCHER_STAT_KEYS = ["pitcher_strikeouts", "pitcher_outs"] as const;
const NBA_COMBO_PROP_KEYS = [
  "player_points_rebounds_assists",
  "player_points_rebounds",
  "player_points_assists",
  "player_rebounds_assists",
  "player_double_double",
] as const;
const SOCCER_SPECIAL_LINE_KEYS = ["btts", "draw_no_bet", "double_chance"] as const;

/** Strip alternate / period suffixes so allowlist checks stay stable. */
export function canonicalPropMarketKey(marketKey: string | null | undefined): string {
  let k = String(marketKey ?? "").trim().toLowerCase();
  if (!k) return "";
  if (k.endsWith("_alternate")) k = k.slice(0, -"_alternate".length);
  k = k.replace(/_(q1|q2|q3|q4|h1|h2|1h|2h|f5)$/i, "");
  if (k === "batter_runs_scored") return "batter_runs";
  if (k === "player_1st_td") return "player_first_td";
  return k;
}

/**
 * Pair skill words that share a trailing "yards" (or each name yards).
 * Does NOT treat "rushing yards and passing TDs" as pass-yards — yards must
 * bind to the skill word, not merely appear somewhere in the ask.
 */
function yardsScopesBothSidesOfAnd(t: string, left: RegExp, right: RegExp): boolean {
  const L = left.source;
  const R = right.source;
  // "rushing and passing yards" / "passing and receiving yards"
  const shared = new RegExp(
    `(?:${L})(?:\\s+\\w+){0,2}\\s+and\\s+(?:${R})(?:\\s+\\w+){0,2}\\s+yards?\\b`,
    "i",
  );
  const sharedRev = new RegExp(
    `(?:${R})(?:\\s+\\w+){0,2}\\s+and\\s+(?:${L})(?:\\s+\\w+){0,2}\\s+yards?\\b`,
    "i",
  );
  // "rushing yards and passing yards"
  const both = new RegExp(
    `(?:${L})\\s+yards?\\b[\\s\\S]{0,32}\\band\\b[\\s\\S]{0,32}(?:${R})\\s+yards?\\b`,
    "i",
  );
  const bothRev = new RegExp(
    `(?:${R})\\s+yards?\\b[\\s\\S]{0,32}\\band\\b[\\s\\S]{0,32}(?:${L})\\s+yards?\\b`,
    "i",
  );
  return shared.test(t) || sharedRev.test(t) || both.test(t) || bothRev.test(t);
}

/** "rushing, passing, and receiving yards" list form. */
function yardsFamilyListFlags(t: string): {
  rush: boolean;
  pass: boolean;
  rec: boolean;
} | null {
  const m = t.match(
    /\b((?:rush(?:ing)?|pass(?:ing)?|receiv\w*)(?:\s*,\s*(?:rush(?:ing)?|pass(?:ing)?|receiv\w*))+(?:\s*,?\s*and\s+(?:rush(?:ing)?|pass(?:ing)?|receiv\w*))?)\s+yards?\b/i,
  );
  if (!m) return null;
  const chunk = m[1].toLowerCase();
  return {
    rush: /rush/.test(chunk),
    pass: /pass/.test(chunk),
    rec: /receiv/.test(chunk),
  };
}

function hasRushYardsAsk(t: string): boolean {
  if (
    /\brush(?:ing)?\s+yards?\b/i.test(t) ||
    /\brush(?:ing)?\s+yds?\b/i.test(t)
  ) {
    return true;
  }
  const list = yardsFamilyListFlags(t);
  if (list?.rush) return true;
  return (
    yardsScopesBothSidesOfAnd(t, /\brush(?:ing)?\b/i, /\breceiv(?:ing|e|er)?\b/i) ||
    yardsScopesBothSidesOfAnd(t, /\brush(?:ing)?\b/i, /\bpass(?:ing)?\b/i)
  );
}

function hasRecYardsAsk(t: string): boolean {
  if (
    /\breceiv(?:ing|e)?\s+yards?\b/i.test(t) ||
    /\breception\s+yards?\b/i.test(t) ||
    /\brec(?:eiving)?\s+yds?\b/i.test(t)
  ) {
    return true;
  }
  const list = yardsFamilyListFlags(t);
  if (list?.rec) return true;
  return (
    yardsScopesBothSidesOfAnd(t, /\brush(?:ing)?\b/i, /\breceiv(?:ing|e|er)?\b/i) ||
    yardsScopesBothSidesOfAnd(t, /\bpass(?:ing)?\b/i, /\breceiv(?:ing|e|er)?\b/i)
  );
}

function hasPassYardsAsk(t: string): boolean {
  if (
    /\bpass(?:ing)?\s+yards?\b/i.test(t) ||
    /\bpass(?:ing)?\s+yds?\b/i.test(t)
  ) {
    return true;
  }
  const list = yardsFamilyListFlags(t);
  if (list?.pass) return true;
  return (
    yardsScopesBothSidesOfAnd(t, /\brush(?:ing)?\b/i, /\bpass(?:ing)?\b/i) ||
    yardsScopesBothSidesOfAnd(t, /\bpass(?:ing)?\b/i, /\breceiv(?:ing|e|er)?\b/i)
  );
}

/**
 * "rushing receiving and passing props" / "pass + rush props" — skill families
 * including bare "10 leg rushing and receiving". Does not fire on generic NFL asks.
 */
function skillPropFamilyFlags(t: string): {
  rush: boolean;
  pass: boolean;
  rec: boolean;
} | null {
  return footballSkillPropFamilies(t);
}

/**
 * "3 leg home run" / "6 home run hitters" / "HR props" — MLB HR prop ticket.
 * Must not fill with spreads, strikeouts, or other prop families.
 */
function hasHomeRunPropAsk(t: string): boolean {
  if (/\bhome\s*runs?\b/i.test(t)) return true;
  if (/\bhomers?\b/i.test(t)) return true;
  // Standalone HR token ("3 leg hr", "hr props") — not "throw" / "three".
  if (/\bhrs?\b/i.test(t)) return true;
  return false;
}

function hasFirstTdAsk(t: string): boolean {
  return /\b(?:first|1st)\s+(?:td|touchdown)\b/i.test(t);
}

/** Explicit anytime / ATD — never broaden to First TD or pass TDs. */
function hasAnytimeTdAsk(t: string): boolean {
  if (hasFirstTdAsk(t)) return false;
  return /\banytime\s+(?:td|touchdown)\b/i.test(t) || /\batd\b/i.test(t);
}

/**
 * Bare "touchdown" / "td" market lock (broader TD family).
 * Phone: "5 leg touchdown" was NOT matching → board scanned game lines.
 * Explicit anytime/ATD is handled separately via hasAnytimeTdAsk / fb_anytime_td.
 */
function hasTouchdownPropAsk(t: string): boolean {
  if (hasFirstTdAsk(t)) return false;
  if (hasAnytimeTdAsk(t)) return false;
  if (/\btouchdowns?\b/i.test(t)) return true;
  // Standalone "td" / "tds" ("5 leg td", "td props") — not a substring of other words.
  if (/\btds?\b/i.test(t)) return true;
  return false;
}

function hasFieldGoalPropAsk(t: string): boolean {
  return /\bfield\s*goals?\b/i.test(t) || /\bfgs?\b/i.test(t);
}

function hasFootballComboPropAsk(t: string): boolean {
  return (
    /\bpass(?:ing)?\s*\+\s*rush/i.test(t) ||
    /\brush(?:ing)?\s*\+\s*rec/i.test(t) ||
    /\b(?:pass|rush|rec(?:eiving)?).{0,12}(?:combo|combined)\b/i.test(t) ||
    /\bcombo\s+props?\b/i.test(t)
  );
}

function hasDoubleDoubleAsk(t: string): boolean {
  return /\bdouble[-\s]?doubles?\b/i.test(t) || /\bdds?\b/i.test(t);
}

function hasPraAsk(t: string): boolean {
  return /\bpra\b/i.test(t) || /\bpoints?\s*\+\s*reb(?:ounds?)?\s*\+\s*ast/i.test(t);
}

function hasSoccerSpecialAsk(t: string): boolean {
  return (
    /\bbtts\b/i.test(t) ||
    /\bboth\s+teams?\s+to\s+score\b/i.test(t) ||
    /\bdraw\s*no\s*bet\b/i.test(t) ||
    /\bdnb\b/i.test(t) ||
    /\bdouble\s+chance\b/i.test(t)
  );
}

/**
 * Market allowlist + props-only flag for a Coach ask.
 * Example: "10 lag rushing and passing yards"
 * → propsOnly + player_rush_yds + player_pass_yds (alts included via canonical key).
 * Example: "9 leg nfl rushing receiving and passing props"
 * → propsOnly + rush/rec/pass skill prop families (no spreads/totals).
 * Example: "3 leg home run"
 * → propsOnly + batter_home_runs (no spreads / strikeouts).
 */
export function parseCoachAskMarketConstraint(
  text: string | null | undefined,
  priorUserTexts: string[] = [],
  options: { researchOnly?: boolean } = {},
): CoachAskMarketConstraint {
  const t = normalizeCoachLegTypos(String(text ?? "").trim());
  const empty: CoachAskMarketConstraint = {
    propsOnly: false,
    gameLinesOnly: false,
    excludeTotals: false,
    maxGames: null,
    allowedMarketKeys: null,
  };
  if (!t) return empty;

  const maxGames = parseMaxGamesFromAsk(t);
  const excludeTotals = wantsNoTotalsAsk(t);
  // No O/U / no totals → game lines only (ML / puck line / spread), never props fill.
  // Legacy college bare asks default here via wantsGameLinesOnlyAsk — but an
  // explicit market-family lock below takes precedence over that automatic default.
  const gameLinesOnly = wantsGameLinesOnlyAsk(t, options) || excludeTotals;
  const fullGameOnly = /\bfull[-\s]+games?\b/i.test(t);

  // Explicit single/multi-stat lock (all sports) — shared with server chat.
  // Same-stat `_alternate` rungs remain allowed via canonicalPropMarketKey.
  const explicit = matchExplicitMarketLocks(t);

  // Football yards compound phrasing ("rushing and passing yards") — dedicated
  // helpers understand shared trailing "yards". Union with any other explicit
  // locks (e.g. "rushing yards and TDs") so named families stay locked.
  // Named yards intent always wins over automatic college game-lines default.
  const rushYds = hasRushYardsAsk(t);
  const recYds = hasRecYardsAsk(t);
  const passYds = hasPassYardsAsk(t);
  if (rushYds || recYds || passYds) {
    const keys = new Set<string>();
    if (rushYds) for (const k of RUSH_YARDS_KEYS) keys.add(k);
    if (recYds) for (const k of REC_YARDS_KEYS) keys.add(k);
    if (passYds) for (const k of PASS_YARDS_KEYS) keys.add(k);
    if (explicit) {
      for (const k of explicit.allowedMarketKeys) keys.add(k);
    }
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...keys],
    };
  }

  // Explicit market-family lock wins over broad automatic board-mode defaults
  // (college gameLinesOnly). Do not silently discard a named family merely
  // because bare NCAAF/college defaults toward team markets.
  if (explicit) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...explicit.allowedMarketKeys],
      ...((explicit.ids.includes("fb_touchdowns") || explicit.ids.includes("fb_anytime_td")) && !/\bunder\b|\bno\s+(?:tds?|touchdowns?)\b/i.test(t) ? { touchdownScorersOnly: true } : {}),
    };
  }

  if (hasHomeRunPropAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...HOME_RUN_PROP_KEYS],
    };
  }

  if (hasFirstTdAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...FIRST_TD_PROP_KEYS],
    };
  }
  if (hasAnytimeTdAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...ANYTIME_TD_PROP_KEYS],
    };
  }
  if (hasTouchdownPropAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...TD_PROP_KEYS],
    };
  }
  if (hasFieldGoalPropAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...FG_PROP_KEYS],
    };
  }
  if (hasFootballComboPropAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...FOOTBALL_COMBO_PROP_KEYS],
    };
  }
  if (hasDoubleDoubleAsk(t) || /\btriple[-\s]?doubles?\b/i.test(t)) {
    return {
      propsOnly: true, gameLinesOnly: false, excludeTotals: false, maxGames,
      allowedMarketKeys: [
        ...(hasDoubleDoubleAsk(t) ? ["player_double_double"] : []),
        ...(/\btriple[-\s]?doubles?\b/i.test(t) ? ["player_triple_double"] : []),
      ],
    };
  }
  if (hasPraAsk(t)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: [...NBA_COMBO_PROP_KEYS],
    };
  }
  if (hasSoccerSpecialAsk(t)) {
    return {
      propsOnly: false,
      gameLinesOnly: true,
      excludeTotals,
      maxGames,
      allowedMarketKeys: [...SOCCER_SPECIAL_LINE_KEYS],
    };
  }

  const skillProps = skillPropFamilyFlags(t);
  if (skillProps) {
    const keys: string[] = [];
    if (skillProps.rush) keys.push(...RUSH_PROP_KEYS);
    if (skillProps.rec) keys.push(...REC_PROP_KEYS);
    if (skillProps.pass) keys.push(...PASS_PROP_KEYS);
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: keys,
    };
  }

  if (!gameLinesOnly && threadWantsPropsOnly(t, priorUserTexts)) {
    return {
      propsOnly: true,
      gameLinesOnly: false,
      excludeTotals: false,
      maxGames,
      allowedMarketKeys: null,
    };
  }

  return {
    propsOnly: false,
    gameLinesOnly,
    fullGameOnly,
    excludeTotals,
    maxGames,
    allowedMarketKeys: null,
  };
}

/** "doesn't have over/under" / "no totals" — ML & puck line / spread only. */
export function wantsNoTotalsAsk(text: string | null | undefined): boolean {
  const t = String(text ?? "").toLowerCase();
  if (!t) return false;
  if (/\bno\s+totals?\b/.test(t)) return true;
  if (/\bwithout\s+totals?\b/.test(t)) return true;
  if (/\bno\s+(?:over\s*(?:\/|or)\s*under|o\s*\/\s*u)\b/.test(t)) return true;
  if (/\bwithout\s+(?:over\s*(?:\/|or)\s*under|o\s*\/\s*u)\b/.test(t)) return true;
  if (/\bdoesn'?t\s+have\s+(?:over\s*(?:\/|or)\s*under|o\s*\/\s*u|totals?)\b/.test(t)) {
    return true;
  }
  if (/\bno\s+over\s+or\s+under\b/.test(t)) return true;
  if (/\bmoneylines?\s+(?:and|&|\+|\/)\s+puck\s*lines?\b/.test(t)) return true;
  return false;
}

/** "no player props" / "without props" / "game lines only" — not "props only". */
export function wantsGameLinesOnlyAsk(text: string | null | undefined, options: { researchOnly?: boolean } = {}): boolean {
  const t = String(text ?? "").toLowerCase();
  if (!t) return false;
  if (wantsNoTotalsAsk(t)) return true;
  // "Team props" = team totals / ML / puck — never player Under 0.5 stacks.
  if (/\bteam\s+props?\b/.test(t) && !/\bplayer\s+props?\b/.test(t)) return true;
  // Explicit no-prop phrasing wins even when "props only" appears later in the
  // same ask ("no player props only from 2 games").
  if (/\bno\s+player\s+props?\b/.test(t)) return true;
  if (/\bwithout\s+player\s+props?\b/.test(t)) return true;
  if (/\bno\s+props?\b/.test(t)) return true;
  if (/\bwithout\s+props?\b/.test(t)) return true;
  if (/\bgame\s*lines?\s+only\b/.test(t)) return true;
  if (/\bsides?\s+only\b/.test(t)) return true;
  const namesGameMarket = /\b(?:spreads?|money\s*lines?|ml|totals?|puck\s*lines?|run\s*lines?|handicaps?)\b/i.test(t);
  const namesProps = /\b(?:player|props?)\b/i.test(t) || !!matchExplicitMarketLocks(t);
  if (namesGameMarket && !namesProps) return true;
  // Legacy simulation path: college books generally post team spreads / totals / Q lines — not player
  // yards. Bare "8 leg college" / "8 leg Collage" / NCAAF → game lines only
  // unless the user named player props. Mixed "soccer and college" stays off.
  if (!options.researchOnly && askIsCollegeFootballOnly(t) && !askAllowsNcaafPlayerProps(t)) return true;
  return false;
}

/** "only from 2 games" / "from 2 games" / "2-game parlay". */
export function parseMaxGamesFromAsk(text: string | null | undefined): number | null {
  const t = String(text ?? "").toLowerCase();
  if (!t) return null;
  const m =
    t.match(/\bonly\s+from\s+(\d{1,2})\s+games?\b/) ||
    t.match(/\bfrom\s+(?:just\s+)?(\d{1,2})\s+games?\b/) ||
    t.match(/\b(\d{1,2})[-\s]?games?\s+(?:parlay|sgp|ticket)\b/) ||
    t.match(/\b(\d{1,2})\s+game\s+parlay\b/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 1 || n > 20) return null;
  return n;
}

export function propMarketKeyAllowed(
  marketKey: string | null | undefined,
  allowed: readonly string[] | null | undefined,
): boolean {
  if (!allowed || allowed.length === 0) return true;
  const canon = canonicalPropMarketKey(marketKey);
  if (!canon) return false;
  const allow = new Set(allowed.map((k) => canonicalPropMarketKey(k)));
  return allow.has(canon);
}

/** Filter posted prop-pool rows to the ask's market allowlist. */
export function filterPropPoolByAskMarkets<
  T extends { marketKey?: string | null; side?: string | null },
>(pool: T[], allowed: readonly string[] | null | undefined, constraint?: Pick<CoachAskMarketConstraint, "touchdownScorersOnly">): T[] {
  if (!allowed || allowed.length === 0) return pool;
  return pool.filter((row) => propMarketKeyAllowed(row.marketKey, allowed) && (!constraint?.touchdownScorersOnly || canonicalPropMarketKey(row.marketKey) !== "player_anytime_td" || /^(over|yes)$/i.test(row.side ?? "")));
}

/** Final ticket defense: drop legs outside the allowlist (or non-props when props-only). */
export function filterPicksByAskMarketConstraint<
  T extends {
    isProp?: boolean;
    sport?: string | null;
    propMarketKey?: string | null;
    propSide?: string | null;
    market?: string | null;
    pick?: string | null;
  },
>(picks: T[], constraint: CoachAskMarketConstraint): T[] {
  // Football periods are excluded from Coach tickets, including recovery paths.
  let out = picks.filter(p => !(/^(?:nfl|ncaaf|football|cfb|college[-_]football|americanfootball(?:_.*)?)$/i.test(String(p.sport ?? "")) &&
    /\b(?:q[1-4]|[1-4]q|[12]h|h[12]|quarter|half)\b|_(?:q[1-4]|h[12]|[12]h)\b/i.test(String(p.market ?? p.propMarketKey ?? ""))));
  if (constraint.propsOnly) {
    out = out.filter((p) => !!p.isProp);
  }
  if (constraint.gameLinesOnly) {
    out = out.filter((p) => !p.isProp);
  }
  if (constraint.fullGameOnly) {
    out = out.filter(p => !/\b(?:q[1-4]|[1-4]q|[12]h|h[12]|quarter|half|period|inning|f[1-9]|race(?:[-\s]+to)?)\b|_(?:q[1-4]|h[12]|[12]h|f[1-9])\b/i.test(String(p.market ?? "")));
  }
  if (constraint.excludeTotals) {
    out = out.filter((p) => {
      const m = String(p.market ?? "");
      const pick = String(p.pick ?? "");
      // Keep ML / puck line / spread — drop Over/Under totals (incl. team totals).
      if (/\btotal\b/i.test(m)) return false;
      if (/\b(over|under)\b/i.test(pick) && !/\b(puck|run|spread|handicap)\b/i.test(m)) {
        return false;
      }
      return true;
    });
  }
  if (constraint.allowedMarketKeys && constraint.allowedMarketKeys.length > 0) {
    out = out.filter((p) =>
      propMarketKeyAllowed(p.propMarketKey ?? null, constraint.allowedMarketKeys),
    );
  }
  if (constraint.touchdownScorersOnly) {
    out = out.filter(p => canonicalPropMarketKey(p.propMarketKey) !== "player_anytime_td" || /^(over|yes)$/i.test(p.propSide ?? "") || (!p.propSide && /\b(over|yes)\b/i.test(p.pick ?? "")));
  }
  return out;
}

/** Provider game rows have no propMarketKey; player-stat allowlists apply at delivery. */
export function filterGameLinesForCoachSimulation<T extends { sport?: string | null; market?: string | null; pick?: string | null }>(
  lines: T[], constraint: CoachAskMarketConstraint,
): T[] {
  return filterPicksByAskMarketConstraint(lines, { ...constraint, allowedMarketKeys: null });
}
