export type CoachQuoteEvidenceFailure =
  | "opponent_model_unsupported"
  | "opponent_history_too_short"
  | "opponent_binding_failed"
  | "opponent_evidence_warming"
  | "evidence_not_loaded";

export type CoachQuoteExclusion = CoachQuoteEvidenceFailure
  | "out_of_scope_sport" | "excluded_team" | "request_team_scope" | "request_market_type" | "duplicate_market_ladder"
  | "screening" | "duplicate_quote" | "dedup" | "quote_expired" | "quote_timestamp_unverified"
  | "edge" | "calibration_hold" | "grade_floor" | "recommendation_gate" | "grading_signals" | "correlation" | "player_cap" | "game_cap"
  | "binding" | "grounding" | "confidence" | "exposure" | "scoring_failed" | "deadline";

type FetchExclusion = "duplicate_quote" | "wrong_team" | "threshold_unavailable";

export type CoachQuoteGate = "screening" | "evidence" | "simulation" | "scoring" | "dedup" | "grading" | "freshness" | "correlation" | "caps" | "final" | "edge";

type Disposition = "seated" | "qualified_not_seated" | CoachQuoteExclusion | FetchExclusion;
type RepeatedGate = "correlation" | "player_cap" | "game_cap";
type QuoteLine = {
  sport: string;
  marketType: string;
  lineKind: "main" | "alternate";
};

type QuoteState = {
  quoteId: string;
  line: QuoteLine;
  decisions: Map<number, Map<RepeatedGate, "pass" | "excluded">>;
  latestPass: number;
  stage: string;
  gates: Map<CoachQuoteGate, string>;
  groupId?: string;
  drawId?: string;
  proposed?: { pass: number; disposition: Disposition };
  terminal?: { pass: number; disposition: Disposition };
};

export function createCoachQuoteLedger(requestId: string) {
  const quotes = new Map<string, QuoteState>();
  let closed = false;
  let pass = 0;
  function pending(quoteId: string): QuoteState {
    if (closed) throw new Error("Coach quote ledger is closed");
    const quote = quotes.get(quoteId);
    if (!quote) throw new Error(`Unknown Coach quote: ${quoteId}`);
    if (quote.terminal) throw new Error(`Coach quote already has a terminal disposition: ${quoteId}`);
    return quote;
  }
  const sourceOccurrences = new Map<string, string>();
  function ingest(line: QuoteLine): string {
    if (closed) throw new Error("Coach quote ledger is closed");
    const quoteId = `${requestId}:${quotes.size + 1}`;
    quotes.set(quoteId, { quoteId, line: { ...line }, decisions: new Map(), latestPass: 0, stage: "board_fetch", gates: new Map() });
    return quoteId;
  }
  return {
    get size() { return quotes.size; },
    nextPass() { return ++pass; },
    canSeat(quoteId: string) {
      const quote = quotes.get(quoteId);
      return !!quote && !quote.terminal;
    },
    recordGroup(quoteId: string | undefined, groupId: string) {
      if (quoteId && !closed) pending(quoteId).groupId = groupId;
    },
    recordDraw(quoteId: string | undefined, drawId: string | null) {
      if (quoteId && drawId && !closed) pending(quoteId).drawId = drawId;
    },
    ingest,
    beginIngestion() {
      const occurrences = new Map<string, number>();
      return (sourceKey: string, line: QuoteLine): string => {
        const occurrence = (occurrences.get(sourceKey) ?? 0) + 1;
        occurrences.set(sourceKey, occurrence);
        const occurrenceKey = JSON.stringify([sourceKey, occurrence]);
        const prior = sourceOccurrences.get(occurrenceKey);
        if (prior) return prior;
        const id = ingest(line);
        sourceOccurrences.set(occurrenceKey, id);
        return id;
      };
    },
    wasFilteredAtFetch(quoteId: string): boolean {
      const disposition = quotes.get(quoteId)?.terminal?.disposition;
      return disposition === "duplicate_quote" || disposition === "wrong_team" || disposition === "threshold_unavailable";
    },
    settleFetchExclusion(quoteId: string, disposition: FetchExclusion) {
      // The same provider response can be replayed by another request pass.
      const previous = quotes.get(quoteId)?.terminal;
      if (previous?.pass === 0 && previous.disposition === disposition) return;
      pending(quoteId).terminal = { pass: 0, disposition };
    },
    recordGate(quoteId: string | undefined, gate: CoachQuoteGate, outcome: string) {
      if (!quoteId || closed) return;
      const quote = pending(quoteId);
      quote.stage = gate;
      quote.gates.set(gate, outcome);
    },
    proposedDisposition(quoteId: string) {
      return quotes.get(quoteId)?.proposed?.disposition;
    },
    gateOutcome(quoteId: string, gate: CoachQuoteGate) {
      return quotes.get(quoteId)?.gates.get(gate);
    },
    provisional(quoteId: string, pass: number, gate: RepeatedGate, result: "pass" | "excluded") {
      const quote = pending(quoteId);
      if (!Number.isSafeInteger(pass) || pass < quote.latestPass) throw new Error("Stale Coach quote pass");
      quote.latestPass = pass;
      quote.stage = gate;
      let gates = quote.decisions.get(pass);
      if (!gates) quote.decisions.set(pass, gates = new Map());
      if (gates.has(gate)) throw new Error(`Repeated Coach quote gate in pass ${pass}: ${gate}`);
      gates.set(gate, result);
    },
    settle(quoteId: string, pass: number, disposition: Disposition) {
      const quote = pending(quoteId);
      if (!Number.isSafeInteger(pass) || pass < quote.latestPass) throw new Error("Stale Coach quote pass");
      quote.terminal = { pass, disposition };
    },
    propose(quoteId: string, pass: number, disposition: Disposition) {
      const quote = pending(quoteId);
      if (!Number.isSafeInteger(pass) || pass < quote.latestPass) throw new Error("Stale Coach quote pass");
      quote.latestPass = pass;
      quote.proposed = { pass, disposition };
    },
    settleProposals() {
      if (closed) throw new Error("Coach quote ledger is closed");
      for (const quote of quotes.values()) {
        if (!quote.terminal && quote.proposed?.pass === quote.latestPass) quote.terminal = quote.proposed;
      }
    },
    unsettledQuotes() {
      return [...quotes.values()].flatMap(quote =>
        quote.terminal ? [] : [{ quoteId: quote.quoteId, stage: quote.stage }],
      );
    },
    terminalRows() {
      return [...quotes.values()].flatMap(({ quoteId, line, terminal }) =>
        terminal ? [{ quoteId, ...line, ...terminal }] : [],
      );
    },
    snapshotFunnel() {
      const cohorts = new Map<string, ReturnType<typeof newFunnelCohort>>();
      const identities = new Map<string, { groups: Set<string>; draws: Set<string> }>();
      const unsettledQuotes: Array<{ quoteId: string; stage: string }> = [];
      for (const quote of quotes.values()) {
        const key = JSON.stringify(quote.line);
        let cohort = cohorts.get(key);
        if (!cohort) cohorts.set(key, cohort = newFunnelCohort(quote.line));
        let identity = identities.get(key);
        if (!identity) identities.set(key, identity = { groups: new Set(), draws: new Set() });
        if (quote.groupId) identity.groups.add(quote.groupId);
        if (quote.drawId) identity.draws.add(quote.drawId);
        cohort.distinctPlayerMarketSideGroups = identity.groups.size;
        cohort.simulationDraws = identity.draws.size;
        const { gates, terminal } = quote;
        const disposition = terminal?.disposition;
        cohort.quoteSidesReceivedByCoach++;
        if (gates.has("screening")) cohort.linesScreened++;
        if (gates.get("evidence") === "supported") cohort.registrySupported++;
        if (gates.get("evidence") === "supported") cohort.sufficientHistory++;
        if (gates.has("edge") || gates.get("grading") === "qualified") {
          if (!gates.has("edge")) cohort.passEdge++;
          if (gates.get("grading") === "qualified") cohort.passGradingSignals++;
        }
        if (disposition === "dedup" || disposition === "duplicate_quote" || disposition === "duplicate_market_ladder") cohort.removedByDedup++;
        if (disposition === "quote_expired" || disposition === "quote_timestamp_unverified") cohort.removedByQuoteAge++;
        if (disposition === "correlation") cohort.removedByCorrelation++;
        if (disposition === "player_cap") cohort.removedByPlayerCap++;
        if (disposition === "game_cap") cohort.removedByGameCap++;
        if (quote.line.lineKind === "alternate") cohort.ladderRungs++;
        const simulated = gates.get("simulation") === "completed";
        if (simulated) cohort.simulated++;
        if (!disposition) {
          unsettledQuotes.push({ quoteId: quote.quoteId, stage: quote.stage });
        } else if (disposition === "seated" || disposition === "qualified_not_seated") {
          if (simulated) cohort.qualified++;
          if (disposition === "seated") cohort.finalLegs++;
        } else if (simulated) {
          cohort.simulatedExclusions[disposition] = (cohort.simulatedExclusions[disposition] ?? 0) + 1;
        }
      }
      closed = true;
      return { requestId, cohorts: [...cohorts.values()], unsettledQuotes };
    },
    finish() {
      if (closed) throw new Error("Coach quote ledger is closed");
      const rows = [...quotes.values()].map(quote => {
        if (!quote.terminal) throw new Error(`Coach quote lacks a terminal disposition: ${quote.quoteId}`);
        return { quoteId: quote.quoteId, ...quote.line, ...quote.terminal };
      });
      closed = true;
      return { requestId, rows };
    },
  };
}

export type CoachQuoteLedger = ReturnType<typeof createCoachQuoteLedger>;

function newFunnelCohort(line: QuoteLine) {
  return {
    unit: "quote_line" as const, ...line,
    quoteSidesReceivedByCoach: 0, linesScreened: 0, distinctPlayerMarketSideGroups: 0,
    registrySupported: 0, sufficientHistory: 0, simulated: 0, passEdge: 0, passGradingSignals: 0,
    removedByDedup: 0, removedByQuoteAge: 0, removedByCorrelation: 0, removedByPlayerCap: 0,
    removedByGameCap: 0, qualified: 0, finalLegs: 0, ladderRungs: 0, rungsSharingDraw: 0,
    simulationDraws: 0, simulatedExclusions: {} as Record<string, number>,
  };
}

export function finalizeCoachQuoteFunnel(
  ledger: CoachQuoteLedger,
  picks: readonly { coachQuoteId?: string }[],
) {
  const pass = ledger.nextPass();
  for (const pick of picks) {
    if (!pick.coachQuoteId || !ledger.canSeat(pick.coachQuoteId)) continue;
    ledger.recordGate(pick.coachQuoteId, "final", "seated");
    ledger.propose(pick.coachQuoteId, pass, "seated");
  }
  ledger.settleProposals();
  const seated = new Set(ledger.terminalRows().filter(row => row.disposition === "seated").map(row => row.quoteId));
  const seen = new Set<string>();
  const missingDeliveredLegs: number[] = [];
  picks.forEach(({ coachQuoteId }, index) => {
    if (!coachQuoteId || !seated.has(coachQuoteId) || seen.has(coachQuoteId)) missingDeliveredLegs.push(index + 1);
    else seen.add(coachQuoteId);
  });
  return { ...ledger.snapshotFunnel(), delivery: {
    returnedLegs: picks.length, seatedQuoteIds: [...seen], missingDeliveredLegs,
  } };
}
