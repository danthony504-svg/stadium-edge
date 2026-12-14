import type { CandidateReport } from "./coachCandidateTracking.ts";
import { shouldSendCrashReports } from "./crashReportingGate.ts";
/** Deferred, bounded diagnostics only. No simulations, provider calls or alerts. */
export function reportCoachCandidates(report: CandidateReport): void {
  if (!shouldSendCrashReports()) return;
  setTimeout(() => { void send(report); }, 0);
}
async function send(report: CandidateReport) {
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  if (!domain) return;
  const chunkSize = 100;
  const totalChunks = Math.max(1, Math.ceil(report.rows.length / chunkSize));
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(`https://${domain}/api/reliability/coach-candidates`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({
          version: 2, requestId: report.requestId, terminal: report.terminal, requested: report.requested,
          returned: report.returned, omittedObservations: report.omittedObservations, chunkIndex, totalChunks,
          rows: report.rows.slice(chunkIndex * chunkSize, (chunkIndex + 1) * chunkSize).map(row => {
            const last = row.observations.at(-1)!;
            const seated = row.disposition === "selected";
            const qualificationOnly = row.qualified && last.reason === "qualified_for_staging";
            return { candidateKey: row.candidateId, stage: last.stage,
              finalGate: qualificationOnly ? "seating" : last.finalGate,
              reason: qualificationOnly ? "qualified_no_seat_observed" : last.reason,
              qualified: row.qualified, seated, sport: row.sport,
              eventId: row.eventId, athleteId: row.athleteId, market: row.market, side: row.side,
              sportsbook: row.sportsbook, line: row.line, odds: row.odds,
              opponentEvidence: row.opponentEvidence ? {
                ...row.opponentEvidence, allowanceKey: row.opponentEvidence.allowanceKey.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 96),
              } : null };
          }),
        }),
      });
      if (!response.ok) return; // No retry storm; partial chunks stay explicit.
    } catch { return; } finally { clearTimeout(timer); }
  }
}
