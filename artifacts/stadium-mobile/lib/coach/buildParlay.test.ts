import assert from "node:assert/strict";
import test from "node:test";

import { shouldSkipScannerPropExpand } from "./propPoolPolicy.ts";
import {
  coachAbsoluteBudgetMs,
  coachPropLoadFailsafeMs,
  createCoachSession,
  resetCoachAbsoluteClock,
} from "./session.ts";

test("skip scanner prop expand only when pool is already loaded", () => {
  assert.equal(shouldSkipScannerPropExpand(0), false);
  assert.equal(shouldSkipScannerPropExpand(39), false);
  assert.equal(shouldSkipScannerPropExpand(40), true);
  assert.equal(shouldSkipScannerPropExpand(400), true);
});

test("five- and six-leg builds share a 90-second deadline", () => {
  assert.equal(coachAbsoluteBudgetMs(5), 90_000);
  assert.equal(coachAbsoluteBudgetMs(6), 90_000);
});

test("prop-board load failsafe equals total request budget (no +15s extension)", () => {
  assert.equal(coachPropLoadFailsafeMs(6), 90_000);
  assert.equal(coachPropLoadFailsafeMs(6), coachAbsoluteBudgetMs(6));
  assert.equal(coachPropLoadFailsafeMs(8), coachAbsoluteBudgetMs(8));
});

test("resetCoachAbsoluteClock still restarts window but parlay must not call it", async () => {
  const session = createCoachSession(1, 6, 1_000);
  resetCoachAbsoluteClock(session, 50_000);
  assert.equal(session.startedAtMs, 50_000);
  assert.equal(session.absoluteTimer, null);
  assert.equal(session.outcome, "open");
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const coachSrc = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../app/(tabs)/coach.tsx"),
    "utf8",
  );
  assert.doesNotMatch(coachSrc, /resetCoachAbsoluteClock/);
  const buildSrc = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "buildParlay.ts"),
    "utf8",
  );
  assert.match(buildSrc, /coachRemainingBudgetMs/);
  assert.match(buildSrc, /deliveryCommitted:\s*false/);
});

/**
 * Preview staging reserves ~50% of a fixed-leg ticket for props. On a 5-leg
 * ask that is exactly 2 game lines — the screenshot failure mode when the
 * empty propPool never scored and the reserved preview latched as final.
 */
test("5-leg reserved prop slots leave exactly 2 game-line preview capacity", () => {
  const target = 5;
  const propSlots = Math.max(1, Math.round(target * 0.5));
  const nonPropCap = Math.max(0, target - propSlots);
  assert.equal(propSlots, 3);
  assert.equal(nonPropCap, 2);
});


test("7-leg reserved prop slots leave exactly 3 game-line preview capacity", () => {
  const target = 7;
  const propSlots = Math.max(1, Math.round(target * 0.5));
  const nonPropCap = Math.max(0, target - propSlots);
  assert.equal(propSlots, 4);
  assert.equal(nonPropCap, 3);
});

test("legacy P0 and explicit research-market holds precede loading; bare research NCAAF proceeds", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "buildParlay.ts"),
    "utf8",
  );
  const { resolveCoachRequestMarketPolicy } = await import("./researchCollegeRequest.ts");
  assert.match(src, /resolveCoachRequestMarketPolicy\(opts\.askText, opts\.priorUserTexts \?\? \[\], researchMode\)/);
  assert.match(src, /p0BlockedNcaafGameLineAskNote/);
  const gateAt = src.indexOf("if (requestPolicy.legacyCollegeBlock)");
  const researchHoldAt = src.indexOf("if (requestPolicy.researchCollegeHeldOnly)");
  const loadAt = src.indexOf("await loadScanInputs");
  assert.ok(gateAt > 0 && loadAt > gateAt, "legacy P0 gate must precede loadScanInputs");
  assert.ok(researchHoldAt > 0 && loadAt > researchHoldAt, "explicit research hold must precede loadScanInputs");
  const ask = "8 leg college football";
  assert.equal(resolveCoachRequestMarketPolicy(ask, [], false).legacyCollegeBlock, true);
  const research = resolveCoachRequestMarketPolicy(ask, [], true);
  assert.equal(research.legacyCollegeBlock, false);
  assert.equal(research.researchCollegeHeldOnly, false);
  assert.equal(research.allowNcaafPlayerProps, true);
  assert.equal(research.moneylines, true);
  assert.equal(resolveCoachRequestMarketPolicy("8 leg CFB spreads", [], true).researchCollegeHeldOnly, true);
  assert.match(src, /propBoardGamesForScope\(oddsGames, requestPolicy\)/);
  assert.match(src, /const collegeTeamPropPool = requestPolicy\.allowNcaafPlayerProps/);
  assert.match(src, /moneylines: requestPolicy\.moneylines/);
});

test("replay: 6 leg NCAAF P0 gate + note is ask-only and sub-second", async () => {
  const { performance } = await import("node:perf_hooks");
  const { parseCoachAskMarketConstraint } = await import(
    "../coachAskMarketFilter.ts"
  );
  const { hardLockedSportsFromAsk } = await import("../coachAskSportScope.ts");
  const {
    ncaafGameLineAskIsP0Blocked,
    p0BlockedNcaafGameLineAskNote,
    NCAAF_GAME_LINE_SIM_VALIDATED,
  } = await import("../coachP0UnvalidatedTotals.ts");
  const { sanitizeCoachUserNote } = await import("../sanitizeCoachUserNote.ts");
  const { resolveBuildLegTarget } = await import("./parseAsk.ts");

  assert.equal(NCAAF_GAME_LINE_SIM_VALIDATED, false);

  const ask = "6 leg NCAAF";
  const t0 = performance.now();
  const target = resolveBuildLegTarget(ask) ?? 6;
  const market = parseCoachAskMarketConstraint(ask);
  const gameLinesOnly = market.gameLinesOnly && !market.propsOnly;
  const lockedSports = hardLockedSportsFromAsk(ask);
  const blocked = ncaafGameLineAskIsP0Blocked({ gameLinesOnly, lockedSports });
  const note = sanitizeCoachUserNote(p0BlockedNcaafGameLineAskNote(target));
  const ms = performance.now() - t0;

  assert.equal(target, 6);
  assert.equal(gameLinesOnly, true);
  assert.deepEqual(lockedSports, ["ncaaf"]);
  assert.equal(blocked, true);
  assert.equal(
    note,
    "College football team picks are temporarily unavailable while validation is completed. No ticket was built.",
  );
  assert.doesNotMatch(note, /quality bar/i);
  assert.ok(ms < 500, `ask-only P0 path must be <500ms (got ${ms.toFixed(1)}ms)`);

  const propsAsk = parseCoachAskMarketConstraint(
    "7 leg college football player props",
  );
  assert.equal(
    ncaafGameLineAskIsP0Blocked({
      gameLinesOnly: propsAsk.gameLinesOnly && !propsAsk.propsOnly,
      lockedSports: hardLockedSportsFromAsk("7 leg college football player props"),
    }),
    false,
  );
});

test("props-only empty quality bar recovers via football skill board (yards/rec/sacks)", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "buildParlay.ts"),
    "utf8",
  );
  assert.match(src, /shouldRecoverPropsOnlyWithFootballSkillBoard/);
  assert.match(src, /filterPoolForFootballSkillRecovery/);
  assert.match(src, /filterPoolByFootballRecoverySports/);
  assert.match(src, /recoverySportScope/);
  assert.match(src, /resolveImmutableAskSportScope/);
  assert.match(src, /filterPoolByAllowedSports/);
  assert.match(src, /allowedSports:\s*askSportScope\.allowedSports/);
  // Props-only shortfall sport wording prefers belt / failDiag over ask text.
  assert.match(src, /propsOnlySportLabelFromAsk\(opts\.askText,\s*\{/);
  assert.match(src, /failDiagSports:\s*propsFailDiag\?\.sports/);
  assert.match(src, /footballSkillRecoveryNote/);
  assert.match(src, /yards \/ receptions \/ sacks/);
  // Terminal empty/short copy must follow preferPropsOnlyFailDiag / failDiag —
  // not softPreferred ODDS_GATE overwriting skill-board CONFIDENCE_GATE, and
  // not thin-slate merely because staged < target.
  assert.match(src, /preferPropsOnlyFailDiag/);
  assert.match(src, /propsOnlyTerminalEmptyNote/);
  assert.match(src, /reconcileCoachTerminalNote/);
  assert.match(src, /picks\.length < target && propsFailDiag/);
  assert.doesNotMatch(
    src,
    /propsFailDiag = softPreferred\.failDiag/,
  );
});

test("HR stays on full-board path; both exits share resolveCoachParlayShortfallLead", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "buildParlay.ts"),
    "utf8",
  );
  // Selection routing unchanged — HR must not enter props-only builder.
  assert.match(src, /propsOnly &&\s*\n\s*!hrBoardAsk &&/);
  assert.match(src, /exhaustPropBoard:\s*hrBoardAsk/);
  // Copy routing: both exits use the shared locked/generic shortfall resolver.
  const resolveHits = src.match(/resolveCoachParlayShortfallLead/g) ?? [];
  assert.ok(
    resolveHits.length >= 2,
    `expected ≥2 resolveCoachParlayShortfallLead calls, got ${resolveHits.length}`,
  );
  assert.match(src, /lockedMarketAnalyzedFromBoardDiagnostics/);
  assert.doesNotMatch(src, /buildFixedLegCountShortfallLead/);
});

test("Coach's actual builder must preserve free 2-leg target, never force a 3-leg scan", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "buildParlay.ts"), "utf8");
  assert.match(src, /const target = Math\.max\(1, Math\.min\(opts\.requestedLegs \|\| 6, 15\)\)/);
  assert.doesNotMatch(src, /Math\.max\(3, Math\.min\(opts\.requestedLegs/);
});
