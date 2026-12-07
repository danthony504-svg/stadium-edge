import { coachTicketProbability } from "./coach/ticketProbability.ts";
import type { ParsedPick } from "./pickCardModel.ts";

const gradeOrder = ["F", "D-", "D", "D+", "C-", "C", "C+", "B-", "B", "B+", "A-", "A", "A+"];

/** Render the product of simulated leg probabilities as an independence estimate. */
export function coachTicketCardSummary(picks: readonly ParsedPick[]): string {
  const { independent: joint, pairs } = coachTicketProbability(picks);
  const grades = picks.map(pick => pick.finalAiScore?.grade ?? pick.scores?.grade ?? "")
    .map(grade => gradeOrder.indexOf(grade));
  const weakest = grades.length ? Math.min(...grades) : -1;
  const counts = new Map<number, number>();
  for (const grade of grades) counts.set(grade, (counts.get(grade) ?? 0) + 1);
  const gradeBreakdown = [...counts].sort(([a], [b]) => b - a)
    .map(([grade, count]) => `${count} ${gradeOrder[grade] ?? "ungraded"}`).join(", ");
  const percent = joint == null ? null : joint * 100;
  const probability = percent == null ? "Combined win estimate unavailable"
    : percent > 0 && percent < 0.01 ? "Combined win estimate <0.01% (Approximate, assumes independence)"
    : `Combined win estimate ${percent.toFixed(2)}% (Approximate, assumes independence)`;
  const percentLabel = (value: number) => `${(value * 100).toFixed(2)}%`;
  return [
    `${probability} · Weakest grade ${gradeOrder[weakest] ?? "unavailable"}${gradeBreakdown ? ` · ${gradeBreakdown}` : ""}`,
    ...pairs.map(({ first, second, bounds }) =>
      `Same-game legs ${first} and ${second} · joint range ${bounds ? `${percentLabel(bounds.low)}–${percentLabel(bounds.high)}` : "unavailable"}`),
  ].join("\n");
}
