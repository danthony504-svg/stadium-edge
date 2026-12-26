import { askAllowsNcaafPlayerProps } from "../boardScanPropDelivery.ts";
import { filterPicksByAskMarketConstraint, parseCoachAskMarketConstraint } from "../coachAskMarketFilter.ts";
import { focalSportsFromText } from "../chatContextPriority.ts";
import { hardLockedSportsFromAsk } from "../coachAskSportScope.ts";
import { ncaafGameLineAskIsP0Blocked } from "../coachP0UnvalidatedTotals.ts";

// Match the longest phrases first, so "team props" is not a player-prop
// request and "run line" is not interpreted as the batter_runs stat.
const MONEYLINE = String.raw`(?:money[-\s]*lines?|ml)`;
const PROPS = String.raw`(?:(?:player[-\s]+)?props?)`;
const TOTAL = String.raw`(?:(?:(?:game|team)[-\s]+totals?|totals?(?![-\s]+bases?\b))|over\s*(?:\/|or|and)\s*under|o\s*\/\s*u)`;
const HELD = String.raw`(?:${TOTAL}|(?:game[-\s]+|team[-\s]+)?spreads?|handicaps?|puck[-\s]*lines?|run[-\s]*lines?|team[-\s]+props?|btts|both\s+teams?\s+to\s+score|draw\s*no\s*bet|dnb|double\s+chance|method\s+of\s+(?:victory|win)|fight\s+(?:to\s+go\s+the\s+distance|winner\s+by\s+method)|set\s+(?:winner|betting)|correct\s+score)`;
const GAME_LINES = String.raw`(?:(?:game|team)[-\s]*lines?|sides?)`;
const PERIOD = /\b(?:quarters?|periods?|innings?|q[1-4]|[1-4]q|[12]h|h[12]|f[1-9]|p[1-3]|[1-3]p|race[-\s]+to|(?:first|second|1st|2nd)\s+half|half\s+(?:money[-\s]*lines?|ml|spreads?|totals?|props?)|(?:first|1st)\s+(?:five|5)\b|(?:set|round)\s*\d+|(?:first|second|third|1st|2nd|3rd)\s+(?:set|round))\b/i;
const TERM = String.raw`(?:${HELD}|${MONEYLINE}|${GAME_LINES}|${PROPS})`;
const SEPARATOR = String.raw`(?:\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+|\s*[&+\/]\s*)`;
const token = (pattern: string) => new RegExp(`\\b${pattern}\\b`, "i");

function researchIntent(ask: string | null | undefined) {
  const excluded: string[] = [];
  const requested = String(ask ?? "").replace(
    new RegExp(String.raw`\b(?:no|not|without|exclude|excluding|except|skip|omit|avoid|don't\s+include|do\s+not\s+include|doesn'?t\s+have)\s+(?:any\s+)?(${TERM}\b(?:${SEPARATOR}${TERM}\b)*)`, "gi"),
    (_, list: string) => { excluded.push(list); return " "; },
  );
  const excludedText = excluded.join(" ");
  const excludedProps = token(PROPS).test(excludedText.replace(new RegExp(`\\b${HELD}\\b`, "gi"), ""));
  return {
    requested,
    excludedProps,
    excludedMoneyline: token(MONEYLINE).test(excludedText) || token(GAME_LINES).test(excludedText),
    excludedTotals: token(TOTAL).test(excludedText),
  };
}

/** Single policy for the pre-load gate, prop board, and research selection.
 * The opt-in legacy simulation path retains its previous constraint behavior.
 */
export function resolveCoachRequestMarketPolicy(
  ask: string | null | undefined,
  priorUserTexts: string[] = [],
  researchOnly = false,
) {
  const lockedSports = hardLockedSportsFromAsk(ask);
  const collegeOnly = lockedSports?.length === 1 && lockedSports[0] === "ncaaf";
  if (!researchOnly) {
    const constraint = parseCoachAskMarketConstraint(ask, priorUserTexts);
    const gameLinesOnly = constraint.gameLinesOnly && !constraint.propsOnly;
    return {
      constraint, researchCollege: false, gameLinesOnly,
      legacyCollegeBlock: ncaafGameLineAskIsP0Blocked({ gameLinesOnly, lockedSports }),
      researchHeldOnly: false, researchCollegeHeldOnly: false, heldMarketRequested: false, requireMix: false,
      allowNcaafPlayerProps: !gameLinesOnly && askAllowsNcaafPlayerProps(ask),
      moneylines: !constraint.propsOnly &&
        filterPicksByAskMarketConstraint([{ market: "Moneyline", game: "", pick: "", odds: 100 }], constraint).length > 0,
    };
  }

  const intent = researchIntent(ask);
  const { requested } = intent;
  const heldMarketRequested = token(HELD).test(requested);
  const period = PERIOD.test(requested);
  const namedMoneyline = token(MONEYLINE).test(requested);
  const namedGameLines = token(GAME_LINES).test(requested);
  // Remove game-market names before parsing named player-stat families.
  // Exclusions have already been removed, not reinterpreted as positive asks.
  const propText = requested.replace(new RegExp(`\\b(?:${HELD}|${MONEYLINE}|${GAME_LINES})\\b`, "gi"), " ");
  const parsed = parseCoachAskMarketConstraint(propText, priorUserTexts, { researchOnly: true });
  const namedProps = token(PROPS).test(propText) || parsed.propsOnly;
  const namedGameMarket = namedMoneyline || namedGameLines || heldMarketRequested;
  const explicitSupportedGameMarket = namedMoneyline || (namedGameLines && !heldMarketRequested);
  // Bare "no totals"/"no O/U" retains the existing game-only convention.
  // It does not override a positive props request or a moneyline exclusion.
  const defaultGameOnly = intent.excludedTotals && !intent.excludedMoneyline && !namedProps;
  const implicitMixed = !namedGameMarket && !parsed.propsOnly && /\bwith\s+(?:player\s+)?props?\b/i.test(propText);
  const moneylines = !period && !intent.excludedMoneyline &&
    (explicitSupportedGameMarket || (!namedGameMarket && (!namedProps || implicitMixed)));
  const includeProps = !period && !intent.excludedProps && !defaultGameOnly &&
    (namedProps || !namedGameMarket);
  const researchHeldOnly = !moneylines && !includeProps;
  const constraint = {
    ...parsed,
    propsOnly: includeProps && !moneylines,
    gameLinesOnly: !includeProps,
    // Research seats only h2h full-game lines; never let a game-total
    // exclusion accidentally discard over/under player props.
    excludeTotals: false,
    fullGameOnly: true,
    allowedMarketKeys: includeProps ? parsed.allowedMarketKeys : null,
  };
  return {
    constraint,
    researchCollege: collegeOnly,
    gameLinesOnly: !includeProps,
    legacyCollegeBlock: false,
    researchHeldOnly,
    researchCollegeHeldOnly: collegeOnly && researchHeldOnly,
    heldMarketRequested: heldMarketRequested || period,
    requireMix: moneylines && includeProps && explicitSupportedGameMarket && namedProps,
    allowNcaafPlayerProps: includeProps &&
      (collegeOnly || focalSportsFromText(ask).has("ncaaf") || askAllowsNcaafPlayerProps(ask)),
    moneylines,
  };
}

export const RESEARCH_MARKET_HELD_NOTE =
  "Spreads, totals, team props and period lines are held in research mode. Only verified full-game moneylines and eligible full-game player props can be evaluated.";
export const RESEARCH_COLLEGE_HELD_NOTE =
  "College football spreads, totals, team props and period lines are held in research mode. Only verified full-game moneylines and eligible full-game player props can be evaluated.";
export const RESEARCH_NO_ALLOWED_MARKETS_NOTE =
  "No supported research markets remain after applying your requested market restrictions.";
