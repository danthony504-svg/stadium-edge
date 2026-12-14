import assert from "node:assert/strict";
import test from "node:test";
import { buildCoachCandidateChunks } from "./coachCandidateUploadBatch.ts";
import type { CandidateReport, CandidateRow } from "./coachCandidateTracking.ts";

function side(candidateId: number, override: Partial<CandidateRow> = {}): CandidateRow {
  return { candidateId, kind: "prop", sport: "soccer", eventId: "21", athleteId: "22", market: "player_shots",
    selection: "", game: "", sportsbook: "Book", team: "HAM", side: "over", line: 2.5, odds: -120,
    qualified: false, observations: [{ stage: "grading", reason: "row_thin", finalGate: "opponent_evidence" }],
    omittedTransitions: 0, disposition: "excluded",
    opponentEvidence: { opponentTeamId: "12", mappingResult: "resolved", packState: "loaded",
      allowanceKey: "player_shots", rowLookup: "thin", sampleCount: 2, requiredMinimum: 3, reason: "row_thin" },
    ...override };
}
const report = (rows: CandidateRow[]): CandidateReport => ({ version: 1, requestId: "fixture", terminal: "completed",
  requested: 2, returned: 1, rows, omittedObservations: 0, coverage: "observed_pipeline_candidates" });

test("stores priority rows and aggregates mass evidence failures with at most 20 samples per gate and reason", () => {
  const low = Array.from({ length: 25 }, (_, i) => side(i + 1, { team: i % 2 ? "HAM" : "NY" }));
  const [chunk] = buildCoachCandidateChunks(report([
    ...low,
    side(26, { evidencePassed: true, opponentEvidence: undefined }),
    side(27, { disposition: "selected", qualified: true }),
    side(28, { observations: [{ stage: "delivery_blocked", reason: "stale", finalGate: "quote_freshness" }] }),
    side(29, { observations: [{ stage: "grading", reason: "overlap", finalGate: "ticket_constraint" }] }),
  ]));
  assert.deepEqual(chunk.rows.slice(0, 4).map(row => row.candidateKey), [27, 28, 29, 26]);
  assert.equal(chunk.rows.filter(row => row.sampled).length, 20);
  assert.equal(chunk.unsampledEvidence, 5);
  assert.deepEqual(chunk.aggregates.map(row => [row.team, row.count]), [["soccer:NY", 13], ["soccer:HAM", 12]]);
});

test("caps priority, groups and evidence samples with visible drop counters and reserves seats first", () => {
  const rows = Array.from({ length: 4001 }, (_, i) => side(i + 1, { evidencePassed: true }));
  rows.push(side(4002, { disposition: "selected", qualified: true }));
  for (let i = 0; i < 801; i++) rows.push(side(4003 + i, {
    market: `market_${i}`, observations: [{ stage: "grading", reason: `reason_${i}`, finalGate: "opponent_evidence" }],
  }));
  const chunks = buildCoachCandidateChunks(report(rows));
  assert.equal(chunks.length, 50);
  assert.equal(chunks[0].expectedEntries, 5000);
  assert.equal(chunks[0].rows[0].candidateKey, 4002);
  assert.equal(chunks[0].droppedPriorityRows, 2);
  assert.equal(chunks[0].droppedAggregateObservations, 1);
  assert.equal(chunks[0].unsampledEvidence, 601);
  assert.equal(chunks.flatMap(chunk => chunk.rows).filter(row => row.sampled).length, 200);
});
