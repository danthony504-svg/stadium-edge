import { askAllowsNcaafPlayerProps } from "../boardScanPropDelivery.ts";
import { filterPicksByAskMarketConstraint, parseCoachAskMarketConstraint } from "../coachAskMarketFilter.ts";
import { hardLockedSportsFromAsk } from "../coachAskSportScope.ts";
import { ncaafGameLineAskIsP0Blocked } from "../coachP0UnvalidatedTotals.ts";

/** Single policy for the pre-load gate, prop board, and research selection. */
export function resolveCoachRequestMarketPolicy(
  ask: string | null | undefined,
  priorUserTexts: string[] = [],
  researchOnly = false,
) {
  const lockedSports = hardLockedSportsFromAsk(ask);
  const collegeOnly = lockedSports?.length === 1 && lockedSports[0] === "ncaaf";
  const researchCollege = researchOnly && collegeOnly;
  const constraint = parseCoachAskMarketConstraint(ask, priorUserTexts, { researchOnly: !!researchCollege });
  // Recognize explicit unsupported requests, not a bare sport request or
  // an exclusion like "no totals". Never substitute full-game moneylines
  // for an explicitly requested period, spread, total or team-prop market.
  const requested = String(ask ?? "").replace(
    /\b(?:no|without|exclude)\s+(?:game\s+|team\s+)?(?:spreads?|totals?|handicaps?|money\s*lines?|ml)\b/gi, "",
  );
  const namesMoneyline = /\b(?:money\s*lines?|ml)\b/i.test(requested);
  const excludesMoneylines = /\b(?:no|without|exclude)\s+(?:money\s*lines?|ml)\b/i.test(String(ask ?? ""));
  const period = /\b(?:quarter|period|q[1-4]|[1-4]q|[12]h|h[12]|(?:first|second|1st|2nd)\s+half|half\s+(?:money\s*lines?|ml|spreads?|totals?|props?))\b/i.test(requested);
  const heldMarket = /\b(?:spreads?|totals?|handicaps?|team\s+props?|over\s*(?:\/|or)\s*under|o\s*\/\s*u)\b/i.test(requested);
  const researchCollegeHeldOnly = !!researchCollege && (
    period || (!constraint.propsOnly && heldMarket && !namesMoneyline && (constraint.gameLinesOnly || !/\b(?:player\s+props?|with\s+props?)\b/i.test(requested)))
  );
  const gameLinesOnly = constraint.gameLinesOnly && !constraint.propsOnly;
  return {
    constraint,
    researchCollege: !!researchCollege,
    gameLinesOnly,
    legacyCollegeBlock: !researchOnly && ncaafGameLineAskIsP0Blocked({ gameLinesOnly, lockedSports }),
    researchCollegeHeldOnly,
    allowNcaafPlayerProps: !gameLinesOnly && !researchCollegeHeldOnly &&
      (!!researchCollege || askAllowsNcaafPlayerProps(ask)),
    moneylines: !researchCollegeHeldOnly && !(researchCollege && excludesMoneylines) && !constraint.propsOnly &&
      filterPicksByAskMarketConstraint([{ market: "Moneyline", game: "", pick: "", odds: 100 }], constraint).length > 0,
  };
}

export const RESEARCH_COLLEGE_HELD_NOTE =
  "College football spreads, totals, team props and period lines are held in research mode. Only verified full-game moneylines and eligible full-game player props can be evaluated.";
