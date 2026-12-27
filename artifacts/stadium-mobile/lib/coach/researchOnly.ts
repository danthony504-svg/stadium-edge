import { aiResearchEventForGame } from "./aiResearchContext.ts";
import { createAiResearchRanker } from "./aiResearchRanking.ts";
import { describeShortfall, type ShortfallInput } from "../coachShortfallReason.ts";
import type { ParsedPick } from "../../components/PickCard.tsx";
import type { EspnGame, InjuryTeam, MatchupHistoryEntry, OddsGame, PropPoolEntry } from "../api.ts";
import { applyDeliveryGroundingGate } from "../coachDeliveryGrounding.ts";
import { allowanceRowsForAudit, opponentPackNotChecked, opponentPackPending, oppDefensePackForOpponent, type FootballOppDefenseMap } from "../footballOppDefenseContext.ts";
import type { CoachPropAudit, PropAuditDetail } from "../coachPropAudit.ts";
import type { CoachOpponentEvidenceDiagnostic } from "../coachOpponentEvidenceDiagnostic.ts";
import { findPlayerInjury, injuryTone, injuriesForMatchup, teamNameMatches } from "../injuries.ts";
import { researchRoleEvidence, researchEvidenceParagraph } from "./researchEvidencePresentation.ts";
import { researchPositionEvidence } from "./researchPositionEvidence.ts";
import { hasOpponentMarketEvidence } from "../opponentMarketGate.ts";
import { maxLegsPerGame, parlayCorrelationPenalty } from "../parlayCorrelationScore.ts";
import type { PlayerHistorySlice } from "../pickScoreContext.ts";
import { hasCompletePropProviderProvenance } from "../propProviderProvenance.ts";
import { parsedPickFromPoolEntry } from "../propSelection.ts";
import { computeAmbiguous, gameValueForMarket } from "../propStats.ts";
import { marketSupportsSimulation } from "../simMarketSupport.ts";
import { coachQuoteMaxAgeMinutes, coachQuoteRejection, quoteAgeMinutes } from "./quoteFreshness.ts";

import { researchEventBindings, verifiedResearchPropBinding, researchEventKey } from "./researchBindings.ts";

export const DEFAULT_RESEARCH_PROP_CEILING = 6;

/** Default seat cap scales with the usable slate; explicit lower caps still apply. */
export function researchPropCap(target: number, eventCount: number, explicitCap?: number): number {
  const configured = Number(process.env.EXPO_PUBLIC_COACH_PER_GAME_PROP_CEILING);
  const ceiling = Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_RESEARCH_PROP_CEILING;
  const explicit = explicitCap != null && Number.isSafeInteger(explicitCap) && explicitCap > 0 ? explicitCap : ceiling;
  return Math.max(1, Math.min(ceiling, explicit, Math.ceil(target / Math.max(1, eventCount))));
}

export const RESEARCH_RANKING_NOTICE = "This ranking does not measure value or price.";

export function coachResearchOnlyEnabled(): boolean {
  // No simulation path is available to Coach, even with the retired flag set.
  return true;
}

type RankedPick = {
  pick: ParsedPick;
  score: number;
  used: string[];
  thin: string[];
};

function loggedMinutes(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const match = /^(\d+):(\d{2})$/.exec(String(value));
  const minutes = match ? Number(match[1]) + Number(match[2]) / 60 : Number(value);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

const MIN_RESEARCH_GAMES = 5;

function venueForm(value: unknown) {
  if (!value || typeof value !== "object" || !("games" in value) || !("record" in value)) return null;
  const [wins, losses] = String(value.record).split("-").map(Number);
  if (typeof value.games !== "number" || !Number.isSafeInteger(value.games) || value.games < MIN_RESEARCH_GAMES ||
      !Number.isSafeInteger(wins) || !Number.isSafeInteger(losses) || wins < 0 || losses < 0 ||
      wins + losses !== value.games) return null;
  return { wins, games: value.games };
}

export function selectResearchTicket(opts: {
  target: number;
  audit?: CoachPropAudit;
  oddsGames: readonly OddsGame[];
  games: readonly EspnGame[];
  props: readonly PropPoolEntry[];
  history: Record<string, PlayerHistorySlice>;
  defense: FootballOppDefenseMap;
  injuries: Record<string, InjuryTeam[]>;
  matchups: Record<string, MatchupHistoryEntry>;
  moneylines: boolean;
  gameCap: number | null;
  propCap?: number;
  gameLineCap?: number;
  requireMix: boolean;
  maxGames?: number | null;
  preScreenDrops?: ReadonlyMap<string, number>;
  pregameBoard?: ShortfallInput["pregameBoard"];
  includeProps?: boolean;
  propFunnel?: ShortfallInput["propFunnel"];
  propWarning?: string;
  now?: number;
  /** Optional batch of cached source-linked reports; never an eligibility gate. */
  aiResearchContexts?: readonly unknown[];
}) {
  const now = opts.now ?? Date.now();
  const drops = new Map(opts.preScreenDrops);
  const reject = (reason: string) => drops.set(reason, (drops.get(reason) ?? 0) + 1);
  const observe = (pick: ParsedPick, stage: "grading" | "delivery_blocked" | "eligible", reason: string, detail?: PropAuditDetail) => {
    opts.audit?.observe(pick, stage, reason, detail);
  };
  const rejected = (pick: ParsedPick, reason: string, gate: string, code = reason.replaceAll(" ", "_"), detail?: PropAuditDetail) => {
    reject(reason);
    observe(pick, gate === "quote_freshness" || gate === "ticket_constraint" ? "delivery_blocked" : "grading", code, { ...detail, finalGate: gate });
  };
  const bindings = researchEventBindings(opts.oddsGames, opts.games, now);
  const verifiedProps = new Map<ParsedPick, string>();
  const ranker = createAiResearchRanker({rawContexts:opts.aiResearchContexts,bindings,props:opts.props,now});
  const riskPlayers = new Set<string>();
  let adjustedCandidates=0;

  function fresh(pick: ParsedPick, at = now) {
    if (!pick.startsAt || !(Date.parse(pick.startsAt) > at)) {
      rejected(pick, "event started or kickoff unverified", "event_scope", "event_started_or_unverified");
      return false;
    }
    if (quoteAgeMinutes(pick.sourceUpdatedAt, at) === null) {
      rejected(pick, "unverified quote timestamp", "quote_freshness", "quote_timestamp_unverified");
      return false;
    }
    const maxQuoteAgeMinutes = coachQuoteMaxAgeMinutes(pick.market, pick.isProp, pick.propIsAlt, pick.startsAt, at);
    const reason = coachQuoteRejection({ ...pick, maxQuoteAgeMinutes }, at);
    if (reason) rejected(pick, "stale quote", "quote_freshness", reason);
    return !reason;
  }

  const ranked: RankedPick[] = [];
  for (const row of opts.props) {
    const bound = verifiedResearchPropBinding(row, bindings);
    const pick = parsedPickFromPoolEntry(row);
    const market = row.marketKey?.replace(/_alternate$/, "") ?? "";
    if (!marketSupportsSimulation(market, { isProp: true, sport: row.sport })) {
      rejected(pick, "unsupported market", "market_scope"); continue;
    }
    if (!bound) {
      rejected(pick, "unverified prop or event binding", "mapping", "mapping_failed", { opponentEvidence: { opponentTeamId: null, mappingResult: "unresolved", packState: "missing", allowanceKey: market, rowLookup: "not_checked", sampleCount: null, requiredMinimum: MIN_RESEARCH_GAMES, reason: "mapping_failed" } });
      continue;
    }
    pick.startsAt = bound.game.startsAt;
    if (!fresh(pick)) continue;
    if (!hasCompletePropProviderProvenance(pick)) {
      rejected(pick, "unverified prop provenance", "provider_provenance"); continue;
    }

    const home = row.playerTeamId === bound.game.homeTeamId;
    const opponent = home ? bound.game.awayTeamId : bound.game.homeTeamId;
    const sport = bound.game.sport;
    const pack = oppDefensePackForOpponent({ sport, opponentTeamId: opponent, map: opts.defense })
      ?? allowanceRowsForAudit(opts.defense, sport, opponent);
    const rows = pack?.opponentMarkets?.filter(item => item.market === market) ?? [];
    const allowance = rows.find(item => item.sampleSize >= MIN_RESEARCH_GAMES &&
      hasOpponentMarketEvidence(sport, market, [item], now));
    const samples = rows.map(item => item.sampleSize).filter(Number.isSafeInteger);
    const sampleCount = allowance?.sampleSize ?? (samples.length ? Math.max(...samples) : null);
    const packState = !pack?.opponentMarkets?.length && opponentPackPending(opts.defense, sport, opponent)
      ? "pending" : pack ? "loaded" : "missing";
    const reason = packState === "pending" ? "pack_pending" : packState === "missing" ? "pack_missing"
      : sampleCount !== null && sampleCount < MIN_RESEARCH_GAMES ? "row_thin" : "row_missing";
    const evidence: CoachOpponentEvidenceDiagnostic = {
      opponentTeamId: opponent, mappingResult: "resolved", packState, allowanceKey: market,
      rowLookup: packState !== "loaded" ? "not_checked" : allowance ? "usable" : reason === "row_thin" ? "thin" : rows.length ? "unusable" : "missing",
      sampleCount, requiredMinimum: MIN_RESEARCH_GAMES, reason: allowance ? "usable" : reason,
    };
    if (!allowance) {
      const unchecked = opponentPackNotChecked(opts.defense, sport, opponent);
      rejected(pick, unchecked ? "opponent data not checked within request budget"
        : reason === "row_thin" ? "opponent matchup sample under 5 games"
        : reason === "pack_pending" ? "opponent data still loading"
        : reason === "pack_missing" ? "opponent data unavailable" : "missing exact-market matchup evidence",
        "opponent_evidence", unchecked ? "pack_not_checked" : reason, { opponentEvidence: evidence });
      continue;
    }
    opts.audit?.recordOpponentEvidence?.(pick, evidence);

    const history = opts.history[`${row.player}#${row.athleteId}`];
    if (!history) { rejected(pick, "recent history not available to evaluation", "recent_form", "history_unavailable"); continue; }
    const ambiguous = computeAmbiguous(history.labels);
    // Repeated feed rows do not count as independent games. Without an event
    // identity in this slice, conservatively count at most one row per UTC day.
    const distinct = new Set<string>();
    const form = (history?.recent ?? [])
      .map(game => ({
        at: Date.parse(game.date ?? ""),
        value: gameValueForMarket(market, game.stats ?? {}, ambiguous),
        minutes: loggedMinutes(game.stats?.MIN),
        stats: game.stats ?? {},
      }))
      .filter((game): game is { at: number; value: number; minutes: number | null; stats: Record<string, unknown> } =>
        Number.isFinite(game.at) && game.at < now && game.value != null && Number.isFinite(game.value))
      .filter(game => {
        const day = new Date(game.at).toISOString().slice(0, 10);
        if (distinct.has(day)) return false;
        distinct.add(day);
        return true;
      });
    if (form.length < MIN_RESEARCH_GAMES) { rejected(pick, "fewer than 5 verified recent stat rows", "recent_form"); continue; }
    const line = pick.propLine!;
    const direction = row.side === "Over" ? 1 : -1;
    const hits = form.filter(game => direction * (game.value - line) > 0).length;
    if (hits * 2 <= form.length) { rejected(pick, "recent form does not support the side", "recent_form"); continue; }

    const team = home ? bound.game.homeTeam : bound.game.awayTeam;
    const teamAbbr = (home ? bound.game.homeAbbr : bound.game.awayAbbr) ?? row.teamAbbr;
    const reports = injuriesForMatchup(opts.injuries[sport], [team, teamAbbr].filter((name): name is string => !!name));
    const lookup = findPlayerInjury(reports, row.player, row.athleteId);
    const injury = lookup.status === "found" ? lookup.entry : null;
    const tone = injury ? injuryTone(injury.status) : null;
    if (tone === "out") { rejected(pick, "player unavailable", "availability"); continue; }
    const positional = researchPositionEvidence({ sport, opponentId: opponent, position: row.position,
      market, line, side: row.side, defense: pack, cutoff: now, minimumGames: MIN_RESEARCH_GAMES });
    if (positional.conflicts) { rejected(pick, "verified position matchup conflicts with selected side", "matchup"); continue; }
    const used = [
      `posted ${row.side} ${line} at ${row.odds} (${row.sportsbook})`,
      `recent form ${hits}/${form.length} on the selected side of this line`,
      ...positional.used,
      `opponent ${allowance.scope === "team_allowed" ? "allowance" : "offensive exposure"} ${Number(allowance.perGame.toFixed(2))}/game (${allowance.sampleSize} games, ${allowance.source}) — team-wide, not position-specific`,
    ];
    const thin: string[] = [];
    const minutes = form.flatMap(game => game.minutes != null && game.minutes > 0 ? [game.minutes] : []);
    const roleEvidence = researchRoleEvidence(sport, market, form, ambiguous);
    used.push(...roleEvidence.used);
    thin.push(...roleEvidence.thin);
    if (row.position) used.push(`roster position ${row.position}`);
    else thin.push("roster position unavailable");
    if (injury && injury.status.trim() && !/^unknown$/i.test(injury.status.trim())) used.push(`ESPN injury designation ${injury.status}`);
    else thin.push(lookup.status === "ambiguous" ? "ambiguous individual injury designation" : reports.length ? "no verified individual injury designation (not a confirmation of availability)" : "no verified individual injury designation (team report unavailable)");

    thin.push(...positional.thin);

    // Verified position history provides a bounded ranking adjustment once
    // the adverse-evidence gate and existing qualification floors are met.
    // Do not compare a team-wide allowance directly to an individual line.
    // The verified matchup sample contributes coverage, while direction
    // comes from the player's observed results at the posted threshold.
    const matchPoints = Math.min(1, allowance.sampleSize / 10);
    const rankRisk = ranker.adjust(row,bound,form,injury,market,ambiguous);
    if(rankRisk.penalty>0){
      adjustedCandidates++;
      riskPlayers.add(JSON.stringify([sport,row.athleteId]));
      used.push(...rankRisk.used);
      observe(pick,"grading","ai_research_corroborated_rank_caution",{finalGate:"research_evidence",historyGames:form.length});
    }
    const score = 100 * (hits - form.length / 2) / (form.length + 5) +
      matchPoints + positional.rankAdjustment + Math.min(1, minutes.length / 5) + (row.position ? 0.25 : 0) -
      (tone === "doubt" ? 3 : 0) - rankRisk.penalty;
    verifiedProps.set(pick, researchEventKey(bound));
    opts.audit?.recordVerifiedResearchBinding?.(pick);
    observe(pick, "grading", "qualified_for_staging", { finalGate: "research_evidence", historyGames: form.length });
    ranked.push({ pick, score, used, thin });
  }

  if (opts.moneylines) for (const { odds, game } of bindings.values()) {
    const label = `${game.awayTeam} @ ${game.homeTeam}`;
    const matchup = opts.matchups[label];
    const home = venueForm(matchup?.homeVenueForm);
    const away = venueForm(matchup?.awayVenueForm);
    const market = odds.markets.find(market => market.key === "h2h");
    if (!market) continue;
    for (const outcome of market.outcomes) {
      const isHome = teamNameMatches(outcome.name, odds.homeTeam);
      const isAway = teamNameMatches(outcome.name, odds.awayTeam);
      const book = outcome.books?.find(quote => quote.price === outcome.price && quote.book.trim());
      if (isHome === isAway || !book || !Number.isFinite(outcome.price) || Math.abs(outcome.price) < 100) {
        reject("unverified moneyline side or book");
        continue;
      }
      const pick: ParsedPick = { eventId: odds.id, sport: game.sport, game: label,
        startsAt: game.startsAt, market: "Moneyline", pick: outcome.name, odds: outcome.price,
        sportsbook: book.book, sourceUpdatedAt: outcome.sourceUpdatedAt };
      if (!fresh(pick)) continue;
      if (!home || !away || opts.games.filter(g => `${g.awayTeam} @ ${g.homeTeam}` === label).length !== 1) {
        rejected(pick, "missing verified venue matchup form or fewer than 5 games per side", "venue_form"); continue;
      }
      const own = isHome ? home : away;
      const opp = isHome ? away : home;
      const advantage = (own.wins + 1) / (own.games + 2) - (opp.wins + 1) / (opp.games + 2);
      if (advantage <= 0) { rejected(pick, "venue form does not support the side", "venue_form"); continue; }
      const reports = opts.injuries[game.sport] ?? [];
      const absences = (team: string) => reports.find(report => teamNameMatches(report.team, team))
        ?.entries.filter(entry => injuryTone(entry.status) === "out").length;
      const ownOut = absences(outcome.name);
      const oppOut = absences(isHome ? odds.awayTeam : odds.homeTeam);
      const used = [`posted moneyline ${outcome.price} (${book.book})`,
        `venue wins ${own.wins}/${own.games} versus opponent ${opp.wins}/${opp.games}`];
      const thin: string[] = [];
      if (ownOut == null || oppOut == null) thin.push("team injury coverage incomplete");
      else used.push(`ESPN listed out: ${ownOut} versus opponent ${oppOut}`);
      observe(pick, "grading", "qualified_for_staging", { finalGate: "research_evidence" });
      ranked.push({ pick, score: 30 * advantage + (ownOut != null && oppOut != null ? Math.sign(oppOut - ownOut) : 0), used, thin });
    }
  }

  const qualifiedPropEventCount = new Set(verifiedProps.values()).size;
  const usableEventCount = opts.maxGames != null
    ? Math.min(qualifiedPropEventCount, opts.maxGames) : qualifiedPropEventCount;
  const propCap = researchPropCap(opts.target, usableEventCount, opts.propCap);
  const eventKeyForPick = (pick: ParsedPick) => {
    const bound = bindings.get(JSON.stringify([pick.sport, pick.eventId]));
    return bound ? researchEventKey(bound) : JSON.stringify([pick.sport, pick.eventId]);
  };
  const seated: RankedPick[] = [];
  while (seated.length < opts.target && ranked.length) {
    const picks = seated.map(row => row.pick);
    const reserveOpposite = opts.requireMix && opts.target > 1 && seated.length === opts.target - 1 &&
      picks.every(pick => !!pick.isProp === !!picks[0]?.isProp);
    const priority = (row: RankedPick) => row.score - parlayCorrelationPenalty(row.pick, picks) -
      (reserveOpposite && !!row.pick.isProp === !!picks[0]?.isProp ? 1000 : 0);
    ranked.sort((a, b) => priority(b) - priority(a) );
    const candidate = ranked.shift()!;
    if (!fresh(candidate.pick, opts.now ?? Date.now())) continue;
    if (reserveOpposite && !!candidate.pick.isProp === !!picks[0]?.isProp) {
      rejected(candidate.pick, "requested mix unavailable", "ticket_constraint");
      break;
    }
    if (opts.maxGames != null) {
      const seatedGames = new Set(picks.map(eventKeyForPick));
      const candidateGame = eventKeyForPick(candidate.pick);
      if (seatedGames.size >= opts.maxGames && !seatedGames.has(candidateGame)) {
        rejected(candidate.pick, "requested game limit", "ticket_constraint"); continue;
      }
    }
    if (!candidate.pick.isProp && opts.gameLineCap != null &&
        picks.filter(pick => !pick.isProp).length >= opts.gameLineCap) {
      rejected(candidate.pick, "game-line cap", "ticket_constraint"); continue;
    }
    const result = applyDeliveryGroundingGate({
      picks, qualifiedCandidates: [candidate.pick], target: picks.length + 1,
      legsPerGameCap: maxLegsPerGame(opts.target, opts.gameCap),
      maxPropsPerGameCap: propCap,
      verifiedPlayerGameBinding: pick => verifiedProps.has(pick),
      verifiedPropEventKey: pick => verifiedProps.get(pick),
      enforceLongTicketLimits: opts.target >= 15,
      onRejected: (pick, reason) => rejected(pick, reason.replaceAll("_", " "), "ticket_constraint", reason),
    });
    if (result.picks.includes(candidate.pick)) seated.push(candidate);
  }

  const perGame = new Map<string, number>();
  for (const { pick } of seated) {
    const event = eventKeyForPick(pick);
    perGame.set(event, (perGame.get(event) ?? 0) + 1);
  }
  const sharedGame = [...perGame.values()].some(count => count >= 2);
  const correlationNote = sharedGame
    ? "Some legs share a game. Outcomes may be correlated; no combined win estimate is provided."
    : "";
  const capNote = seated.length < opts.target && drops.has("same game prop cap")
    ? `Per-game prop limit: ${propCap} qualified props per game; additional same-game props were held.`
    : "";
  const picks = seated.map(({ pick, used, thin }) => {
    const binding = bindings.get(JSON.stringify([pick.sport, pick.eventId]));
    return { ...pick, researchEvidence: { used, thin },
      aiResearchEvent: binding ? aiResearchEventForGame(binding.game) : undefined };
  });
  const detail = picks.map(researchEvidenceParagraph);
  const short = seated.length < opts.target
    ? `Returned ${seated.length} of ${opts.target} requested legs.\n\n${describeShortfall({ requested: opts.target, delivered: seated.length,
        includeProps: opts.includeProps ?? false, propFunnel: opts.propFunnel, propWarning: opts.propWarning, pregameBoard: opts.pregameBoard ? {
          ...opts.pregameBoard, maxLegsPerGame: (verifiedProps.size ? propCap : 0) +
            (opts.moneylines ? opts.gameLineCap ?? maxLegsPerGame(opts.target, opts.gameCap) : 0),
        } : undefined,
        researchReasons: drops.size ? [...drops].map(([reason, count]) => `${reason} (${count})`)
          : ["No verified quotes with research evidence were available."],
      })}`
    : "";
  return {
    picks,
    researchThinEvidenceCount: seated.filter(row => row.thin.length > 0).length,
    aiResearchRanking: { matchingReports: ranker.contextCount, adjustedCandidates, riskPlayers: riskPlayers.size },
    note: [`Research only. ${RESEARCH_RANKING_NOTICE}`, short, capNote, correlationNote,
      adjustedCandidates ? `AI research cross-check: ranked ${adjustedCandidates} qualified prop options lower across ${riskPlayers.size} player(s) due to corroborated availability or usage risks. Ranking heuristic only; no win probability.` : opts.aiResearchContexts !== undefined ? (ranker.contextCount ? "AI research: no corroborated ranking risks in the qualified prop options." : "AI research: no current matching ranking reports; existing evidence ranking used.") : "", ...detail].filter(Boolean).join("\n\n"),
  };
}
