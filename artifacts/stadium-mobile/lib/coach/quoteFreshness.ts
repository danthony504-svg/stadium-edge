import { parseMarketPeriod } from "../simMarketSupport.ts";

export function coachQuoteMaxAgeMinutes(market: string, isProp = false, isAlternate = false): number {
  if (parseMarketPeriod(market) !== "fg" || isAlternate || /^alt\b/i.test(market)) return 2;
  return isProp ? 3 : 5;
}

export function quoteAgeMinutes(updatedAt: string | null | undefined, now = Date.now()): number | null {
  const age = now - Date.parse(updatedAt ?? "");
  return Number.isFinite(age) && age >= 0 ? age / 60_000 : null;
}

export function coachQuoteAgeLabel(updatedAt: string | null | undefined, maxMinutes: number, now = Date.now()): string {
  const age = quoteAgeMinutes(updatedAt, now);
  if (age === null) return "Odds age unavailable";
  if (age > maxMinutes) return `Odds expired · limit ${maxMinutes} min`;
  return `Odds age <${Math.floor(age) + 1} min · limit ${maxMinutes} min`;
}
