import { parseMarketPeriod } from "../simMarketSupport.ts";

const HOUR_MS = 60 * 60_000;

function isAlternateOrPeriod(market: string, isAlternate: boolean): boolean {
  return parseMarketPeriod(market) !== "fg" || isAlternate || /^(alt|alternate)\b/i.test(market);
}

export function coachQuoteMaxAgeMinutes(
  market: string, isProp = false, isAlternate = false, startsAt?: string | null, now = Date.now(),
): number {
  const untilStartMs = Date.parse(startsAt ?? "") - now;
  if (untilStartMs > 24 * HOUR_MS) return 240;
  if (untilStartMs > HOUR_MS) return 60;
  if (isAlternateOrPeriod(market, isAlternate)) return 2;
  return isProp ? 3 : 5;
}

export function coachQuoteRejection(pick: {
  market: string; sourceUpdatedAt?: string | null; maxQuoteAgeMinutes: number; isProp?: boolean; propIsAlt?: boolean;
}, now = Date.now()): "quote_timestamp_unverified" | "quote_expired" | null {
  const age = quoteAgeMinutes(pick.sourceUpdatedAt, now);
  if (age === null) {
    return pick.isProp || isAlternateOrPeriod(pick.market, !!pick.propIsAlt) ? "quote_timestamp_unverified" : null;
  }
  return age > pick.maxQuoteAgeMinutes ? "quote_expired" : null;
}

export function quoteAgeMinutes(updatedAt: string | null | undefined, now = Date.now()): number | null {
  const age = now - Date.parse(updatedAt ?? "");
  return Number.isFinite(age) && age >= 0 ? age / 60_000 : null;
}

export function coachQuoteAgeLabel(updatedAt: string | null | undefined, maxMinutes: number, now = Date.now()): string {
  const age = quoteAgeMinutes(updatedAt, now);
  if (age === null) return "Odds age unavailable";
  const ageLabel = `Odds age ${age < 1 ? "<1" : Math.floor(age)} min · limit ${maxMinutes} min`;
  return [
    age > maxMinutes ? "Odds expired" : null,
    ageLabel,
    age > 5 ? "Price may have moved" : null,
  ].filter(Boolean).join(" · ");
}
