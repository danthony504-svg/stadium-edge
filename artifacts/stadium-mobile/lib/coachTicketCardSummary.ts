import type { ParsedPick } from "./pickCardModel.ts";

const gradeOrder = ["F", "D-", "D", "D+", "C-", "C", "C+", "B-", "B", "B+", "A-", "A", "A+"];

/** Render the product of simulated leg probabilities as an independence estimate. */
export function coachTicketCardSummary(picks: readonly ParsedPick[]): string {
  const probabilities = picks.map(pick => pick.finalAiScore?.simHit ?? null);
  const joint = probabilities.length && probabilities.every(p => p != null && p >= 0 && p <= 1)
    ? probabilities.reduce<number>((total, probability) => total * probability!, 1)
    : null;
  const grades = picks.map(pick => pick.finalAiScore?.grade ?? pick.scores?.grade ?? "")
    .map(grade => gradeOrder.indexOf(grade));
  const weakest = grades.length ? Math.min(...grades) : -1;
  const counts = new Map<number, number>();
  for (const grade of grades) counts.set(grade, (counts.get(grade) ?? 0) + 1);
  const gradeBreakdown = [...counts].sort(([a], [b]) => b - a)
    .map(([grade, count]) => `${count} ${gradeOrder[grade] ?? "ungraded"}`).join(", ");
  const percent = joint == null ? null : joint * 100;
  const probability = percent == null ? "Combined win estimate unavailable"
    : percent > 0 && percent < 0.01 ? "Combined win estimate <0.01% (independent legs)"
    : `Combined win estimate ${percent.toFixed(2)}% (independent legs)`;
  return `${probability} · Weakest grade ${gradeOrder[weakest] ?? "unavailable"}${gradeBreakdown ? ` · ${gradeBreakdown}` : ""}`;
}
