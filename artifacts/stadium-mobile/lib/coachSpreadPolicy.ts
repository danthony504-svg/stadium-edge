import type { ParsedPick } from "./pickCardModel.ts";
import { marketFamily } from "./altLinePool.ts";

type LinePick = {
  isProp?: boolean | null;
  market?: string | null;
  sport?: string | null;
  sportsbook?: string | null;
  odds?: number | null;
  edgePct?: number | null;
  scores?: { edgePct?: number | null } | null;
  finalAiScore?: { edgePct?: number | null; simHit?: number | null; rubric?: { composite?: number | null } | null } | null;
};

export function isCoachMoneyline(pick: LinePick): boolean {
  return !pick.isProp && marketFamily(pick.market ?? "").endsWith("moneyline");
}

function coachMoneylineEdgeOutlier(pick: LinePick): boolean {
  if (!isCoachMoneyline(pick)) return false;
  const odds = pick.odds ?? 0;
  const simHit = pick.finalAiScore?.simHit;
  const implied = odds > 0 ? 100 / (100 + odds) : -odds / (100 - odds);
  const modelEdge = odds && simHit != null && simHit >= 0 && simHit <= 1 ? (simHit - implied) * 100 : -Infinity;
  const edges = [pick.edgePct, pick.finalAiScore?.edgePct, pick.scores?.edgePct];
  const edge = Math.max(modelEdge, ...edges.filter((value): value is number => typeof value === "number" && Number.isFinite(value)));
  return edge > (odds > 0 ? 10 : 15) + 1e-9;
}

/** The moneyline recommendation grade is provisional until historical calibration. */
export function capCoachMoneylineGrade(pick: ParsedPick): ParsedPick {
  if (!isCoachMoneyline(pick)) return pick;
  const isAboveCap = (grade?: string | null) => /^(?:A[+-]?|B\+)$/.test(grade ?? "");
  const final = pick.finalAiScore;
  const scores = pick.scores;
  return {
    ...pick,
    finalAiScore: final && (isAboveCap(final.grade) || isAboveCap(final.rubric?.grade))
      ? { ...final, grade: isAboveCap(final.grade) ? "B" : final.grade,
          rubric: final.rubric && isAboveCap(final.rubric.grade) ? { ...final.rubric, grade: "B" } : final.rubric }
      : final,
    scores: scores && isAboveCap(scores.grade) ? { ...scores, grade: "B" } : scores,
  };
}

export function coachSpreadIsUncalibrated(pick: LinePick): boolean {
  return !pick.isProp && marketFamily(pick.market ?? "").endsWith("spread");
}

export function coachTotalIsUncalibrated(pick: LinePick): boolean {
  return !pick.isProp && marketFamily(pick.market ?? "").endsWith("total");
}

export function collegeCoachLegHasEvidence(pick: LinePick): boolean {
  return !/^(ncaaf|ncaab|cfb|cbb)$/i.test(pick.sport ?? "") ||
    Boolean(pick.sportsbook?.trim() && Number.isFinite(pick.finalAiScore?.rubric?.composite));
}

export function coachTimeBudgetNote(returned: number, target: number): string {
  return `Stopped at time budget. Returned ${returned} of ${target} qualified legs.`;
}


export function coachLineHoldReason(pick: LinePick): "check_line" | "moneyline_edge_outlier" | "college_evidence_missing" | null {
  if (coachSpreadIsUncalibrated(pick) || coachTotalIsUncalibrated(pick)) return "check_line";
  if (coachMoneylineEdgeOutlier(pick)) return "moneyline_edge_outlier";
  return collegeCoachLegHasEvidence(pick) ? null : "college_evidence_missing";
}
