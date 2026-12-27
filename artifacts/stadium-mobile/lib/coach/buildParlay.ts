import { aiResearchRankingEnabled } from "./aiResearchContext.ts";
import { aiResearchRankingEvents } from "./aiResearchRanking.ts";
import { createCoachPropFunnel, type CoachPropFunnel, type CoachPropFunnelRecorder } from "../coachPropFunnel.ts";
import { researchTimeoutDetails } from "./researchTimeout.ts";
import { resolveCoachRequestMarketPolicy, RESEARCH_COLLEGE_HELD_NOTE, RESEARCH_MARKET_HELD_NOTE, RESEARCH_NO_ALLOWED_MARKETS_NOTE } from "./researchCollegeRequest.ts";
import { researchEventBindings, verifiedResearchPropBinding } from "./researchBindings.ts";
import { coachResearchOnlyEnabled, RESEARCH_RANKING_NOTICE, selectResearchTicket } from "./researchOnly.ts";
import { countLoadedPregameGames, describeShortfall } from "../coachShortfallReason.ts";
import { createExactPropPoolLookup } from "../propPoolIdentity.ts";
import { coachQuoteMaxAgeMinutes, coachQuoteRejection } from "./quoteFreshness.ts";
import { JIT_MIN_REMAINING_MS, jitPickKey, jitRefreshEnabled, refreshQualifiedQuotes, type JitQuoteMap } from "./jitQuoteRefresh.ts";
import { createCoachWorkPhases, type CoachWorkPhases } from "./coachWorkPhases.ts";
import { summarizeCoachGameLineDecisions } from "../coachGameLineProgress.ts";
import { propBoardPauseMessage, type CoachPropBoardHealth } from "../coachPropBoardHealth.ts";
import { recordCoachTimingBoard, type CoachTimingBoard } from "../coachTimingBoardStore.ts";
import { capCoachMoneylineGrade, capCoachPropGrade, coachLineHoldReason, coachTimeBudgetNote, coachTotalIsUncalibrated } from "../coachSpreadPolicy.ts";
import { confirmedSingleGameAsk } from "../coachConfirmedSingleGame.ts";
import { createCandidateTracking, trackCandidateAudit } from "../coachCandidateTracking.ts";
import { beginCoachCandidateUpload, reportCoachCandidates } from "../coachCandidateReporter.ts";
import { pendingPropPreview } from "../coachPendingPropPreview.ts";
import { CoachWorkTimeout, isCoachDeadlineAbort, runCoachBounded } from "../coachAbortable.ts";
import { satisfiesExplicitGamePropMix } from "../slate.ts";
import {resolveCoachFollowupAsk} from "../coachFollowupScope.ts";
import { collectCoachContext, coachContextBudgetMs } from "../coachContextBudget.ts";
import { beginCoachPropAuditForeground, createCoachPropAudit, propAuditKey, type CoachPropAudit } from "../coachPropAudit.ts";
import { persistCoachPropAudit } from "../coachPropAuditStore.ts";
import { parsedPickFromPoolEntry } from "../propSelection.ts";
import { pickOpeningCoachGames, runCoachOpeningPass } from "../coachOpeningPass.ts";
import { isAutomaticFreeCoachAsk, canCompleteAutomaticSmallTicket } from "../coachSmallTicketCompletion.ts";
import { preparedEnvironmentForGames, filterPreparedDeliveryPicks } from "@/lib/preparedGameContext";
import { coachContextWarmer } from "@/lib/coachContextWarmup";
import { filterUngroundedCoachPropPool } from "@/lib/coachPreSimGrounding";
/**
 * Greenfield parlay build — board scan only, hard wall-clock, no delivery limbo.
 *
 * Must load the full posted prop board (mains + alts) BEFORE scoring. An empty
 * propPool was the "2 game totals for a 5-leg" bug: game lines finished first,
 * absolute budget latched, props never scored.
 */

import type { ParsedPick } from "@/components/PickCard";
import {
  fetchBoardMatchupHistory,
  fetchFullBoardPropPool,
  getGames,
  getLiveOdds,
  getCoachOdds,
  getCoachAiResearchRanking,
  type EspnGame,
  type MatchupHistoryEntry,
  type OddsGame,
  type PropPoolEntry,
  type RealOddsEntry,
} from "@/lib/api";
import { discoverAllPostedGameLines } from "@/lib/postedMarketDiscovery";
import {
  tryReachFullBoardScan,
  type FullBoardScanResult,
} from "@/lib/boardMarketScanner";
import {
  buildFinalCoachParlayNote,
  buildFixedLegPropsPendingShortfallLead,
  selectFinalCoachParlayPicks,
  askRequiresFootballPropMix,
  askAllowsNcaafPlayerProps,
  askAllowsCollegeTeamMarketStacks,
  filterNcaafPlayerPropsUnlessAsked,
  propsOnlySportLabelFromAsk,
  finalizeFootballPropMixPicks,
  finalizeGeneralPropMixPicks,
} from "@/lib/boardScanPropDelivery";
import {
  askWantsAllNewPicks,
  recentParlayVarietyContext,
  rememberParlayBuild,
} from "@/lib/parlayVarietyMemory";
import { dedupePicksByMarketLadder } from "@/lib/marketLadderKey";
import { shouldBuildFootballPropsOnlyTicket } from "@/lib/coachFootballPropsOnly";
import { buildFootballPropsOnlyTicket } from "@/lib/coachFootballPropsOnlyTicket";
import { isRareCountPropMarket } from "@/lib/rareCountPropModel";
import { rareMultiCountLotteryPathOpen } from "@/lib/rareMultiCountCoachGate";
import { detectCoachTicketStyle } from "@/lib/coachTicketQualityTiers";
import { buildGameTeamIdMap } from "@/lib/coachGameMonteCarlo";
import {
  armDeadlineAbort,
  coachPastRequestDeadline,
  coachPhaseBudgetMs,
  coachRemainingBudgetMs,
  coachTimeoutRootCause,
  coachTotalRequestBudgetMs,
  createCoachRequestTiming,
  finalizeCoachRequestTiming,
  markCoachPhase,
  markCoachPending,
  type CoachRequestTiming,
} from "@/lib/coach/coachRequestDeadline";
import { shouldSkipScannerPropExpand, propBoardGamesForScope } from "@/lib/coach/propPoolPolicy";
import { prioritySportsForAsk } from "@/lib/chatContextPriority";
import { classifySportCategoryFromAsk } from "@/lib/coachReliabilityClassify";
import { reportCoachRequestStart, reportCoachScanReliability } from "@/lib/coachReliabilityReporter";
import {
  createCoachPerfCounters,
  resolveCoachClientUpdateId,
} from "@/lib/coachPerfDiagnostics";
import { applyDeliveryGroundingGate } from "@/lib/coachDeliveryGrounding";
import { revalidateCoachTerminalDeliveryPicks } from "@/lib/coachTicketHold";
import {
  BLOCKED_UNVALIDATED_MARKET_REASON,
  p0BlockedNcaafGameLineAskNote,
  P0_UNVALIDATED_NCAAF_GAME_LINE_REASON,
} from "@/lib/coachP0UnvalidatedTotals";
import {
  RESEARCH_NOT_VALIDATED_LABEL,
  runWithResearchTesterUnlockAsync,
} from "@/lib/researchTesterSession";
import {
  slateAwarePrioritySports,
  sportsPresentOnSlate,
} from "@/lib/coachPrioritySports";
import { coachBoardSportsForAsk } from "@/lib/coachPropBoardCoverage";
import {
  coachAskTeamMissNote,
  coachAskTeamScope,
  coachAskTeamShortfallNote,
  buildCoachTeamGameScopeDiagnostics,
  excludedTeamScopesFromText,
  filterOddsGamesForCoachAskTeams,
  filterPicksForCoachAskTeams,
  resolveExcludedTeamIdsFromGames,
  type CoachAskExcludedTeam,
  type CoachTeamGameScopeDiagnostics,
} from "@/lib/coachAskTeamScope";
import { DEFAULT_SPORTS } from "@/lib/sports";
import {
  filterBettableOddsGames,
  filterOddsForSlateDay,
  filterOddsGamesForSlateDay,
  filterPicksForSlateDay,
  slateDayFromThread,
  type SlateDay,
} from "@/lib/slate";
import { sanitizeCoachUserNote } from "@/lib/sanitizeCoachUserNote";
import { summarizeCoachBoard, emptyCoachBoardReason, type CoachBoardAvailability } from "@/lib/coachBoardAvailability";
import {
  filterPicksByAskMarketConstraint,
  filterPropPoolByAskMarkets,
  parseCoachAskMarketConstraint,
} from "@/lib/coachAskMarketFilter";
import {
  filterPoolByFootballRecoverySports,
  filterPoolForFootballSkillRecovery,
  footballSkillRecoveryNote,
  shouldRecoverPropsOnlyWithFootballSkillBoard,
} from "@/lib/coachFootballPropsOnlyRecovery";
import {
  filterPicksByAllowedSports,
  filterPoolByAllowedSports,
  resolveImmutableAskSportScope,
} from "@/lib/coachAskSportScope";
import {
  preferPropsOnlyFailDiag,
  propsOnlyTerminalEmptyNote,
  reconcileCoachTerminalNote,
} from "@/lib/coachPropsOnlyFailReason";
import { COACH_SIM_MIN_CONFIDENCE } from "@/lib/gameSimQualityGates";
import {
  lockedMarketLabelForAsk,
  lockedMarketQualityShortfallNote,
  lockedMarketAnalyzedFromBoardDiagnostics,
  resolveCoachParlayShortfallLead,
} from "@/lib/lockedMarketQualityShortfall";
import {
  enforceMlLeanOnPicks,
  mlLeanEnforcementNote,
} from "@/lib/mlLeanEnforcement";
import { evaluateCoachQualification } from "@/lib/coach/qualifyCoachCandidate";
import { p0UnvalidatedSimDecision } from "@/lib/coachP0UnvalidatedTotals";
import { shouldActivateSingleEventSeating, singleEventCapsForTarget } from "@/lib/singleEventSeating";
import { topUpAfterMlLean } from "@/lib/postLeanFinalFill";
import { marketFamily } from "@/components/PickCard";
import { coachPropsAskGameLineMismatchNote } from "@/lib/coach/parseAsk";
import { legsPerGameCapForAsk, maxLegsPerGame, maxPropsPerGame } from "@/lib/parlayCorrelationScore";
import { filterHrScorerPoolEntries, isBatterHomeRunMarket } from "@/lib/coachHrRank";
import { loadMlbScanContext } from "@/lib/mlbScanContext";
import { loadFootballScanContext } from "@/lib/footballScanContext";
import {
  attachMatchupInjuries,
  loadBoardInjuries,
  prefetchPropPlayerHistory,
} from "@/lib/coachBoardContext";
import { loadFootballOppRushDefense } from "@/lib/footballOppDefenseContext";


export type CoachParlayBuildResult = {
  researchThinEvidenceCount?: number;
  propFunnel?: CoachPropFunnel;
  failureReason?: import("../coachScanFailureReason.ts").CoachScanFailureReason;
  picks: ParsedPick[];
  note: string;
  deliveryStatus?: string;
  heldLines?: { spreads: string[]; totals: string[] };
  scan: FullBoardScanResult | null;
  timedOut: boolean;
  propPoolSize: number;
  /** Team-scoped ask funnel diagnostics ("4 leg Troy"). */
  teamGameScopeDiagnostics?: CoachTeamGameScopeDiagnostics | null;
  /** Props-only empty/short diagnosis — logs / reliability; never chat copy. */
  failDiag?: import("@/lib/coachPropsOnlyFailReason").PropsOnlyFailDiag;
  /** Shared greenfield id for assembly + UI delivery-commit telemetry. */
  reliabilityRequestId?: string;
  /** Monotonic request timing (observe-only). */
  timing?: CoachRequestTiming;
  /** Observe-only funnel/perf counters for delivery-commit telemetry. */
  perf?: ReturnType<typeof createCoachPerfCounters>;
};

export { shouldSkipScannerPropExpand } from "./propPoolPolicy";

function realOddsFromOddsGames(oddsGames: OddsGame[]): RealOddsEntry[] {
  // Use the same humanized market titles + pick strings as the full eval ladder
  // ("Q2 Spread", "Jayhawks -7.5") — never raw Odds API keys like "spreads_q2"
  // (phone badges were showing SPREADS / SPREADS_Q2).
  const out: RealOddsEntry[] = [];
  for (const g of oddsGames) {
    out.push(...discoverAllPostedGameLines(g));
  }
  return out;
}

function countPropLike(picks: ParsedPick[]): number {
  return picks.filter((p) => !!p.isProp).length;
}

type CoachSlateSnapshot = { espnGames: EspnGame[]; odds: OddsGame[] };
type CoachSlateReuse = { snapshot?: CoachSlateSnapshot };

export async function loadScanInputs(
  signal: AbortSignal,
  requestedLegs: number,
  askText: string | null | undefined,
  onStatus?: (status: string) => void,
  priorUserTexts: string[] = [],
  openingPass = false,
  slateReuse?: CoachSlateReuse,
  onPartialBoard?: (board: CoachTimingBoard) => void,
  onPropBoardHealth?: (health: CoachPropBoardHealth) => void,
  workPhases?: CoachWorkPhases,
  requestId?: string,
): Promise<{
  espnGames: EspnGame[];
  oddsGames: OddsGame[];
  propPool: PropPoolEntry[];
  rawPropPool: PropPoolEntry[];
  realOdds: RealOddsEntry[];
  liveOdds: RealOddsEntry[];
  sports: string[];
  prioritySports: readonly string[];
  teamScope: ReturnType<typeof coachAskTeamScope>;
  excludedTeams: CoachAskExcludedTeam[];
  slateDay: SlateDay;
  /** Games loaded for the board before franchise filter (same sports). */
  oddsGamesBeforeTeamFilter: OddsGame[];
  boardAvailability: CoachBoardAvailability;
  propFunnelRecorder: CoachPropFunnelRecorder;
  propBoardHealth?: CoachPropBoardHealth;
}> {
  if (signal.aborted) {
    const error = new Error("coach_board_load_cancelled");
    error.name = "AbortError";
    throw error;
  }
  // Named league(s) scope the board (CFB stays CFB). Generic asks union every
  // player-prop league (incl. ncaab) so mains+alts across sports enter the pool.
  const sports = coachBoardSportsForAsk(askText, requestedLegs, DEFAULT_SPORTS);
  const askPrioritySports = prioritySportsForAsk(askText);
  onStatus?.(
    sports.length === 1
      ? `Loading ${sports[0]!.toUpperCase()} board…`
      : "Loading tonight's board…",
  );
  // Live enrichment must not serialize the start of the full prop-board load.
  const measureOdds = <T,>(work: () => Promise<T>) => workPhases ? workPhases.measureAsync("oddsFetchMs", work) : work();
  const liveFeedPromise = openingPass ? Promise.resolve({ odds: [] as RealOddsEntry[] }) : measureOdds(() => getLiveOdds(sports, signal)).catch(() => ({ games: [], odds: [] as RealOddsEntry[] }));
  let unavailableOddsCacheSports = 0;
  // One result per sport so a failed or empty fetch can be retried once.
  const loadCoachOdds = async (list: readonly string[]): Promise<Array<{ sport: string; rows: OddsGame[]; failed: boolean }>> =>
    Promise.all(list.map(async (s) => {
      try {
        return { sport: s, rows: await getCoachOdds(s, signal, requestId), failed: false };
      } catch (error: unknown) {
        if (error instanceof Error && error.message === "HTTP 409") unavailableOddsCacheSports++;
        return { sport: s, rows: [] as OddsGame[], failed: true };
      }
    }));
  let failedOddsSports = 0;
  const [espnGamesRaw, receivedOdds] = slateReuse?.snapshot
    ? [slateReuse.snapshot.espnGames, slateReuse.snapshot.odds]
    : await Promise.all([
    Promise.all(sports.map((s) => getGames(s, signal).catch(() => [] as EspnGame[]))).then((rows) =>
      rows.flat(),
    ),
    measureOdds(async () => {
      let results = await loadCoachOdds(sports);
      // A dropped request or an empty board across every sport is retried once
      // before the ask is answered, so a transient load failure is not reported
      // as "no usable odds".
      const retryList = results.every((r) => r.rows.length === 0)
        ? sports
        : results.filter((r) => r.failed).map((r) => r.sport);
      if (retryList.length > 0 && !signal.aborted) {
        unavailableOddsCacheSports = 0;
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (!signal.aborted) {
          const retried = new Map((await loadCoachOdds(retryList)).map((r) => [r.sport, r]));
          results = results.map((r) => retried.get(r.sport) ?? r);
        }
      }
      failedOddsSports = results.filter((r) => r.failed).length;
      return results.flatMap((r) => r.rows);
    }),
  ]);
  if (openingPass && slateReuse && !signal.aborted && failedOddsSports === 0 && espnGamesRaw.length > 0) {
    slateReuse.snapshot = { espnGames: espnGamesRaw, odds: receivedOdds };
  }
  const boardAvailability = summarizeCoachBoard(receivedOdds, failedOddsSports, sports.length);
  if (unavailableOddsCacheSports > 0) boardAvailability.unavailableOddsCacheSports = unavailableOddsCacheSports;
  const oddsRaw = filterBettableOddsGames(receivedOdds);

  // "6 leg Saints" / "4 leg Troy" → keep only that franchise's matchup.
  // "6 leg NHL not the ducks" → drop the entire excluded matchup (both clubs).
  // Sport scoping alone still allowed other NFL games to fill a team ask.
  const teamScope = coachAskTeamScope(askText);
  let excludedTeams = excludedTeamScopesFromText(askText);
  excludedTeams = resolveExcludedTeamIdsFromGames(excludedTeams, espnGamesRaw);
  const oddsGamesBeforeTeamFilter = oddsRaw;
  let oddsGames = filterOddsGamesForCoachAskTeams(oddsRaw, teamScope, excludedTeams);
  let espnGames = filterOddsGamesForCoachAskTeams(espnGamesRaw, teamScope, excludedTeams);

  // "7 leg for today" / "tonight" / "tomorrow" — restrict the board BEFORE props
  // and game lines are discovered so recovery/top-up cannot reintroduce other days.
  // Generic asks ("9 leg") use the normal 48h bettable window, as documented in
  // lib/slate.ts. Narrowing them to the local calendar day emptied the board in
  // the evening, when only live or finished games remain today. Explicit
  // today / tonight / tomorrow asks still narrow the slate here.
  const requestedSlateDay = slateDayFromThread(askText ?? "", priorUserTexts);
  const slateDay = requestedSlateDay;
  oddsGames = oddsGames.filter(game => filterOddsGamesForSlateDay([game], slateDay).length > 0);
  espnGames = espnGames.filter(game => filterOddsForSlateDay([game], slateDay).length > 0);

  // Generic asks: prioritize leagues that actually have upcoming events + odds
  // (NHL/WNBA/tennis on a thin tonight slate — not empty NFL/NCAAF inject).
  const prioritySports = slateAwarePrioritySports(
    askPrioritySports,
    sportsPresentOnSlate(oddsGames),
  );

  if (openingPass) {
    const slate = pickOpeningCoachGames(oddsGames, espnGames);
    oddsGames = slate.oddsGames;
    espnGames = slate.espnGames;
  } else {
    onStatus?.("Loading player props and alt lines across the board…");
  }
  const realOdds = realOddsFromOddsGames(oddsGames);
  onPartialBoard?.({ espnGames, oddsGames, realOdds, sports, prioritySports, slateDay });
  const requestPolicy = resolveCoachRequestMarketPolicy(askText, priorUserTexts, coachResearchOnlyEnabled());
  const constraint = requestPolicy.constraint;
  const propOddsGames = propBoardGamesForScope(oddsGames, requestPolicy);
  const propFunnelRecorder = createCoachPropFunnel();
  let propBoardHealth: CoachPropBoardHealth | undefined;
  const observePropHealth = (health: CoachPropBoardHealth) => { propBoardHealth = health; onPropBoardHealth?.(health); };
  let propPool = await measureOdds(() => fetchFullBoardPropPool(propOddsGames, espnGames, [], signal, observePropHealth, constraint.allowedMarketKeys, requestId, propFunnelRecorder)).catch(
    () => [] as PropPoolEntry[],
  );
  const liveFeed = await liveFeedPromise;
  const rawPropPool = propPool;
  // Belt: drop any row whose kickoff slipped outside the requested local day.
  propPool = propPool.filter(row => filterOddsForSlateDay([row], slateDay).length > 0);
  // Exclusions already removed games before prop fetch; belt-and-suspenders on
  // pool rows so a stale basePool cannot reintroduce an excluded matchup.
  propPool = filterPicksForCoachAskTeams(propPool, teamScope, excludedTeams);

  const liveOdds = filterPicksForCoachAskTeams(
    filterOddsForSlateDay(liveFeed.odds ?? [], requestedSlateDay),
    teamScope,
    excludedTeams,
  );

  return {
    espnGames,
    oddsGames,
    propPool,
    rawPropPool,
    realOdds,
    liveOdds,
    sports,
    prioritySports,
    teamScope,
    excludedTeams,
    slateDay: requestedSlateDay,
    oddsGamesBeforeTeamFilter,
    boardAvailability,
    propFunnelRecorder,
    propBoardHealth,
  };
}

function recordFilteredSeats(before: ParsedPick[], after: ParsedPick[], audit: CoachPropAudit | undefined, reason: string) {
  if (audit && before.length !== after.length) {
    const kept = new Set(after);
    for (const pick of before) if (!kept.has(pick)) {
      audit.observe(pick, "delivery_blocked", reason, { finalGate: "ticket_constraint" });
    }
  }
  return after;
}

async function buildCoachParlayImpl(opts: {
  propAudit?: CoachPropAudit;
  /** Short opening pass for the automatic free ticket; no prop or live-board fanout. */
  openingPass?: boolean;
  slateReuse?: CoachSlateReuse;
  requestedLegs: number;
  /** User ask — scopes sports (college football) and priority inject. */
  askText?: string | null;
  /** Prior user turns — inherit props-only like tonight/tomorrow slate. */
  priorUserTexts?: string[];
  signal: AbortSignal;
  onStatus?: (status: string) => void;
  onPartialPicks?: (picks: ParsedPick[], deliveryStatus?: string) => void;
  onCutoffCandidates?: (picks: ParsedPick[]) => void;
  onPropScanProgress?: (progress: import("../boardMarketScanner.ts").CoachPropScanProgress) => void;
  /**
   * Fires after prop/alt board + context load. UI must NOT reset the absolute
   * clock here — the monotonic deadline already includes load time.
   */
  onPropBoardHealth?: (health: CoachPropBoardHealth) => void;
  onBoardSnapshot?: (board: CoachTimingBoard, complete: boolean) => void;
  onTimingState?: (timing: CoachRequestTiming) => void;
  onUnboundGames?: (names: readonly string[]) => void;
  workPhases?: CoachWorkPhases;
  onGameLineBoard?: (eligible: number, held: number, capped: number) => void;
  onGameLineEvaluated?: (pick: ParsedPick, reason: string) => void;
  onGameLinesChecked?: (count: number) => void;
  onCheckLine?: (pick: ParsedPick) => void;
  onResolvedAsk?: (askText: string) => void;
  onReadyToScan?: (info: { propPoolSize: number }) => void;
  /** Shared request start (UI beginCoachSession). Defaults to now. */
  requestStartedAtMs?: number;
  /** Shared greenfield id for delivery-commit correlation. */
  reliabilityRequestId?: string;
  /**
   * Server-verified researchTesterAccess only. Opens NCAAF research sims
   * while NCAAF_GAME_LINE_SIM_VALIDATED stays false for subscribers.
   */
  researchTesterUnlocked?: boolean;
}): Promise<CoachParlayBuildResult> {
  const researchMode = coachResearchOnlyEnabled();
  const target = Math.max(1, Math.min(opts.requestedLegs || 6, 15));
  const budgetMs = coachTotalRequestBudgetMs(target);
  // Monotonic deadline from request start — load counts against this window.
  const requestStartedAtMs = opts.requestStartedAtMs ?? Date.now();
  const timing = createCoachRequestTiming({ requestStartedAtMs, budgetMs });
  opts.onTimingState?.(timing);
  let deliveryTerminalized = false;
  // A probe is not a separate user request. Its shortfall must not count as a freeze.
  const reportPassReliability: typeof reportCoachScanReliability = opts.openingPass || researchMode
    ? () => {}
    : reportCoachScanReliability;

  // Observe-only reliability markers — created before the P0 early exit /
  // loadScanInputs so the blocked path can emit without slate sims.
  const coachRelStarted = requestStartedAtMs;
  const coachRelRequestId =
    (opts.reliabilityRequestId && String(opts.reliabilityRequestId).trim()) ||
    `greenfield-${Date.now()}`;
  const coachRelSport = classifySportCategoryFromAsk(opts.askText ?? "");

  const perf = createCoachPerfCounters({
    requestedSport: coachRelSport || null,
  });
  const reportTimingFields = () => {
    finalizeCoachRequestTiming(timing);
    const rc = coachTimeoutRootCause(timing);
    return {
      ...opts.workPhases?.snapshot(),
      loadMs: timing.loadMs,
      // enrichmentMs = context Promise.all wall (not a sum of parallel legs).
      enrichmentMs: timing.contextMs,
      scanMs: timing.scanMs,
      finalizationMs: timing.finalizationMs,
      propSimMs: perf.propSimMs,
      gameSimMs: perf.gameSimMs,
      qualificationMs: perf.qualificationMs,
      totalMs: timing.totalMs,
      lastCompletedPhase: timing.lastCompletedPhase,
      pendingOperation: timing.pendingOperation,
      timeoutReason: timing.timeoutReason,
      rootCause: rc?.rootCause ?? undefined,
      rootCauseGrade: rc?.rootCauseGrade ?? undefined,
      durationMs: timing.totalMs ?? Date.now() - coachRelStarted,
      requestedSport: perf.requestedSport ?? coachRelSport,
      effectiveSports: perf.effectiveSports,
      candidatesPoolBefore: perf.candidatesPoolBefore,
      candidatesPoolAfter: perf.candidatesPoolAfter,
      candidatesSelected: perf.candidatesSelected,
      deepSimRequested: perf.deepSimRequested,
      deepSimCompleted: perf.deepSimCompleted,
      qualifiedCount: perf.qualifiedCount,
      updateId: resolveCoachClientUpdateId(),
    };
  };

  // Research uses posted evidence, never the retired simulated college line gate.
  // Explicit unsupported market asks still receive an honest hold, before I/O.
  {
    const requestPolicy = resolveCoachRequestMarketPolicy(opts.askText, opts.priorUserTexts ?? [], researchMode);
    if (requestPolicy.researchHeldOnly) {
      markCoachPhase(timing, "terminal");
      return { picks: [], note: requestPolicy.heldMarketRequested
        ? (requestPolicy.researchCollege ? RESEARCH_COLLEGE_HELD_NOTE : RESEARCH_MARKET_HELD_NOTE)
        : RESEARCH_NO_ALLOWED_MARKETS_NOTE, scan: null, timedOut: false,
        propPoolSize: 0, reliabilityRequestId: coachRelRequestId, timing, perf };
    }
    if (requestPolicy.legacyCollegeBlock) {
      opts.onStatus?.("College game lines blocked (unvalidated simulation)…");
      const note = sanitizeCoachUserNote(p0BlockedNcaafGameLineAskNote(target));
      markCoachPhase(timing, "terminal");
      reportPassReliability({
        requestId: coachRelRequestId,
        sportCategory: coachRelSport || "ncaaf",
        requestedLegCount: target,
        returnedLegCount: 0,
        realOddsAvailable: null,
        picks: [],
        deliveryCommitted: false,
        // Digest-visible policy block — not a scan/qualification/fulfillment miss.
        eventType: "parlay_zero_results",
        failureReason: BLOCKED_UNVALIDATED_MARKET_REASON,
        ...reportTimingFields(),
        rootCause: P0_UNVALIDATED_NCAAF_GAME_LINE_REASON,
      });
      return {
        picks: [],
        note,
        scan: null,
        timedOut: false,
        propPoolSize: 0,
        reliabilityRequestId: coachRelRequestId,
        timing,
        perf,
      };
    }
  }

  markCoachPending(timing, "load");
  const loadStarted = Date.now();
  const loadArm = armDeadlineAbort({
    parent: opts.signal,
    remainingMs: coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
  });
  let inputs: Awaited<ReturnType<typeof loadScanInputs>>;
  try {
    inputs = await loadScanInputs(
      loadArm.signal,
      target,
      opts.askText,
      opts.onStatus,
      opts.priorUserTexts ?? [],
      opts.openingPass,
      opts.slateReuse,
      board => opts.onBoardSnapshot?.(board, false),
      opts.onPropBoardHealth,
      opts.workPhases,
      opts.reliabilityRequestId,
    );
    opts.onBoardSnapshot?.(inputs, !loadArm.signal.aborted);
  } catch (error) {
    if (isCoachDeadlineAbort(error, loadArm.signal, opts.signal)) {
      timing.timedOut = true;
      timing.timeoutReason = "load_deadline";
      throw new CoachWorkTimeout();
    }
    throw error;
  } finally {
    loadArm.dispose();
  }
  markCoachPhase(timing, "load", Date.now() - loadStarted);

  if (opts.signal.aborted || loadArm.signal.aborted) {
    const timedOut =
      !opts.signal.aborted &&
      coachPastRequestDeadline(requestStartedAtMs, budgetMs);
    if (timedOut) {
      timing.timedOut = true;
      timing.timeoutReason = "load_deadline";
    }
    deliveryTerminalized = true;
    reportPassReliability({
      requestId: coachRelRequestId,
      sportCategory: coachRelSport,
      requestedLegCount: target,
      returnedLegCount: 0,
      realOddsAvailable: null,
      picks: [],
      timedOut,
      cancelled: opts.signal.aborted && !timedOut,
      deliveryCommitted: false,
      ...reportTimingFields(),
    });
    return {
      picks: [],
      note: timedOut
        ? "Hit the delivery budget while loading the board — composer unlocked."
        : "",
      scan: null,
      timedOut,
      propPoolSize: 0,
      reliabilityRequestId: coachRelRequestId,
      timing,
      perf,
    };
  }

  if (researchMode && inputs.oddsGames.length === 0) {
    const failureReason = emptyCoachBoardReason(inputs.boardAvailability);
    if (failureReason) {
      inputs.propFunnelRecorder.eligible([]);
      const propFunnel = inputs.propFunnelRecorder.snapshot();
      return { picks: [], scan: null, timedOut: false, propPoolSize: 0, propFunnel, failureReason,
        note: `Research only. ${RESEARCH_RANKING_NOTICE}\n\nReturned 0 of ${target} requested legs.\n${describeShortfall({ requested: target, delivered: 0, includeProps: false,
          researchReasons: [failureReason.code === "ODDS_BOARD_LOAD_FAILED"
            ? "The odds board could not be loaded. Please retry."
            : "The loaded games have already started or are outside the next 48 hours."] })}`,
        reliabilityRequestId: coachRelRequestId, timing, perf };
    }
  }

  const resolvedAsk = (target < 3 || shouldActivateSingleEventSeating(opts.askText)) ? opts.askText ?? "" : confirmedSingleGameAsk({
    askText: opts.askText ?? "", sports: inputs.sports,
    maxGames: parseCoachAskMarketConstraint(opts.askText).maxGames,
    oddsGames: inputs.oddsGames, scheduleGames: inputs.espnGames,
  });
  if (resolvedAsk !== opts.askText) {
    opts = { ...opts, askText: resolvedAsk };
    opts.onResolvedAsk?.(resolvedAsk);
  }

  // Yards asks ("rushing and passing yards") → props-only + market allowlist.
  // Does not change hold/delivery — only which markets enter the scan pool.
  const requestPolicy = resolveCoachRequestMarketPolicy(opts.askText, opts.priorUserTexts ?? [], researchMode);
  const marketConstraint = requestPolicy.constraint;
  const scanPropPool = filterPropPoolByAskMarkets(
    inputs.propPool,
    marketConstraint.allowedMarketKeys,
    marketConstraint,
  );
  const propsOnly = marketConstraint.propsOnly;
  const gameLinesOnly = marketConstraint.gameLinesOnly && !propsOnly;
  const excludeTotals = marketConstraint.excludeTotals && !propsOnly;
  // Drop Over/Under totals from the odds board when the book/user has no O/U.
  const scanRealOdds = excludeTotals
    ? inputs.realOdds.filter((r) => marketFamily(r.market) !== "total")
    : inputs.realOdds;
  const scanLiveOdds = excludeTotals
    ? inputs.liveOdds.filter((r) => marketFamily(r.market) !== "total")
    : inputs.liveOdds;
  const postedGameLines = [...scanRealOdds, ...scanLiveOdds];
  if (!researchMode && gameLinesOnly && postedGameLines.length > 0 &&
      postedGameLines.every(line => coachLineHoldReason(line) === "check_line")) {
    return {
      picks: [], note: "No eligible game lines are posted for this request.",
      scan: null, timedOut: false, propPoolSize: 0,
      reliabilityRequestId: coachRelRequestId, timing, perf,
    };
  }
  // "10 leg nfl" — not props-only, but props must be scored first and seats reserved.
  const requirePropMix =
    !propsOnly &&
    !gameLinesOnly &&
    askRequiresFootballPropMix(opts.askText);
  const terminalSeatCaps = shouldActivateSingleEventSeating(opts.askText) ? singleEventCapsForTarget(target) : null;
  const collegeTeamMarketStacks = askAllowsCollegeTeamMarketStacks(opts.askText);
  const legsPerGameCap = legsPerGameCapForAsk(target, {
    gameLinesOnly,
    maxGames: marketConstraint.maxGames,
    collegeTeamMarketStacks,
  });
  // Game-lines-only asks skip the prop board entirely.
  const constrainedPropPool = gameLinesOnly ? [] : scanPropPool;
  // Use the same request policy at load and selection. Bare research-only
  // college asks admit college props; legacy and explicit game-line asks retain
  // their existing restrictions.
  const collegeTeamPropPool = requestPolicy.allowNcaafPlayerProps
    ? constrainedPropPool
    : filterNcaafPlayerPropsUnlessAsked(constrainedPropPool, opts.askText);
  // Immutable league belt — explicit NFL/NCAAF never admit the other league;
  // multi-sport boards keep inputs.sports. Applied before sim/seat/recovery.
  const askSportScope = {
    allowedSports: resolveImmutableAskSportScope({
      askText: opts.askText,
      boardSports: inputs.sports,
    }),
  };
  perf.effectiveSports = askSportScope.allowedSports.length
    ? [...askSportScope.allowedSports]
    : null;
  const scopedPropPool = filterPoolByAllowedSports(
    collegeTeamPropPool,
    askSportScope,
  );
  const hrBoardAsk =
    propsOnly &&
    (marketConstraint.allowedMarketKeys ?? []).some((k) => isBatterHomeRunMarket(k));
  let mlbPlatoon: Record<string, unknown> | undefined;
  let mlbGameEnv: Record<string, unknown> | undefined;
  // Home-run asks want scorers — drop Under/No so MC budget hits Over 0.5.
  const groundingReasons = new Map<string, string>();
  const researchPreScreenDrops = researchMode ? new Map<string, number>() : undefined;
  const researchBindings = researchMode ? researchEventBindings(inputs.oddsGames, inputs.espnGames, Date.now()) : undefined;
  const activePropPool = filterUngroundedCoachPropPool(
    hrBoardAsk ? filterHrScorerPoolEntries(scopedPropPool) : scopedPropPool,
    inputs.espnGames,
    opts.propAudit || researchPreScreenDrops ? (entry, reason) => {
      if (opts.propAudit) groundingReasons.set(propAuditKey(parsedPickFromPoolEntry(entry)), reason);
      const label = reason.replaceAll("_", " ");
      researchPreScreenDrops?.set(label, (researchPreScreenDrops.get(label) ?? 0) + 1);
    } : undefined,
    researchBindings ? entry => !!verifiedResearchPropBinding(entry, researchBindings) : undefined,
  );
  const propPoolSize = activePropPool.length;
  inputs.propFunnelRecorder.eligible(activePropPool);
  const propFunnel = inputs.propFunnelRecorder.snapshot();
  if (opts.propAudit) {
    const keys = (pool: PropPoolEntry[]) => new Set(pool.map(e => propAuditKey(parsedPickFromPoolEntry(e))));
    const inputKeys = keys(inputs.propPool), marketKeys = keys(scanPropPool), collegeKeys = keys(collegeTeamPropPool), sportKeys = keys(scopedPropPool), active = keys(activePropPool);
    for (const entry of inputs.rawPropPool) {
      const p = parsedPickFromPoolEntry(entry), key = propAuditKey(p);
      opts.propAudit.observe(p, "posted", "posted");
      const reason = !inputKeys.has(key) ? "slate_day_or_team_scope_excluded" : !marketKeys.has(key) ? "request_market_excluded" : gameLinesOnly ? "game_lines_only_request" : !collegeKeys.has(key) ? "college_player_props_not_requested" : !sportKeys.has(key) ? "request_sport_scope_excluded" : !active.has(key) ? groundingReasons.get(key) ?? "request_scorer_side_excluded" : "eligible";
      opts.propAudit.observe(p, reason === "eligible" ? "eligible" : "scope_excluded", reason);
    }
  }

  const hasMlbProps = activePropPool.some(
    (e) => String(e.sport ?? "").toLowerCase() === "mlb",
  );
  const boardSports = [
    ...new Set(
      [
        ...(opts.openingPass ? [] : inputs.sports),
        ...activePropPool.map((e) => String(e.sport ?? "").toLowerCase()),
        ...inputs.espnGames.map((g) => String(g.sport ?? "").toLowerCase()),
      ].filter(Boolean),
    ),
  ];
  const needFootballWx = boardSports.some((s) => s === "nfl" || s === "ncaaf");
  // Injuries + football weather/coaches + opp-D + (any MLB props) platoon —
  // all in parallel so we don't add sequential wall time before scoring.
  opts.onStatus?.(
    gameLinesOnly || !propsOnly
      ? "Loading matchups, injuries, and opponent context…"
      : (researchMode || hrBoardAsk || hasMlbProps) && activePropPool.length > 0
        ? "Loading matchup, injuries, and recent form…"
        : needFootballWx
          ? "Loading injuries, weather, and coach context…"
          : "Loading injury context…",
  );
  markCoachPending(timing, "context");
  const contextStarted = Date.now();
  const contextArm = armDeadlineAbort({
    parent: opts.signal,
    remainingMs: coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
  });
  const contextSignal = contextArm.signal;
  const defenseDeadlineFallback = {};
  const historyDeadlineFallback: Record<string, import("@/lib/pickScoreContext").PlayerHistorySlice> = {};
  const context = await collectCoachContext(
    [
      {
        fallback: {
          injuriesBySport: {} as Record<
            string,
            import("@/lib/api").InjuryTeam[]
          >,
          matchupInjuries: {} as Record<
            string,
            import("@/lib/injuries").GameInjuryReport
          >,
          injuryTeams: [] as import("@/lib/api").InjuryTeam[],
        },
        run: async (signal) =>
          loadBoardInjuries(boardSports, signal).catch(() => ({
            injuriesBySport: {} as Record<
              string,
              import("@/lib/api").InjuryTeam[]
            >,
            matchupInjuries: {} as Record<
              string,
              import("@/lib/injuries").GameInjuryReport
            >,
            injuryTeams: [] as import("@/lib/api").InjuryTeam[],
          })),
      },
      {
        fallback: { mlbPlatoon: {}, mlbGameEnv: {} },
        run: async (signal) =>
          !researchMode && hasMlbProps && activePropPool.length > 0
            ? loadMlbScanContext({
                propPool: activePropPool,
                espnGames: inputs.espnGames,
                hrOnly: hrBoardAsk,
                maxBatters: hrBoardAsk ? 32 : 16,
                signal: signal,
              }).catch(() => ({ mlbPlatoon: {}, mlbGameEnv: {} }))
            : Promise.resolve({ mlbPlatoon: {}, mlbGameEnv: {} }),
      },
      {
        fallback: historyDeadlineFallback,
        run: async (signal) =>
          (researchMode || hrBoardAsk || hasMlbProps) && activePropPool.length > 0
            ? prefetchPropPlayerHistory(activePropPool, {
                signal: signal,
                maxPlayers: researchMode ? 96 : hrBoardAsk ? 24 : 16,
                deadlineFallback: historyDeadlineFallback,
                fairByGame: researchMode,
                concurrency: 6,
              }).catch(() => historyDeadlineFallback)
            : Promise.resolve(
                {} as Record<
                  string,
                  import("@/lib/pickScoreContext").PlayerHistorySlice
                >,
              ),
      },
      {
        fallback: defenseDeadlineFallback,
        run: async (signal) =>
          (!opts.openingPass || activePropPool.length > 0) && boardSports.some((s) =>
            [
              "nfl",
              "ncaaf",
              "nba",
              "wnba",
              "ncaab",
              "nhl",
              "soccer",
              "mlb",
            ].includes(s),
          )
            ? loadFootballOppRushDefense({
                priorityGames: researchMode ? activePropPool : inputs.propPool,
                researchOnly: researchMode,
                deadlineFallback: defenseDeadlineFallback,
                espnGames: inputs.espnGames,
                signal: signal,
              }).catch(() => defenseDeadlineFallback)
            : Promise.resolve(
                {} as import("@/lib/footballOppDefenseContext").FootballOppDefenseMap,
              ),
      },
      {
        fallback: { footballGameEnv: {} },
        run: async (signal) =>
          !researchMode && needFootballWx
            ? loadFootballScanContext({
                espnGames: inputs.espnGames,
                sports: boardSports,
                signal: signal,
              }).catch(() => ({ footballGameEnv: {} }))
            : Promise.resolve({ footballGameEnv: {} }),
      },
      {
        fallback: [] as unknown[],
        run: async (signal) => researchMode && aiResearchRankingEnabled() && activePropPool.length
          ? getCoachAiResearchRanking(aiResearchRankingEvents(
              researchEventBindings(filterPicksByAllowedSports(inputs.oddsGames, askSportScope, inputs.espnGames), inputs.espnGames, Date.now()),
              activePropPool), signal)
          : [],
      },
      {
        fallback: {} as Record<string, MatchupHistoryEntry>,
        run: async (signal) =>
          // Game-line / mixed tickets need mlLean opponent comparison (NFL parity).
          !propsOnly || gameLinesOnly
            ? fetchBoardMatchupHistory({
                espnGames: inputs.espnGames,
                realOdds: scanRealOdds,
                signal: signal,
                focalText: opts.askText,
                matchupCap: opts.openingPass ? 5 : gameLinesOnly ? 20 : 12,
              }).catch(() => ({}) as Record<string, MatchupHistoryEntry>)
            : Promise.resolve({} as Record<string, MatchupHistoryEntry>),
      },
    ] as const,
    coachContextBudgetMs(coachRemainingBudgetMs(requestStartedAtMs, budgetMs)),
    contextSignal,
  );
  const [
    injuryPack,
    mlb,
    earlyHistory,
    oppRushDefense,
    football,
    aiResearchContexts,
    matchupHistoryRaw,
  ] = context.values;
  contextArm.dispose();
  markCoachPhase(timing, "context", Date.now() - contextStarted);

  if (
    opts.signal.aborted ||
    contextSignal.aborted ||
    coachPastRequestDeadline(requestStartedAtMs, budgetMs)
  ) {
    const timedOut =
      !opts.signal.aborted &&
      coachPastRequestDeadline(requestStartedAtMs, budgetMs);
    if (timedOut) {
      timing.timedOut = true;
      timing.timeoutReason = "context_deadline";
    }
    deliveryTerminalized = true;
    reportPassReliability({
      requestId: coachRelRequestId,
      sportCategory: coachRelSport,
      requestedLegCount: target,
      returnedLegCount: 0,
      realOddsAvailable:
        (inputs.realOdds?.length ?? 0) > 0 || (inputs.oddsGames?.length ?? 0) > 0,
      picks: [],
      timedOut,
      cancelled: opts.signal.aborted && !timedOut,
      deliveryCommitted: false,
      ...reportTimingFields(),
    });
    return {
      picks: [],
      note: timedOut
        ? "Hit the delivery budget while loading matchup context — composer unlocked."
        : "",
      scan: null,
      timedOut,
      propPoolSize,
      reliabilityRequestId: coachRelRequestId,
      timing,
      perf,
    };
  }

  if (researchMode) {
    const result = selectResearchTicket({
      target,
      audit: opts.propAudit,
      oddsGames: filterPicksByAllowedSports(inputs.oddsGames, askSportScope, inputs.espnGames),
      games: inputs.espnGames,
      props: activePropPool,
      defense: oppRushDefense,
      history: earlyHistory,
      aiResearchContexts: aiResearchRankingEnabled() ? aiResearchContexts : undefined,
      injuries: injuryPack.injuriesBySport,
      matchups: matchupHistoryRaw,
      moneylines: requestPolicy.moneylines,
      gameCap: terminalSeatCaps ? target : legsPerGameCap,
      propCap: terminalSeatCaps?.maxProps,
      gameLineCap: terminalSeatCaps?.maxGameEventLines,
      requireMix: requestPolicy.requireMix,
      maxGames: marketConstraint.maxGames,
      preScreenDrops: researchPreScreenDrops,
      includeProps: !gameLinesOnly,
      propFunnel,
      propWarning: propBoardPauseMessage(inputs.propBoardHealth),
      pregameBoard: !inputs.boardAvailability.failedSports && !inputs.boardAvailability.invalidStartGames
        && emptyCoachBoardReason(inputs.boardAvailability)?.code !== "ODDS_BOARD_LOAD_FAILED" ? {
          games: countLoadedPregameGames(inputs.oddsGamesBeforeTeamFilter, askSportScope.allowedSports),
          sports: askSportScope.allowedSports.length === DEFAULT_SPORTS.length ? [] : askSportScope.allowedSports,
          maxLegsPerGame: (gameLinesOnly ? 0 : terminalSeatCaps?.maxProps ?? maxPropsPerGame(target))
            + (!requestPolicy.moneylines ? 0 : terminalSeatCaps?.maxGameEventLines ?? maxLegsPerGame(target, legsPerGameCap)),
        } : undefined,
    });
    return { ...result, note: requestPolicy.heldMarketRequested
      ? [result.note, RESEARCH_MARKET_HELD_NOTE].join("\n\n") : result.note,
      scan: null, timedOut: false, propPoolSize, propFunnel,
      deliveryStatus: propBoardPauseMessage(inputs.propBoardHealth) || undefined,
      timing, reliabilityRequestId: coachRelRequestId };
  }

  const matchupInjuries = attachMatchupInjuries(
    inputs.espnGames,
    injuryPack.injuriesBySport,
  );
  const injuryTeams = injuryPack.injuryTeams;
  mlbPlatoon = Object.keys(mlb.mlbPlatoon).length ? mlb.mlbPlatoon : undefined;
  const mergedEnv = preparedEnvironmentForGames(inputs.espnGames, {
    ...(mlb.mlbGameEnv ?? {}),
    ...(football.footballGameEnv ?? {}),
  });
  mlbGameEnv = Object.keys(mergedEnv).length ? mergedEnv : undefined;
  const playerHistory = Object.keys(earlyHistory).length ? earlyHistory : undefined;
  const matchupHistory = Object.keys(matchupHistoryRaw).length
    ? matchupHistoryRaw
    : undefined;

  opts.onReadyToScan?.({ propPoolSize });
  opts.onStatus?.(
    propPoolSize > 0
      ? propsOnly
        ? `Screening ${propPoolSize.toLocaleString()} posted prop sides for a ${target}-leg ticket…`
        : requirePropMix
          ? `Screening ${propPoolSize.toLocaleString()} posted prop sides with game lines (prop seats reserved)…`
          : `Screening ${propPoolSize.toLocaleString()} posted prop sides plus game lines for a ${target}-leg ticket…`
      : propsOnly
        ? `No matching props posted for a ${target}-leg ticket…`
        : `Scanning posted game lines for a ${target}-leg ticket…`,
  );

  const teamIdMap = buildGameTeamIdMap(inputs.espnGames);

  // coachRel* markers created at function entry (before P0 early exit).

  // Greenfield props-only rebuild — dedicated local-first history/EV pipeline
  // for EVERY props-only ask (NFL, WNBA, multi-sport). The football-only ≥50%
  // gate used to skip this path on afternoon WNBA boards → generic board scan
  // staged ~3/8 with "4 signals missing" confidence wipe.
  if (
    propsOnly &&
    !hrBoardAsk &&
    shouldBuildFootballPropsOnlyTicket({ propsOnly: true, pool: activePropPool })
  ) {
    // Explicit rare-market locks ("5 stolen bases", "home run longshots" that
    // still hit this path) may stack same-event rare seats. Generic mixed asks
    // keep one rare-family seat per event.
    const lockedKeys = marketConstraint.allowedMarketKeys;
    const allowRareCountFamilyStack =
      lockedKeys != null &&
      lockedKeys.length > 0 &&
      lockedKeys.every((k) => isRareCountPropMarket(k));
    const propsOnlyTicketStyle = detectCoachTicketStyle(opts.askText ?? "");
    const allowRareMultiCount = rareMultiCountLotteryPathOpen({
      askText: opts.askText,
      ticketStyle: propsOnlyTicketStyle,
    });
    markCoachPending(timing, "props_only");
    const propsOnlyStarted = Date.now();
    const propsArm = armDeadlineAbort({
      parent: opts.signal,
      remainingMs: coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
    });
    const built = await buildFootballPropsOnlyTicket({
      workPhases: opts.workPhases,
      propAudit: opts.propAudit,
      target,
      pool: activePropPool,
      realOdds: inputs.realOdds,
      teamIdMap,
      signal: propsArm.signal,
      onStatus: opts.onStatus,
      playerHistory,
      oppRushDefense,
      espnGames: inputs.espnGames,
      mlbPlatoon,
      mlbGameEnv,
      allowRareCountFamilyStack,
      askText: opts.askText,
      ticketStyle: propsOnlyTicketStyle,
      allowRareMultiCount,
      allowedSports: askSportScope.allowedSports,
      onPartialPicks: (picks) => {
        if (deliveryTerminalized) return;
        opts.onPartialPicks?.(
          filterPicksByAllowedSports(
            filterPicksForCoachAskTeams(
              filterPicksByAskMarketConstraint(picks, marketConstraint),
              inputs.teamScope,
              inputs.excludedTeams,
            ),
            askSportScope,
            inputs.espnGames,
          ),
        );
      },
    });
    propsArm.dispose();
    markCoachPhase(timing, "props_only", Date.now() - propsOnlyStarted);
    if (built.perf) {
      perf.propSimMs = built.perf.propSimMs;
      perf.qualificationMs = built.perf.qualificationMs;
      perf.candidatesPoolBefore = built.perf.candidatesPoolBefore;
      perf.candidatesPoolAfter = built.perf.candidatesPoolAfter;
      perf.candidatesSelected = built.perf.candidatesSelected;
      perf.deepSimRequested = built.perf.deepSimRequested;
      perf.deepSimCompleted = built.perf.deepSimCompleted;
      perf.qualifiedCount = built.perf.qualifiedCount;
    }
    const propsOnlyTimedOut =
      propsArm.signal.aborted &&
      !opts.signal.aborted &&
      coachPastRequestDeadline(requestStartedAtMs, budgetMs);
    if (propsOnlyTimedOut) {
      timing.timedOut = true;
      timing.timeoutReason = "scan_deadline";
      deliveryTerminalized = true;
    }
    let propsFailDiag = built.failDiag;
    let picks = filterPicksByAllowedSports(
      filterPicksForCoachAskTeams(
        filterPicksByAskMarketConstraint(
          selectFinalCoachParlayPicks(built.picks),
          marketConstraint,
        ),
        inputs.teamScope,
        inputs.excludedTeams,
      ),
      askSportScope,
      inputs.espnGames,
    );

    // Locked market family graded but staged 0 — recover with the SAME allowlist
    // (more / same-stat `_alternate` posted lines + recovery odds slack).
    // Never clear allowedMarketKeys or cross-fill another stat family.
    let recoveredNote = "";
    const isMarketLocked = lockedKeys != null && lockedKeys.length > 0;
    // Canonical lock label from EXPLICIT_MARKET_LOCK_RULES (any sport/family).
    const lockedMarketLabel = lockedMarketLabelForAsk(opts.askText) ?? "market";
    // Immutable ask sport scope — recovery must not widen beyond resolved sports
    // (college player props must never seat NFL skill rows from a mixed pool).
    const recoverySportScope = askSportScope;
    const recoverySourcePool = filterPoolByFootballRecoverySports(
      askAllowsNcaafPlayerProps(opts.askText)
        ? inputs.propPool
        : filterNcaafPlayerPropsUnlessAsked(inputs.propPool, opts.askText),
      recoverySportScope,
    );
    const recoveryPool = isMarketLocked
      ? filterPropPoolByAskMarkets(recoverySourcePool, lockedKeys, marketConstraint)
      : filterPoolForFootballSkillRecovery(recoverySourcePool, recoverySportScope);
    if (
      !opts.signal.aborted && !coachPastRequestDeadline(requestStartedAtMs, budgetMs) &&
      shouldRecoverPropsOnlyWithFootballSkillBoard({
        graded: built.propLegsScored,
        staged: picks.length,
        preferredPoolSize: activePropPool.length,
        skillPoolSize: recoveryPool.length,
      })
    ) {
      opts.onStatus?.(
        isMarketLocked
          ? `Locked market missed the quality bar — retrying same-stat lines / alts…`
          : `Locked markets missed the quality bar — scoring yards / receptions / sacks alts…`,
      );
      const recovered = await buildFootballPropsOnlyTicket({
      workPhases: opts.workPhases,
      propAudit: opts.propAudit,
        target,
        pool: recoveryPool.length ? recoveryPool : activePropPool,
        realOdds: inputs.realOdds,
        teamIdMap,
        signal: opts.signal,
        onStatus: opts.onStatus,
        playerHistory,
        oppRushDefense,
        espnGames: inputs.espnGames,
        mlbPlatoon,
        mlbGameEnv,
        recoveryFill: true,
        allowRareCountFamilyStack,
        askText: opts.askText,
        allowedSports: askSportScope.allowedSports,
        onPartialPicks: (partial) => {
          // Preserve the original market lock when present.
          // Scope filter before UI buffer — same as primary props-only path.
          opts.onPartialPicks?.(
            filterPicksByAllowedSports(
              filterPicksForCoachAskTeams(
                filterPicksByAskMarketConstraint(partial, marketConstraint),
                inputs.teamScope,
                inputs.excludedTeams,
              ),
              askSportScope,
              inputs.espnGames,
            ),
          );
        },
      });
      const recoveredPicks = filterPicksByAllowedSports(
        filterPicksForCoachAskTeams(
          filterPicksByAskMarketConstraint(
            selectFinalCoachParlayPicks(recovered.picks),
            marketConstraint,
          ),
          inputs.teamScope,
          inputs.excludedTeams,
        ),
        askSportScope,
        inputs.espnGames,
      );
      propsFailDiag = preferPropsOnlyFailDiag(propsFailDiag, recovered.failDiag);
      if (recoveredPicks.length > 0) {
        picks = recoveredPicks;
        recoveredNote = isMarketLocked
          ? recovered.picks.length < target
            ? lockedMarketQualityShortfallNote({
                requestedLegs: target,
                analyzed: Math.max(built.propLegsScored, propsFailDiag?.graded ?? 0),
                availableCandidates: propsFailDiag?.pool ?? propPoolSize,
                qualified: picks.length,
                marketLabel: lockedMarketLabel,
              })
            : `Staged ${picks.length} matching real lines for the requested market (same-stat alts included where posted).`
          : footballSkillRecoveryNote({
              preferredGraded: built.propLegsScored,
              staged: picks.length,
              target,
            });
      } else if (!opts.signal.aborted && !coachPastRequestDeadline(requestStartedAtMs, budgetMs) && built.propLegsScored > 0 && picks.length === 0) {
        // Retry preferred (already allowlisted) pool with recovery slack.
        const softPreferred = await buildFootballPropsOnlyTicket({
      workPhases: opts.workPhases,
      propAudit: opts.propAudit,
          target,
          pool: activePropPool,
          realOdds: inputs.realOdds,
          teamIdMap,
          signal: opts.signal,
          onStatus: opts.onStatus,
          playerHistory,
          oppRushDefense,
          espnGames: inputs.espnGames,
          mlbPlatoon,
          mlbGameEnv,
          recoveryFill: true,
          allowRareCountFamilyStack,
          askText: opts.askText,
          allowedSports: askSportScope.allowedSports,
          onPartialPicks: (partial) => {
            opts.onPartialPicks?.(
              filterPicksByAllowedSports(
                filterPicksForCoachAskTeams(
                  filterPicksByAskMarketConstraint(partial, marketConstraint),
                  inputs.teamScope,
                  inputs.excludedTeams,
                ),
                askSportScope,
                inputs.espnGames,
              ),
            );
          },
        });
        // Never let preferred-pool ODDS_GATE wipe skill-board CONFIDENCE_GATE.
        propsFailDiag = preferPropsOnlyFailDiag(propsFailDiag, softPreferred.failDiag);
        const softPicks = filterPicksByAllowedSports(
          filterPicksForCoachAskTeams(
            filterPicksByAskMarketConstraint(
              selectFinalCoachParlayPicks(softPreferred.picks),
              marketConstraint,
            ),
            inputs.teamScope,
            inputs.excludedTeams,
          ),
          askSportScope,
          inputs.espnGames,
        );
        if (softPicks.length > 0) {
          picks = softPicks;
          recoveredNote =
            softPicks.length < target
              ? lockedMarketQualityShortfallNote({
                  requestedLegs: target,
                  analyzed: Math.max(built.propLegsScored, propsFailDiag?.graded ?? 0),
                  availableCandidates: propsFailDiag?.pool ?? propPoolSize,
                  qualified: picks.length,
                  marketLabel: lockedMarketLabel,
                })
              : `Staged ${picks.length} matching real lines for the requested market.`;
        } else {
          const propsSportLabel = propsOnlySportLabelFromAsk(opts.askText, {
            allowedSports: askSportScope.allowedSports,
            failDiagSports: propsFailDiag?.sports,
          });
          const recoveryGraded = {
            preferred: built.propLegsScored,
            skill: recovered.propLegsScored,
          };
          recoveredNote = isMarketLocked
            ? lockedMarketQualityShortfallNote({
                requestedLegs: target,
                analyzed: Math.max(built.propLegsScored, propsFailDiag?.graded ?? 0),
                availableCandidates: propsFailDiag?.pool ?? propPoolSize,
                qualified: 0,
                marketLabel: lockedMarketLabel,
              })
            : propsFailDiag
              ? propsOnlyTerminalEmptyNote(propsFailDiag, {
                  sportLabel: propsSportLabel,
                  confidenceFloor: COACH_SIM_MIN_CONFIDENCE,
                  recoveryGraded,
                })
              : propsOnlyTerminalEmptyNote(
                  {
                    code: "PROPS_ONLY_ODDS_GATE",
                    target,
                    pool: 0,
                    athleteLinked: 0,
                    candidates: 0,
                    historyLoaded: 0,
                    graded: built.propLegsScored,
                    bestEvSides: 0,
                    oddsCleared: 0,
                    staged: 0,
                    nullReasons: {},
                  },
                  {
                    sportLabel: propsSportLabel,
                    confidenceFloor: COACH_SIM_MIN_CONFIDENCE,
                    recoveryGraded,
                  },
                );
        }
      }
    }

    // Locked-market shortfall copy (0 analyzed, 0/N, or partial) — UI only; selection unchanged.
    if (isMarketLocked && picks.length < target) {
      const shortfallNote = lockedMarketQualityShortfallNote({
        requestedLegs: target,
        analyzed: Math.max(built.propLegsScored, propsFailDiag?.graded ?? 0),
        availableCandidates: propsFailDiag?.pool ?? propPoolSize,
        qualified: picks.length,
        marketLabel: lockedMarketLabel,
      });
      if (shortfallNote) recoveredNote = shortfallNote;
    }

    const teamMiss = coachAskTeamMissNote(inputs.teamScope, inputs.oddsGames.length);
    const teamShortfall = coachAskTeamShortfallNote(
      inputs.teamScope,
      target,
      picks.length,
      inputs.oddsGames.length,
    );
    // Final belt — recovery/top-up must not reintroduce another local day
    // or an explicitly excluded matchup.
    picks = recordFilteredSeats(picks, filterPicksForSlateDay(picks, inputs.slateDay), opts.propAudit, "requested_slate_day");
    picks = recordFilteredSeats(picks, filterPicksForCoachAskTeams(picks, inputs.teamScope, inputs.excludedTeams), opts.propAudit, "requested_team_scope");
    // Delivery grounding — remove proven player/team/game mismatches; refill
    // only from qualified leftovers. Unknown identity stays on the ticket.
    // Props-only has no leftover pool → strip + honest shortfall (no refill).
    const rejectedAtDelivery = new Set<string>();
    const deliveryGrounding = applyDeliveryGroundingGate({
      picks,
      qualifiedCandidates: [],
      onRejected: (pick, reason) => {
        rejectedAtDelivery.add(reason);
        opts.propAudit?.observe(pick, "delivery_blocked", `ticket_constraint:${reason}`, { finalGate: "ticket_constraint" });
      },
      target,
      legsPerGameCap: terminalSeatCaps?.maxGameEventLines ?? legsPerGameCap,
      maxPropsPerGameCap: terminalSeatCaps?.maxProps,
    });
    picks = recordFilteredSeats(deliveryGrounding.picks, filterPreparedDeliveryPicks(deliveryGrounding.picks, inputs.espnGames),
      opts.propAudit, "prepared_player_game_grounding");
    const shortfall = resolveCoachParlayShortfallLead({
      askText: opts.askText ?? "",
      requestedLegs: target,
      qualified: picks.length,
      analyzed: Math.max(built.propLegsScored, propsFailDiag?.graded ?? 0),
      availableCandidates: propsFailDiag?.pool ?? propPoolSize,
      isMarketLocked,
    });
    const mismatchLead = coachPropsAskGameLineMismatchNote({
      askText: opts.askText,
      propsOnly: true,
      picks,
    });
    const propsSportLabel = propsOnlySportLabelFromAsk(opts.askText, {
      allowedSports: askSportScope.allowedSports,
      failDiagSports: propsFailDiag?.sports,
    });
    // Empty or short ticket: one terminal diagnosis from failDiag
    // (partial/recovery/final agree). Locked-market shortfall copy stays
    // authoritative for explicit market locks.
    const failDiagTerminalBody =
      picks.length < target && propsFailDiag && !isMarketLocked
        ? reconcileCoachTerminalNote({
            priorText: recoveredNote || built.note,
            nextText: recoveredNote || built.note || "",
            priorFailDiag: built.failDiag,
            nextFailDiag: propsFailDiag,
            sportLabel: propsSportLabel,
            confidenceFloor: COACH_SIM_MIN_CONFIDENCE,
            recoveryGraded:
              recoveredNote || built.propLegsScored > 0
                ? {
                    preferred: built.propLegsScored,
                    skill: Math.max(
                      built.propLegsScored,
                      propsFailDiag.graded,
                    ),
                  }
                : undefined,
          })
        : "";
    const deliveryReasons = [
      rejectedAtDelivery.has("same_game_prop_cap") ? "the per-game prop limit was reached" : null,
      rejectedAtDelivery.has("same_player_exposure") ? "some candidates repeated a player" : null,
      rejectedAtDelivery.has("duplicate_market_ladder") ? "some candidates were alternate lines for the same selection" : null,
      rejectedAtDelivery.has("player_game_grounding") ? "some candidates could not be verified against the matchup" : null,
    ].filter(Boolean);
    const body =
      picks.length < built.picks.length
        ? `Returned ${picks.length} of ${target} requested player props. ${deliveryReasons.length ? `Final checks found ${deliveryReasons.join(", and ")}.` : "Some candidates did not pass final delivery checks."}`
        : failDiagTerminalBody ||
      recoveredNote ||
      built.note.trim() ||
      buildFinalCoachParlayNote({
        target,
        picks,
        propPoolSize,
        propsPending: false,
        emptyBoardScopeLead: teamMiss || teamShortfall,
    shortfallLead: teamMiss || teamShortfall || shortfall,
        propsOnly: true,
        requirePropMix: false,
      });
    // Mismatch lead first — phone shows it above pick cards when game lines leak.
    const note = sanitizeCoachUserNote(
      [mismatchLead, body].filter((s) => s.trim()).join("\n\n"),
    );
    const teamGameScopeDiagnostics = buildCoachTeamGameScopeDiagnostics({
      requestedLegs: target,
      scope: inputs.teamScope,
      gamesBeforeFilter: inputs.oddsGamesBeforeTeamFilter,
      gamesAfterFilter: inputs.oddsGames,
      finalLegCount: picks.length,
    });
    markCoachPhase(timing, "finalization", 0);
    deliveryTerminalized = true;
    // Fire-and-forget reliability — props-only early return must still emit.
    // Assembly reports deliveryCommitted:false; UI finishSession commits success.
    reportPassReliability({
      requestId: coachRelRequestId,
      sportCategory: coachRelSport,
      requestedLegCount: target,
      returnedLegCount: picks.length,
      realOddsAvailable:
        (inputs.realOdds?.length ?? 0) > 0 || (inputs.oddsGames?.length ?? 0) > 0,
      picks,
      timedOut: !!timing.timedOut,
      scanMissing: false,
      deliveryCommitted: false,
      ...reportTimingFields(),
    });
    // If post-filters wiped a non-empty ticket, keep the honest empty lead —
    // never append `[POST_FILTER_EMPTY: …]` into the Coach chat bubble.
    if (built.picks.length > 0 && picks.length === 0 && !recoveredNote) {
      return {
        picks,
        note,
        scan: null,
        timedOut: !!timing.timedOut,
        propPoolSize,
        teamGameScopeDiagnostics,
        reliabilityRequestId: coachRelRequestId,
        timing,
        perf,
        ...(propsFailDiag ? { failDiag: propsFailDiag } : {}),
      };
    }
    return {
      picks,
      note,
      scan: null,
      timedOut: !!timing.timedOut,
      propPoolSize,
      teamGameScopeDiagnostics,
      reliabilityRequestId: coachRelRequestId,
      timing,
      perf,
      ...(propsFailDiag && picks.length < target ? { failDiag: propsFailDiag } : {}),
    };
  }

  // loadScanInputs already attempted every eligible prop event. A thin/empty
  // response is not a reason to repeat the fan-out inside this same request.
  const skipPropExpand =
    propsOnly ||
    gameLinesOnly ||
    marketConstraint.allowedMarketKeys != null ||
    shouldSkipScannerPropExpand(propPoolSize, true);

  let latest: FullBoardScanResult | null = null;
  markCoachPending(timing, "scan");
  const scanStarted = Date.now();
  const scanRemaining = coachPhaseBudgetMs({
    remainingMs: coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
    phase: "scan",
  });
  const scanArm = armDeadlineAbort({
    parent: opts.signal,
    remainingMs: scanRemaining,
  });
  const scanPromise = tryReachFullBoardScan({
    workPhases: opts.workPhases,
    onUnboundGames: opts.onUnboundGames,
    propAudit: opts.propAudit,
    target,
    stopWhenTargetQualified: target >= 15 || (target === 2 && isAutomaticFreeCoachAsk(opts.askText)),
    onPropProgress: opts.onStatus,
    onPropScanProgress: opts.onPropScanProgress,
    onCheckLine: opts.onCheckLine,
    onGameLineBoard: opts.onGameLineBoard,
    onGameLineEvaluated: opts.onGameLineEvaluated,
    onGameLinesChecked: opts.onGameLinesChecked,
    oddsGames: inputs.oddsGames,
    propPool: activePropPool,
    realOdds: scanRealOdds,
    liveOdds: scanLiveOdds,
    espnGames: inputs.espnGames,
    gameMeta: [],
    teamIdMap,
    excludedTeams: inputs.excludedTeams,
    signal: scanArm.signal,
    skipPropPoolExpand: skipPropExpand,
    prioritySports: inputs.prioritySports,
    propsOnly,
    exhaustPropBoard: hrBoardAsk,
    legsPerGameCap: terminalSeatCaps?.maxGameEventLines ?? legsPerGameCap ?? undefined,
    gameLinesOnly,
    collegeTeamMarketStacks: collegeTeamMarketStacks || undefined,
    requirePropMix,
    // Strip NCAAF player props on expand only when NCAAF is outside immutable scope
    // (explicit NFL / non-football boards). Do not key this off player-prop wording.
    excludeNcaafPlayerProps: !askSportScope.allowedSports
      .map((s) => String(s).toLowerCase())
      .includes("ncaaf"),
    mlbPlatoon,
    mlbGameEnv,
    oppRushDefense,
    matchupInjuries: Object.keys(matchupInjuries).length ? matchupInjuries : undefined,
    injuryTeams: injuryTeams.length ? injuryTeams : undefined,
    playerHistory,
    matchupHistory,
    varietySeed: `greenfield-${target}-${Date.now()}`,
    ticketStyle: detectCoachTicketStyle(opts.askText ?? ""),
    teamScope: inputs.teamScope,
    varietyContext: {
      ...recentParlayVarietyContext(),
      ...(askWantsAllNewPicks(opts.askText) ? { hardAvoidRecentLegs: true } : {}),
      // Carry include-scope so single-event seating activates and staging
      // cannot fall back to a multi-game / multi-sport board.
      askText: opts.askText ?? null,
      singleEventSport: inputs.teamScope?.sport ?? (terminalSeatCaps ? inputs.oddsGames[0]?.sport : null),
      singleEventKey:
        terminalSeatCaps && inputs.oddsGames[0]
          ? `${inputs.oddsGames[0].awayTeam ?? ""} @ ${inputs.oddsGames[0].homeTeam ?? ""}`
          : null,
      // Rare multi-count lottery / 2+ / longshot path (#713).
      allowRareMultiCount: rareMultiCountLotteryPathOpen({
        askText: opts.askText,
        ticketStyle: detectCoachTicketStyle(opts.askText ?? ""),
      }),
    },
    onPartial: (partial) => {
      // Late async after terminalization must not overwrite a timed-out request.
      if (deliveryTerminalized) return;
      latest = partial;
      if (partial.qualifiedCandidates?.length) {
        opts.onCutoffCandidates?.(filterPicksForCoachAskTeams(
          filterPicksByAllowedSports(partial.qualifiedCandidates, askSportScope, inputs.espnGames),
          inputs.teamScope, inputs.excludedTeams,
        ));
      }
      // Scope filter before any UI buffer — foreign legs must never paint mid-scan.
      const scopedPartialPicks = pendingPropPreview(filterPicksForCoachAskTeams(
        partial.picks ?? [],
        inputs.teamScope,
        inputs.excludedTeams,
      ), target, !!partial.awaitingPropSlots, !propsOnly && !gameLinesOnly);
      const propLike = countPropLike(scopedPartialPicks);
      if (partial.awaitingPropSlots && propLike === 0) {
        // Reserved game-line preview (often exactly 2 on a 5/6-leg) must not paint
        // as the ticket before props/alts have had a chance to score.
        // When propsOnly, skip this game-line preview path entirely.
        if (propsOnly) return;
        opts.onStatus?.(
          propPoolSize > 0
            ? `Scoring game lines… props/alts next (${propPoolSize} posted)`
            : `Scoring game lines… ${scopedPartialPicks.length} so far`,
        );
        // Still buffer reserved game lines for the absolute-budget hang guard —
        // UI publish policy keeps cards hidden until terminal, but an empty
        // buffer was latching "delivery budget… composer unlocked" with 0 cards.
        if (scopedPartialPicks.length) {
          opts.onPartialPicks?.(scopedPartialPicks);
        }
        return;
      }
      if (scopedPartialPicks.length) {
        opts.onStatus?.(
          propLike > 0
            ? `Scoring ticket… ${scopedPartialPicks.length} legs (${propLike} props/alts)`
            : `Scoring game lines… ${scopedPartialPicks.length} so far — props next`,
        );
        opts.onPartialPicks?.(
          propsOnly
            ? filterPicksByAskMarketConstraint(scopedPartialPicks, marketConstraint)
            : scopedPartialPicks,
        );
      }
    },
    requestId: coachRelRequestId,
  });

  let scanTimeout: ReturnType<typeof setTimeout> | null = null;
  let scanAbortListener: (() => void) | null = null;
  let timed: { scan: FullBoardScanResult | null; timedOut: boolean };
  try {
    const timeoutPromise = new Promise<{ scan: null; timedOut: true }>((resolve) => {
      // Remaining time only — never a fresh full budget after load.
      const waitMs = Math.max(
        0,
        coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
      );
      scanAbortListener = () => resolve({ scan: null, timedOut: true });
      opts.signal.addEventListener("abort", scanAbortListener, { once: true });
      scanArm.signal.addEventListener("abort", scanAbortListener, { once: true });
      if (opts.signal.aborted || scanArm.signal.aborted) {
        scanAbortListener();
      } else {
        scanTimeout = setTimeout(scanAbortListener, waitMs);
      }
    });
    timed = await Promise.race([
      scanPromise.then((scan) => ({ scan, timedOut: false as const })),
      timeoutPromise,
    ]);
  } finally {
    if (scanTimeout !== null) clearTimeout(scanTimeout);
    if (scanAbortListener) {
      opts.signal.removeEventListener("abort", scanAbortListener);
      scanArm.signal.removeEventListener("abort", scanAbortListener);
    }
    scanArm.dispose();
  }
  markCoachPhase(timing, "scan", Date.now() - scanStarted);

  let scan: FullBoardScanResult | null = timed.scan ?? latest ?? null;
  if (timed.timedOut) {
    timing.timedOut = true;
    timing.timeoutReason = opts.signal.aborted ? "user_cancelled" : "scan_deadline";
  }
  const propsStillPending = (s: FullBoardScanResult | null | undefined) =>
    !!s &&
    countPropLike(s.picks ?? []) === 0 &&
    (!!s.awaitingPropSlots || !!s.propPhaseIncomplete);

  // Grace only within remaining monotonic budget — never extend past deadline.
  if (
    timed.timedOut &&
    !opts.signal.aborted &&
    propPoolSize > 0 &&
    propsStillPending(scan)
  ) {
    const graceRemaining = coachRemainingBudgetMs(requestStartedAtMs, budgetMs);
    if (graceRemaining > 0) {
      opts.onStatus?.(`Finishing prop/alt scoring (${propPoolSize} posted)…`);
      const graceMs = Math.min(
        graceRemaining,
        requirePropMix
          ? Math.min(35_000, Math.max(15_000, Math.round(budgetMs * 0.35)))
          : Math.min(20_000, Math.max(8_000, Math.round(budgetMs * 0.25))),
      );
      let graceTimeout: ReturnType<typeof setTimeout> | null = null;
      let graceAbortListener: (() => void) | null = null;
      let grace: { scan: FullBoardScanResult | null };
      try {
        grace = await Promise.race([
          scanPromise.then((s) => ({ scan: s })),
          new Promise<{ scan: null }>((resolve) => {
            graceAbortListener = () => resolve({ scan: null });
            opts.signal.addEventListener("abort", graceAbortListener, { once: true });
            if (opts.signal.aborted) graceAbortListener();
            else graceTimeout = setTimeout(graceAbortListener, graceMs);
          }),
        ]);
      } finally {
        if (graceTimeout !== null) clearTimeout(graceTimeout);
        if (graceAbortListener) opts.signal.removeEventListener("abort", graceAbortListener);
      }
      if (grace.scan) scan = grace.scan;
      else scan = latest ?? scan;
    } else {
      scan = latest ?? scan;
    }
  } else if (!scan) {
    // Never await a hung scan forever after the delivery budget — that left
    // Coach on "Scoring ticket… 1 legs" with no terminal latch.
    const drainMs = Math.min(
      2_500,
      coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
    );
    let drainTimeout: ReturnType<typeof setTimeout> | null = null;
    try {
      scan = await Promise.race([
        scanPromise.catch(() => null),
        new Promise<null>((resolve) => {
          drainTimeout = setTimeout(() => resolve(null), drainMs);
        }),
      ]);
    } finally {
      if (drainTimeout !== null) clearTimeout(drainTimeout);
    }
    if (!scan) scan = latest;
  }

  // Finalization starts — mark so late scan completions cannot re-open limbo.
  markCoachPending(timing, "finalization");
  const finalizationStarted = Date.now();
  const endOptimizer = opts.workPhases?.begin("optimizerMs");
  if (timed.timedOut) deliveryTerminalized = true;
  // Observe-only: copy sequential game-sim wall from scanner (not overlapping prop work).
  if (scan?.failureDiagnostics?.gameSimMs != null) {
    perf.gameSimMs = scan.failureDiagnostics.gameSimMs;
  }
  if (scan?.failureDiagnostics?.propSimEvaluated != null) {
    perf.candidatesSelected = scan.failureDiagnostics.propSimEvaluated;
  }
  if (scan?.failureDiagnostics?.propPoolSize != null) {
    perf.candidatesPoolAfter = scan.failureDiagnostics.propPoolSize;
  }

  const rawPicks = scan?.picks?.length ? [...scan.picks].slice(0, target) : [];
  const teamScope = inputs.teamScope;
  let picks = filterPicksByAllowedSports(
    filterPicksForCoachAskTeams(
      filterPicksByAskMarketConstraint(
        selectFinalCoachParlayPicks(rawPicks),
        marketConstraint,
      ),
      teamScope,
      inputs.excludedTeams,
    ),
    askSportScope,
    inputs.espnGames,
  );
  // Lock ML / puck-line / spread sides to real mlLean when present — opponent
  // comparison like NFL, not freeform chat inventing home-ice one-liners.
  // Substitutions must already be staging-qualified with preserved finalAiScore.
  let mlLeanNote = "";
  if (!propsOnly && matchupHistory && picks.some((p) => !p.isProp)) {
    const qualifiedCandidates = [
      ...(scan?.qualifiedCandidates ?? []),
      ...((latest as FullBoardScanResult | null)?.qualifiedCandidates ?? []),
      ...picks,
    ];
    const enforced = enforceMlLeanOnPicks(picks, {
      matchupHistory,
      realOdds: scanRealOdds,
      gameMeta: [],
      qualifiedCandidates,
      requestedLegs: target,
    });
    picks = filterPicksForCoachAskTeams(
      filterPicksByAskMarketConstraint(enforced.picks, marketConstraint),
      teamScope,
      inputs.excludedTeams,
    );
    mlLeanNote = mlLeanEnforcementNote(enforced);
  }
  const propsPending =
    propsStillPending(scan) ||
    propsStillPending(latest) ||
    !!scan?.propPhaseIncomplete;
  // Football mix: hold prop seats while props incomplete; after props finish
  // with 0 clears, deliver scored game lines (never wipe to empty).
  // Non-football: never re-cap for empty prop seats (preview hang-guard used
  // to publish exactly boardScanNonPropPreviewCap(N) — phone 5→2 / 6→3).
  if (requirePropMix) {
    picks = finalizeFootballPropMixPicks(picks, target, {
      propPhaseIncomplete: propsPending,
    });
  } else if (!propsOnly && !gameLinesOnly) {
    picks = finalizeGeneralPropMixPicks(picks, target);
  }
  // Post-lean final fill — reuse production top-up / progressive GL raise on
  // already-qualified leftovers. Skip while props are still scoring so we do
  // not pack GL seats before skill props land. Never re-runs mlLean.
  // Duplicate rungs must release seats BEFORE testing whether top-up is needed.
  picks = dedupePicksByMarketLadder(picks);
  if (picks.length < target && !propsPending && !propsOnly) {
    const fillPool = [
      ...(scan?.qualifiedCandidates ?? []),
      ...((latest as FullBoardScanResult | null)?.qualifiedCandidates ?? []),
    ];
    if (fillPool.length) {
      picks = topUpAfterMlLean({
        picks,
        qualifiedCandidates: fillPool,
        target,
        varietySeed: opts.askText ?? undefined,
        legsPerGameCap,
        collegeTeamMarketStacks,
      });
      picks = filterPicksForCoachAskTeams(
        filterPicksByAskMarketConstraint(picks, marketConstraint),
        teamScope,
        inputs.excludedTeams,
      );
    }
  }
  // Same-ticket ladder ban — never ship Colts +4.5 and +3.5 together.
  picks = dedupePicksByMarketLadder(picks, p =>
    opts.propAudit?.observe(p, "delivery_blocked", "ticket_constraint:duplicate_market_ladder", { finalGate: "ticket_constraint" }));
  // Final belt — staging/top-up must not reintroduce another local day
  // or an explicitly excluded matchup / other league.
  picks = recordFilteredSeats(picks, filterPicksForSlateDay(picks, inputs.slateDay), opts.propAudit, "requested_slate_day");
  picks = recordFilteredSeats(picks, filterPicksForCoachAskTeams(picks, teamScope, inputs.excludedTeams), opts.propAudit, "requested_team_scope");
  picks = recordFilteredSeats(picks, filterPicksByAllowedSports(picks, askSportScope, inputs.espnGames), opts.propAudit, "requested_sport_scope");
  // Delivery grounding — after belts, before shortfall + reliability report.
  // ALT/backfill/recovery/top-up cannot bypass: this is the last seat check.
  // Final pregame + quality + grounding re-check (incl. ALT). Games can tip
  // during a long scan; unknown startsAt stays (enrichment gaps ≠ started).
  const terminalConstraintReasons = new Set<string>();
  const deliveryEligible = (pick: ParsedPick) => {
    const quality = evaluateCoachQualification(pick, { requestStyle: "normal" });
    const issues = opts.propAudit?.deliveryIssues(pick) ?? [];
    if (quality.status === "qualified" && !p0UnvalidatedSimDecision(pick) &&
        Number.isFinite(pick.odds) && pick.odds !== 0 && !issues.length) return true;
    terminalConstraintReasons.add("final_quality_or_evidence");
    opts.propAudit?.observe(pick, "delivery_blocked", `delivery_blocked:${issues.join(",") || quality.reason}`);
    return false;
  };
  picks = picks.filter(deliveryEligible);
  picks = revalidateCoachTerminalDeliveryPicks(picks, {
    target,
    // A replacement must obey every preceding ask/slate/sport belt too.
    qualifiedCandidates: filterPreparedDeliveryPicks(
      filterPicksByAllowedSports(
        filterPicksForCoachAskTeams(
          filterPicksForSlateDay(
            filterPicksByAskMarketConstraint([
              ...(scan?.qualifiedCandidates ?? []),
              ...((latest as FullBoardScanResult | null)?.qualifiedCandidates ?? []),
            ], marketConstraint), inputs.slateDay), teamScope, inputs.excludedTeams),
        askSportScope, inputs.espnGames), inputs.espnGames).filter(deliveryEligible),
    legsPerGameCap: terminalSeatCaps?.maxGameEventLines ?? legsPerGameCap,
    maxPropsPerGameCap: terminalSeatCaps?.maxProps,
    onRejected: (pick, reason) => {
      terminalConstraintReasons.add(reason);
      opts.propAudit?.observe(pick, "delivery_blocked", `ticket_constraint:${reason}`, { finalGate: "ticket_constraint" });
    },
  });
  picks = recordFilteredSeats(picks, filterPreparedDeliveryPicks(picks, inputs.espnGames), opts.propAudit, "prepared_player_game_grounding");
  if (picks.length && !opts.openingPass && !opts.signal.aborted) rememberParlayBuild(picks);
  const teamMiss = coachAskTeamMissNote(teamScope, inputs.oddsGames.length);
  const teamShortfall = coachAskTeamShortfallNote(
    teamScope,
    target,
    picks.length,
    inputs.oddsGames.length,
  );
  // Full-board / hrBoardAsk exit — same locked shortfall helper as props-only.
  // Analyzed count = failureDiagnostics.propLegsScored from the allowlisted
  // (HR: scorer-filtered) pool with skipPropPoolExpand — never invent from
  // unrelated board totals (hits / TB / Ks / etc.).
  const isMarketLocked =
    marketConstraint.allowedMarketKeys != null &&
    marketConstraint.allowedMarketKeys.length > 0;
  const lockedAnalyzed = lockedMarketAnalyzedFromBoardDiagnostics(
    scan?.failureDiagnostics,
  );
  // Shortfall copy must use the final delivered ticket length — never a
  // pre-lean / pre-fill staging pool count.
  const finalLegCount = picks.length;
  const shortfall = resolveCoachParlayShortfallLead({
    askText: opts.askText ?? "",
    requestedLegs: target,
    qualified: finalLegCount,
    analyzed: lockedAnalyzed,
    isMarketLocked,
    propsPending,
    buildPendingLead: buildFixedLegPropsPendingShortfallLead,
  });
  const mismatchLead = coachPropsAskGameLineMismatchNote({
    askText: opts.askText,
    propsOnly,
    picks,
  });
  if (picks.length === 0 && scan?.failureReason?.code === "NO_ODDS_GAMES") {
    const sourceReason = emptyCoachBoardReason(inputs.boardAvailability);
    if (sourceReason) scan = { ...scan, failureReason: sourceReason };
  }
  const body = buildFinalCoachParlayNote({
    target,
    picks,
    propPoolSize,
    propsPending,
    emptyBoardScopeLead: teamMiss || teamShortfall,
    shortfallLead: teamMiss || teamShortfall ||
      (!propsPending && picks.length < target && terminalConstraintReasons.size
        ? `Returned ${picks.length} of ${target} requested picks after quality, matchup, and correlation checks. No filler was added.`
        : shortfall),
    // Note-only: full N/N tickets must not paint budget-stop copy even when
    // the scan phase flagged timedOut during the finalization reserve.
    timedOut: timed.timedOut && picks.length < target,
    budgetMs,
    scanMissing: !scan,
    // Drop staging scan notes on shortfall — they can claim a larger "qualified"
    // count than the post-lean / post-fill ticket actually delivered.
    scanNote: finalLegCount < target ? undefined : scan?.note,
    failureReason: scan?.failureReason,
    failureDiagnostics: scan?.failureDiagnostics,
    propsOnly,
    requirePropMix,
  });
  // Mismatch lead first — phone shows it above pick cards when game lines leak.
  const note = sanitizeCoachUserNote(
    [mismatchLead, mlLeanNote, body].filter((s) => s.trim()).join("\n\n"),
  );

  const teamGameScopeDiagnostics = buildCoachTeamGameScopeDiagnostics({
    requestedLegs: target,
    scope: teamScope,
    gamesBeforeFilter: inputs.oddsGamesBeforeTeamFilter,
    gamesAfterFilter: inputs.oddsGames,
    finalLegCount: picks.length,
  });

  endOptimizer?.();
  markCoachPhase(timing, "finalization", Date.now() - finalizationStarted);
  deliveryTerminalized = true;
  perf.qualifiedCount = picks.length;
  // Fire-and-forget reliability — after ticket is finalized; never awaits.
  // Assembly is not delivery success — UI finishSession sets deliveryCommitted.
  reportPassReliability({
    requestId: coachRelRequestId,
    sportCategory: coachRelSport,
    requestedLegCount: target,
    returnedLegCount: picks.length,
    realOddsAvailable: (scanRealOdds?.length ?? 0) > 0 || (inputs.oddsGames?.length ?? 0) > 0,
    scanFailureCode: scan?.failureReason?.code ?? null,
    scanFailureDetail: scan?.failureReason?.detail ?? null,
    picks,
    timedOut: timed.timedOut || !!timing.timedOut,
    scanMissing: !scan,
    deliveryCommitted: false,
    ...reportTimingFields(),
  });

  return {
    picks,
    note,
    scan,
    timedOut: timed.timedOut || !!timing.timedOut,
    propPoolSize,
    teamGameScopeDiagnostics,
    reliabilityRequestId: coachRelRequestId,
    timing,
    perf,
  };
}

function appendResearchDisclaimer(note: string | null | undefined): string {
  const base = String(note ?? "").trim();
  const notice = "Research only. Model accuracy is unverified.";
  if (base.includes(RESEARCH_NOT_VALIDATED_LABEL)) {
    return base.replace(RESEARCH_NOT_VALIDATED_LABEL, notice);
  }
  return [base, notice].filter(Boolean).join("\n\n");
}

/** Preparation never extends the foreground deadline or competes with its queue. */
export async function buildCoachParlay(opts: Parameters<typeof buildCoachParlayImpl>[0]): Promise<CoachParlayBuildResult> {
  opts = { ...opts, workPhases: opts.workPhases ?? createCoachWorkPhases(), askText: resolveCoachFollowupAsk(opts.askText, opts.priorUserTexts) };
  if (coachResearchOnlyEnabled()) {
    const target = Math.max(1, Math.min(opts.requestedLegs || 6, 15));
    const requestStartedAtMs = opts.requestStartedAtMs ?? Date.now();
    const release = coachContextWarmer.beginForeground();
    const releaseAudit = beginCoachPropAuditForeground();
    opts = { ...opts, reliabilityRequestId: opts.reliabilityRequestId || "candidate-audit-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) };
    reportCoachRequestStart(opts.reliabilityRequestId!, classifySportCategoryFromAsk(opts.askText ?? ""), requestStartedAtMs);
    const uploadToken = beginCoachCandidateUpload(opts.reliabilityRequestId!);
    const tracking = createCandidateTracking(opts.reliabilityRequestId!, target);
    const audit = trackCandidateAudit(createCoachPropAudit(opts.reliabilityRequestId!, undefined, "research"), tracking);
    const finish = (picks: readonly ParsedPick[], terminal: "completed" | "timed_out" | "cancelled" | "error", propFunnel?: CoachPropFunnel) => {
      try { reportCoachCandidates(tracking.finish(picks, terminal), uploadToken); } catch { /* observe only */ }
      try { audit.finish(picks, terminal, report => { void persistCoachPropAudit(report); }, propFunnel); } catch { /* observe only */ }
    };
    const intro = `Research only. ${RESEARCH_RANKING_NOTICE}`;
    const budgetMs = coachTotalRequestBudgetMs(target);
    let closed = false;
    let observedTiming: CoachRequestTiming | undefined;
    const capture: { board: CoachTimingBoard | null; state: "not_loaded" | "partial" | "loaded" } =
      { board: null, state: "not_loaded" };
    const finishTiming = (result: CoachParlayBuildResult) => {
      const endResponse = opts.workPhases?.begin("responseMs");
      const timing = { ...(result.timing ?? observedTiming ?? createCoachRequestTiming({ requestStartedAtMs, budgetMs })) };
      if (result.timedOut) {
        timing.timedOut = true;
        timing.timeoutReason ??= "absolute_budget";
      }
      finalizeCoachRequestTiming(timing);
      endResponse?.();
      void recordCoachTimingBoard(opts.reliabilityRequestId!, {
        ...timing, ...opts.workPhases?.snapshot(), requestedLegs: target,
        returnedLegs: result.picks.length, updateId: resolveCoachClientUpdateId(),
      }, capture.board, capture.state);
      return { ...result, timing, reliabilityRequestId: opts.reliabilityRequestId };
    };
    const timeoutDetails = (timing?: CoachRequestTiming) => researchTimeoutDetails({
      timing,
      loadedLines: (capture.board?.realOdds?.length ?? 0) + (capture.board?.propPool?.length ?? 0),
      requested: target,
      propsOnly: resolveCoachRequestMarketPolicy(opts.askText, opts.priorUserTexts ?? [], true).constraint.propsOnly,
      intro,
    });
    try {
      const result = await runCoachBounded(signal =>
        buildCoachParlayImpl({ ...opts, signal, requestStartedAtMs, researchTesterUnlocked: false, propAudit: audit, onPartialPicks: undefined,
          onTimingState: timing => {
            if (closed || signal.aborted) return;
            observedTiming = timing;
            opts.onTimingState?.(timing);
          },
          onStatus: status => { if (!closed && !signal.aborted) opts.onStatus?.(status); },
          onResolvedAsk: ask => { if (!closed && !signal.aborted) opts.onResolvedAsk?.(ask); },
          onPropBoardHealth: health => { if (!closed && !signal.aborted) opts.onPropBoardHealth?.(health); },
          onBoardSnapshot: (board, complete) => {
            if (closed || signal.aborted) return;
            capture.board = board;
            capture.state = complete ? "loaded" : "partial";
            opts.onBoardSnapshot?.(board, complete);
          },
        }), coachRemainingBudgetMs(requestStartedAtMs, budgetMs), opts.signal);
      closed = true;
      const terminal = opts.signal.aborted ? "cancelled" : result.timedOut ? "timed_out" : "completed";
      const picks = opts.signal.aborted ? [] : result.picks;
      finish(picks, terminal, result.propFunnel);
      if (terminal === "timed_out" && picks.length === 0) {
        return finishTiming({ ...result, ...timeoutDetails(result.timing ?? observedTiming), picks });
      }
      return finishTiming({ ...result, picks, note: result.note.startsWith("Research only.")
        ? result.note : `${intro}\n\nReturned ${picks.length} of ${target} requested legs.\n${describeShortfall({ requested: target, delivered: picks.length, includeProps: false,
          researchReasons: [result.note || "No verified quotes with research evidence were available."],
        })}` });
    } catch (error) {
      closed = true;
      finish([], opts.signal.aborted ? "cancelled" : error instanceof CoachWorkTimeout ? "timed_out" : "error");
      if (!(error instanceof CoachWorkTimeout)) throw error;
      return finishTiming({ picks: [], scan: null, timedOut: true, propPoolSize: capture.board?.propPool?.length ?? 0,
        ...timeoutDetails(observedTiming) });
    } finally {
      closed = true;
      releaseAudit();
      release();
    }
  }
  const researchUnlocked = opts.researchTesterUnlocked === true;
  return runWithResearchTesterUnlockAsync(researchUnlocked, async () => {
  const release = coachContextWarmer.beginForeground();
  const releaseAudit = beginCoachPropAuditForeground();
  opts = { ...opts, reliabilityRequestId: opts.reliabilityRequestId || `candidate-audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
  reportCoachRequestStart(opts.reliabilityRequestId!, classifySportCategoryFromAsk(opts.askText ?? ""),
    opts.requestStartedAtMs ?? Date.now());
  const uploadToken = beginCoachCandidateUpload(opts.reliabilityRequestId!);
  const tracking = createCandidateTracking(opts.reliabilityRequestId!, Math.max(1, Math.min(opts.requestedLegs || 6, 15)));
  const audit = trackCandidateAudit(createCoachPropAudit(opts.reliabilityRequestId!), tracking);
  const reportCandidateTerminal = (picks: readonly ParsedPick[], terminal: "completed" | "timed_out" | "cancelled" | "error") => {
    try { reportCoachCandidates(tracking.finish(picks, terminal), uploadToken); } catch { /* Observability cannot break delivery. */ }
  };
  const terminalTarget = Math.max(1, Math.min(opts.requestedLegs || 6, 15));
  const terminalConstraint = parseCoachAskMarketConstraint(opts.askText);
  const terminalGameCap = legsPerGameCapForAsk(terminalTarget, {
    gameLinesOnly: terminalConstraint.gameLinesOnly && !terminalConstraint.propsOnly,
    maxGames: terminalConstraint.maxGames,
    collegeTeamMarketStacks: askAllowsCollegeTeamMarketStacks(opts.askText),
  });
  let terminalCaps = shouldActivateSingleEventSeating(opts.askText) ? singleEventCapsForTarget(terminalTarget) : null;
  const heldSpreads = new Map<string, string>();
  const heldTotals = new Map<string, string>();
  const capsHit = new Set<string>();
  const unboundGames = new Set<string>();
  const gameLineDecisions = new Map<string, string>();
  let moneylinesReached = false;
  let boardCounts: { eligible: number; held: number; capped: number; checked: number } | undefined;
  const recordGameLine = (pick: ParsedPick, reason: string) => {
    if (closed) return;
    if (marketFamily(pick.market ?? "").endsWith("moneyline")) moneylinesReached = true;
    gameLineDecisions.set(JSON.stringify([pick.sport, pick.eventId ?? pick.game, pick.market, pick.pick]), reason);
  };
  const recordGameLineBoard = (eligible: number, held: number, capped: number) => {
    if (!closed) boardCounts = { eligible, held, capped, checked: 0 };
  };
  const gameLineProgress = () => {
    return { ...summarizeCoachGameLineDecisions([...gameLineDecisions.values()]),
      moneylinesReached, held: boardCounts?.held, capped: boardCounts?.capped,
      unscoredAtCutoff: boardCounts ? Math.max(0, boardCounts.eligible - boardCounts.checked) : undefined };
  };
  const recordCheckLine = (pick: ParsedPick) => {
    if (!pick.pick || !pick.game) return;
    const lines = coachTotalIsUncalibrated(pick) ? heldTotals : heldSpreads;
    const game = pick.game.trim().toLowerCase();
    if (!lines.has(game)) lines.set(game, `${pick.game} · ${pick.pick}`);
  };
  const propBoardStatus: { health?: CoachPropBoardHealth } = {};
  let propScanProgress: import("../boardMarketScanner.ts").CoachPropScanProgress | undefined;
  const cutoffPhase = (timing?: CoachRequestTiming) => {
    if (timing?.timeoutReason === "load_deadline" || timing?.pendingOperation === "load" || !timing?.loadMs) {
      return capture.state === "partial" && !terminalConstraint.gameLinesOnly
        ? "loading player props and alt lines"
        : "loading odds and schedule";
    }
    if (timing.pendingOperation === "context" || timing.timeoutReason === "context_deadline") return "preparing matchup context";
    if (timing.pendingOperation === "props_only") return "evaluating player props";
    if (timing.pendingOperation === "finalization" || timing.timeoutReason === "finalization_deadline") return "assembling the ticket";
    return propScanProgress?.phase ?? "evaluating game lines";
  };
  const deliveryStatus = (returned = lastQualified.length, timing?: CoachRequestTiming, timedOut = false) => {
    const loaded = (capture.board?.realOdds?.length ?? 0) + (capture.board?.propPool?.length ?? 0);
    const screened = (boardCounts?.checked ?? 0) + (propScanProgress?.screened ?? 0);
    return [
      propBoardPauseMessage(propBoardStatus.health),
      `${loaded.toLocaleString()} lines loaded · ${screened.toLocaleString()} lines screened · ${propScanProgress?.simulated ?? 0} prop candidates simulated · ${returned} legs qualified for this ticket`,
      timedOut ? `Phase at cutoff: ${cutoffPhase(timing)}.` : "",
    ].filter(Boolean).join("\n");
  };
  const withDeliveryNotes = (note: string, returned: number, timedOut = false, timing?: CoachRequestTiming) => {
    const heldCount = heldSpreads.size + heldTotals.size;
    const propPause = propBoardPauseMessage(propBoardStatus.health);
    const unboundExample = returned < terminalTarget && unboundGames.size
      ? `Could not match ${unboundGames.size} games to ESPN. ${[...unboundGames].slice(0, 3).join(", ")}${unboundGames.size > 3 ? ", and others" : ""}.`
      : "";

    if (returned === 0 && timedOut) {
      const progress = gameLineProgress();
      return [
        progress.scored > 0 || (propScanProgress?.simulated ?? 0) > 0
          ? "Stopped at time budget. No evaluated legs qualified before cutoff."
          : "Stopped at time budget before any legs could be evaluated.",
        [
          progress.held ? `${progress.held} spread and total sides held.` : "",
          progress.capped ? `${progress.capped} alternate or period sides skipped by the per-game cap.` : "",
          `Moneylines ${moneylinesReached ? "reached" : "not reached"}.`,
          progress.rejected ? `First rejection for ${progress.rejected} of ${progress.evaluated} evaluated sides: ${progress.firstRejections.join(", ")}.` : "",
        ].filter(Boolean).join(" "),
        unboundExample,
        propPause || `Time ran out while ${cutoffPhase(timing)}. Retry this ticket to use the same request.`,
      ].join("\n");
    }
    return [
      note,
      returned < terminalTarget && !terminalConstraint.propsOnly && (terminalConstraint.gameLinesOnly || heldCount > 0)
        ? "Spread and total legs are held pending calibration. Moneyline model edge is limited to 15 percentage points, or 10 points at plus money."
        : "",
      returned < terminalTarget && expiredQuotes ? "Some odds were too old or had no verified timestamp. Try again after the board refreshes." : "",
      unboundExample,
      propPause && returned === 0 ? "Try again after player props return." : "",
      returned < terminalTarget && capsHit.size
        ? `Five-leg market limits reached for ${[...capsHit].join(", ")}.`
        : "",
    ].filter(Boolean).join("\n\n");
  };
  let expiredQuotes = false;
  let jitQuotes: JitQuoteMap = new Map();
  let indexedPool: CoachTimingBoard["propPool"];
  let lookupProp = createExactPropPoolLookup<PropPoolEntry>([]);
  function applyQuoteAge(pick: ParsedPick): ParsedPick & { maxQuoteAgeMinutes: number } {
    const board = capture.board;
    const pool = board?.rawPropPool ?? board?.propPool;
    if (pool !== indexedPool) {
      lookupProp = createExactPropPoolLookup(pool ?? []);
      indexedPool = pool;
    }
    const gameQuote = (selection: string, market: string, odds: number) =>
      pick.startsAt && board?.realOdds?.find(row => row.sport === pick.sport &&
        row.game === pick.game && row.market === market && row.pick === selection &&
        row.odds === odds && row.startsAt === pick.startsAt);
    const quote = pick.isProp ? lookupProp(pick) : gameQuote(pick.pick, pick.market, pick.odds);
    const jit = pick.isProp ? jitQuotes.get(jitPickKey(pick)) : undefined;
    const fresh = jit && jit !== "moved" ? jit : undefined;
    const sourceUpdatedAt = fresh ? fresh.sourceUpdatedAt : quote ? quote.sourceUpdatedAt : pick.sourceUpdatedAt;
    const maxQuoteAgeMinutes = coachQuoteMaxAgeMinutes(pick.market, pick.isProp, pick.propIsAlt, pick.startsAt);
    const freshRung = (rung: NonNullable<ParsedPick["simAltLines"]>[number] | NonNullable<NonNullable<ParsedPick["altOptions"]>["cushion"]>) => {
      const market = rung.market ?? pick.market;
      const alternateQuote = pick.isProp
        ? pick.eventId && pick.athleteId && pick.propMarketKey
          ? lookupProp({ ...pick, propLine: rung.line, propSide: rung.side, odds: rung.odds })
          : undefined
        : gameQuote(rung.pick, market, rung.odds);
      return !coachQuoteRejection({ market, propIsAlt: true, sourceUpdatedAt: alternateQuote ? alternateQuote.sourceUpdatedAt : undefined,
        maxQuoteAgeMinutes: coachQuoteMaxAgeMinutes(market, pick.isProp, true, pick.startsAt) });
    };
    const altOptions = pick.altOptions ? { ...pick.altOptions } : undefined;
    if (altOptions) {
      for (const type of ["cushion", "value", "highConfidence"] as const) {
        const rung = altOptions[type];
        if (rung && !freshRung(rung)) delete altOptions[type];
      }
    }
    const aged = { ...pick, odds: fresh ? fresh.price : pick.odds, sourceUpdatedAt, maxQuoteAgeMinutes, altOptions,
      simAltLines: pick.simAltLines?.filter(freshRung) };
    tracking.linkRepriced(pick, aged);
    return aged;
  }
  const ticketDrop = (pick: ParsedPick, reason: string) =>
    audit.observe(pick, "delivery_blocked", `ticket_constraint:${reason}`, { finalGate: "ticket_constraint" });
  const safePicks = (picks: ParsedPick[]) => applyDeliveryGroundingGate({
    enforceLongTicketLimits: terminalTarget >= 15,
    target: terminalTarget, legsPerGameCap: terminalCaps?.maxGameEventLines ?? terminalGameCap,
    maxPropsPerGameCap: terminalCaps?.maxProps,
    onRejected: (pick, reason) => {
      if (reason.startsWith("game_market_family_cap:")) capsHit.add(reason.split(":")[1]!);
      ticketDrop(pick, reason);
    },
    picks: dedupePicksByMarketLadder(recordFilteredSeats(picks, filterPicksByAskMarketConstraint(picks, terminalConstraint),
      audit, "requested_market_scope").map(applyQuoteAge).filter(p => {
    const issues = audit.deliveryIssues(p);
    if (p.isProp && jitQuotes.get(jitPickKey(p)) === "moved") issues.push("quote_moved");
    const freshnessFailure = coachQuoteRejection(p);
    if (freshnessFailure) {
      expiredQuotes = true;
      issues.push(freshnessFailure);
    }
    // Early recovery and partial-return paths share the final quality authority.
    // Never trust an attached qualified stamp after the score/quote has changed.
    const quality = evaluateCoachQualification(p, { requestStyle: "normal" });
    const lineHold = coachLineHoldReason(p);
    if (lineHold === "check_line") recordCheckLine(p);
    if (lineHold) issues.push(lineHold);
    if (quality.status !== "qualified") issues.push(`quality_${quality.reason}`);
    if (p0UnvalidatedSimDecision(p)) issues.push("unvalidated_market");
    if (!Number.isFinite(p.odds) || p.odds === 0) issues.push("invalid_price");
    if (!issues.length) return true;
    audit.observe(p, "delivery_blocked", `delivery_blocked:${issues.join(",")}`, {
      finalGate: freshnessFailure ? "quote_freshness" : "final_quality_or_evidence",
      ledgerReason: freshnessFailure ?? issues[0],
    });
    return false;
  }), p => ticketDrop(p, "duplicate_market_ladder")),
  }).picks.map(pick => capCoachMoneylineGrade(capCoachPropGrade(pick)));
  const limitPartialMix = (picks: ParsedPick[]) => !satisfiesExplicitGamePropMix(opts.askText, picks)
    ? picks.slice(0, terminalTarget - 1)
    : picks;
  const requestStartedAtMs = opts.requestStartedAtMs ?? Date.now();
  const budgetMs = coachTotalRequestBudgetMs(terminalTarget);
  opts = { ...opts, reliabilityRequestId: opts.reliabilityRequestId || `greenfield-${requestStartedAtMs}` };
  let closed = false;
  let observedTiming: CoachRequestTiming | undefined;
  const capture: { board: CoachTimingBoard | null; state: "not_loaded" | "partial" | "loaded" } =
    { board: null, state: "not_loaded" };
  const logTiming = (timing: CoachRequestTiming | undefined, returnedLegs: number, perf?: CoachParlayBuildResult["perf"]) => {
    void recordCoachTimingBoard(opts.reliabilityRequestId!, {
      ...timing, ...opts.workPhases?.snapshot(), gameLineProgress: gameLineProgress(), scoredGameLines: gameLineProgress().scored, moneylinesReached, gameSimMs: perf?.gameSimMs, propSimMs: perf?.propSimMs,
      propBoard: propBoardStatus.health,
      requestedLegs: terminalTarget, returnedLegs, updateId: resolveCoachClientUpdateId(),
    }, capture.board, capture.state);
  };
  let lastQualified: ParsedPick[] = [];
  let lastCutoffCandidates: ParsedPick[] = [];
  let propPoolSize = 0;
  try {
    const result = await runCoachBounded(async signal => {
      const slateReuse: CoachSlateReuse = {};
      if (!researchUnlocked && terminalTarget === 2 && isAutomaticFreeCoachAsk(opts.askText)) {
        const opening = await runCoachOpeningPass({
          signal,
          remainingMs: coachRemainingBudgetMs(requestStartedAtMs, budgetMs),
          work: openingSignal => buildCoachParlayImpl({
            ...opts, signal: openingSignal, openingPass: true, slateReuse, requestStartedAtMs, propAudit: audit,
            onStatus: status => { if (!closed && !openingSignal.aborted) opts.onStatus?.(status); },
            onResolvedAsk: undefined, onReadyToScan: undefined, onPartialPicks: undefined,
            onGameLineBoard: recordGameLineBoard,
            onGameLineEvaluated: recordGameLine,
            onGameLinesChecked: count => { if (!openingSignal.aborted && boardCounts) boardCounts.checked += count; },
            onPropBoardHealth: health => { if (!openingSignal.aborted) propBoardStatus.health = health; },
          }),
          accept: probe => {
            const picks = safePicks(probe.picks);
            return canCompleteAutomaticSmallTicket({ enabled: true, target: terminalTarget, picks })
              ? { ...probe, picks, timedOut: false }
              : null;
          },
        });
        if (opening) {
          rememberParlayBuild(opening.picks);
          return { ...opening, deliveryStatus: deliveryStatus(opening.picks.length) };
        }
      }
      gameLineDecisions.clear();
      moneylinesReached = false;
      boardCounts = undefined;
      return buildCoachParlayImpl({
        ...opts, signal, requestStartedAtMs, propAudit: audit, slateReuse, onCheckLine: recordCheckLine, onGameLineEvaluated: recordGameLine,
        onGameLineBoard: recordGameLineBoard,
        onGameLinesChecked: count => { if (!closed && boardCounts) boardCounts.checked += count; },
        onTimingState: timing => {
          observedTiming = timing;
          opts.onTimingState?.(timing);
        },
        onPropBoardHealth: health => { propBoardStatus.health = health; },
        onPropScanProgress: progress => { if (!closed) propScanProgress = progress; },
        onCutoffCandidates: candidates => {
          if (closed || signal.aborted) return;
          const partial = limitPartialMix(safePicks(candidates));
          if (partial.length >= lastCutoffCandidates.length) lastCutoffCandidates = partial;
        },
        onUnboundGames: names => {
          if (!closed) for (const name of names) unboundGames.add(name);
        },
        onBoardSnapshot: (board, complete) => {
          if (!closed) { capture.board = board; capture.state = complete ? "loaded" : "partial"; }
        },
        onResolvedAsk: ask => {
          if (closed || signal.aborted) return;
          terminalCaps = shouldActivateSingleEventSeating(ask) ? singleEventCapsForTarget(terminalTarget) : null;
          opts = { ...opts, askText: ask };
          opts.onResolvedAsk?.(ask);
        },
        onStatus: status => { if (!closed) opts.onStatus?.(status); },
        onReadyToScan: info => { if (!closed) { propPoolSize = info.propPoolSize; opts.onReadyToScan?.(info); } },
        onPartialPicks: picks => {
          if (closed || signal.aborted) return;
          for (const pick of picks) audit.observe(pick, "grading", "qualified_for_staging");
          const scoped = limitPartialMix(safePicks(picks));
          if (scoped.length >= lastQualified.length) lastQualified = scoped;
          if (satisfiesExplicitGamePropMix(opts.askText, scoped)) {
            opts.onPartialPicks?.(scoped, deliveryStatus());
          }
        },
      });
    }, coachRemainingBudgetMs(requestStartedAtMs, budgetMs), opts.signal);
    if (jitRefreshEnabled() && !opts.signal.aborted) {
      const remainingMs = coachRemainingBudgetMs(requestStartedAtMs, budgetMs);
      if (remainingMs >= JIT_MIN_REMAINING_MS) {
        const aged = [...result.picks, ...(result.timedOut ? [...lastQualified, ...lastCutoffCandidates] : [])].map(applyQuoteAge);
        jitQuotes = await refreshQualifiedQuotes(aged, { signal: opts.signal, timeoutMs: remainingMs - 1_000 });
      }
    }
    for (const pick of result.picks) audit.observe(pick, "grading", "qualified_for_staging");
    const scopedPicks = safePicks(result.picks);
    const mixUnavailable = scopedPicks.length > 0 && !satisfiesExplicitGamePropMix(opts.askText, scopedPicks);
    const buffered = result.timedOut ? safePicks(lastQualified.length >= lastCutoffCandidates.length
      ? lastQualified : lastCutoffCandidates) : [];
    const picks = result.timedOut
      ? limitPartialMix(buffered.length > scopedPicks.length ? buffered : scopedPicks)
      : (mixUnavailable ? [] : scopedPicks);
    if (mixUnavailable && !result.timedOut) for (const pick of scopedPicks) ticketDrop(pick, "requested_game_prop_mix");
    reportCandidateTerminal(picks, opts.signal.aborted ? "cancelled" : result.timedOut ? "timed_out" : "completed");
    audit.finish(picks, opts.signal.aborted ? "cancelled" : result.timedOut ? "timed_out" : "completed", report => { void persistCoachPropAudit(report); });
    const deliveryReason = expiredQuotes
      ? "Some candidates had stale odds or lacked a verified quote timestamp."
      : "Some candidates did not pass final delivery checks.";
    const note = result.timedOut && picks.length < terminalTarget
      ? coachTimeBudgetNote(picks.length, terminalTarget)
      : mixUnavailable ? `${result.timedOut ? "Scoring reached its time limit before the scan finished. " : ""}The requested game-line/player-prop mix did not produce qualifying picks from both categories. No mixed ticket was built.` : picks.length < result.picks.length ? `Returned ${picks.length} of ${Math.max(1, Math.min(opts.requestedLegs || 6, 15))} requested picks. ${deliveryReason}` : result.note;
    const endResponse = opts.workPhases?.begin("responseMs");
    const response = {
      ...result,
      picks,
      deliveryStatus: deliveryStatus(picks.length, result.timing, result.timedOut),
      heldLines: { spreads: [...heldSpreads.values()], totals: [...heldTotals.values()] },
      note: withDeliveryNotes(researchUnlocked ? appendResearchDisclaimer(note) : note, picks.length, result.timedOut, result.timing),
    };
    endResponse?.();
    logTiming(result.timing, picks.length, result.perf);
    return response;
  } catch (e) {
    closed = true;
    if (e instanceof CoachWorkTimeout) {
      const picks = safePicks(lastQualified.length >= lastCutoffCandidates.length ? lastQualified : lastCutoffCandidates);
      const timing = observedTiming ?? createCoachRequestTiming({ requestStartedAtMs, budgetMs });
      timing.timedOut = true;
      timing.timeoutReason = "absolute_budget";
      finalizeCoachRequestTiming(timing);
      reportCandidateTerminal(picks, "timed_out");
      audit.finish(picks, "timed_out", report => { void persistCoachPropAudit(report); });
      const timeoutNote = picks.length < terminalTarget ? coachTimeBudgetNote(picks.length, terminalTarget) : "";
      const endResponse = opts.workPhases?.begin("responseMs");
      const response = {
        picks,
        deliveryStatus: deliveryStatus(picks.length, timing, true),
        heldLines: { spreads: [...heldSpreads.values()], totals: [...heldTotals.values()] },
        note: withDeliveryNotes(researchUnlocked ? appendResearchDisclaimer(timeoutNote) : timeoutNote, picks.length, true, timing),
        scan: null,
        timedOut: true,
        propPoolSize,
        timing,
        reliabilityRequestId: opts.reliabilityRequestId,
      };
      endResponse?.();
      logTiming(timing, picks.length);
      reportCoachScanReliability({
        requestId: opts.reliabilityRequestId || `greenfield-${requestStartedAtMs}`,
        sportCategory: classifySportCategoryFromAsk(opts.askText ?? ""),
        requestedLegCount: terminalTarget, returnedLegCount: picks.length,
        picks, timedOut: true, deliveryCommitted: false,
        ...opts.workPhases?.snapshot(),
        durationMs: timing.totalMs, timeoutReason: "absolute_budget",
        loadMs: timing.loadMs, enrichmentMs: timing.contextMs, scanMs: timing.scanMs,
        finalizationMs: timing.finalizationMs, pendingOperation: timing.pendingOperation,
        lastCompletedPhase: timing.lastCompletedPhase,
        rootCause: "absolute_budget", realOddsAvailable: picks.length ? true : null,
      });
      return response;
    }
    reportCandidateTerminal([], opts.signal.aborted ? "cancelled" : "error");
    audit.finish([], opts.signal.aborted ? "cancelled" : "error", report => { void persistCoachPropAudit(report); });
    throw e;
  } finally { closed = true; releaseAudit(); release(); }
  });
}


