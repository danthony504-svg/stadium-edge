import type { PropSimulationResult } from "./api";
import { americanToImplied } from "./pickScore";
import { isBinaryNullLineMarket } from "./binaryPropMarket";

/** Model probability minus the posted price's break-even chance, in percentage points. */
export function simulatorModelEdge(hit: number | null | undefined, odds: number | null | undefined): number | null {
  const implied = americanToImplied(odds);
  if (hit == null || !Number.isFinite(hit) || hit < 0 || hit > 1 || implied == null) return null;
  return Math.round((hit - implied) * 1000) / 10;
}

export function formatPropProjectedStat(r: PropSimulationResult): string {
  const raw = r.medianProjection ?? r.meanProjection ?? r.mostLikelyLine;
  if (raw == null || !Number.isFinite(raw)) return "—";
  if (isBinaryNullLineMarket(r.market)) {
    // A binary median/mode is an event outcome, never a player counting stat.
    return raw === 0 ? "No" : raw === 1 ? "Yes" : "—";
  }
  return Number.isInteger(raw) ? String(raw) : raw.toFixed(1);
}

export function propSimulationCount(r: Pick<PropSimulationResult, "simulations" | "hitProbability">): number {
  return r.hitProbability != null && Number.isFinite(r.hitProbability) && r.hitProbability >= 0 && r.hitProbability <= 1 && Number.isSafeInteger(r.simulations) && r.simulations > 0 ? r.simulations : 0;
}

/** Compare the exact sides when both were scored. Pushes prevent using 1 - P(side). */
export function simulatorPropPick(result: PropSimulationResult): { side: "Over" | "Under"; probability: number } | null {
  if (!propSimulationCount(result)) return null;
  const other = result.side === "Over" ? "Under" : "Over";
  const otherProbability = result.lineHitRatesBySide?.[other]?.[String(result.line)];
  const selectedProbability = result.hitProbability!;
  if (otherProbability != null && Number.isFinite(otherProbability) &&
      otherProbability <= 1 && otherProbability > Math.max(selectedProbability, 0.5)) {
    return { side: other, probability: otherProbability };
  }
  return selectedProbability > 0.5 ? { side: result.side, probability: selectedProbability } : null;
}

export function propResearchNotes(
  market: string | undefined,
  roleChange?: { recentMinutes: number; priorSeasonMinutes: number },
): string[] {
  const notes: string[] = [];
  if (/^player_shots_on_goal(?:_alternate)?$/.test(market ?? "")) {
    notes.push("Shots prior unverified");
  }
  if (roleChange && Number.isFinite(roleChange.recentMinutes) && Number.isFinite(roleChange.priorSeasonMinutes)) {
    notes.push(`Ice time changed · ${roleChange.recentMinutes.toFixed(1)} min last 5 vs ${roleChange.priorSeasonMinutes.toFixed(1)} last season`);
  }
  return notes;
}

export function propSimulationEvidence(r: PropSimulationResult): string {
  const count = propSimulationCount(r);
  const history = Number.isFinite(r.sampleGames) ? Math.max(0, Math.trunc(r.sampleGames)) : 0;
  if (count) {
    const version = r.modelVersion ? ` · Model ${r.modelVersion}` : "";
    const notes = propResearchNotes(r.market, r.roleChange);
    return [`${count.toLocaleString("en-US")} simulations · ${history} history games${version}`, ...notes].join(" · ");
  }
  return r.hitProbability != null
    ? `History estimate · ${history} games · 0 simulations`
    : "Simulation unavailable · 0 simulations";
}

export function propSimulationSummaryLabel(rows: PropSimulationResult[]): string {
  if (!rows.length) return "No prop simulations";
  const counts = rows.map(propSimulationCount);
  if (counts.every(n => n === 0)) return "No prop MC draws";
  if (counts.some(n => n === 0)) return "Mixed result sources";
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  return min === max ? `${min.toLocaleString("en-US")} sims/prop` : `${min.toLocaleString("en-US")}–${max.toLocaleString("en-US")} sims/prop`;
}
