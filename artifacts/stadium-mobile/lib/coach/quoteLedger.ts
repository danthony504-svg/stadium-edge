export type CoachQuoteEvidenceFailure =
  | "opponent_model_unsupported"
  | "opponent_history_too_short"
  | "opponent_binding_failed"
  | "opponent_evidence_warming"
  | "evidence_not_loaded";

export type CoachQuoteExclusion = CoachQuoteEvidenceFailure
  | "screening" | "duplicate_quote" | "dedup" | "quote_expired" | "quote_timestamp_unverified"
  | "edge" | "grading_signals" | "correlation" | "player_cap" | "game_cap"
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
  proposed?: { pass: number; disposition: Disposition };
  terminal?: { pass: number; disposition: Disposition };
};

export function createCoachQuoteLedger(requestId: string) {
  const quotes = new Map<string, QuoteState>();
  let closed = false;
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
