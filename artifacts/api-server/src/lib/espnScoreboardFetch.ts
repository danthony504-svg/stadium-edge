import { readEspnScoreboardCoverage } from "./espnScoreboardCoverage.js";
import { cachedJson } from "./sports.js";

/** Single-day ESPN reads shared by browse, bulk odds and grading. */
export async function fetchEspnScoreboardDaysWithCoverage<T>(
  path: string,
  days: readonly string[],
  load: (url: string) => Promise<{ events?: T[] }> = url => cachedJson(
    `espn-scoreboard-day:${url}`, 60_000, async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw Error(`ESPN scoreboard ${response.status}`);
      return await response.json() as { events?: T[] };
    }),
): Promise<{ events: T[]; verifiedDays: string[] }> {
  return readEspnScoreboardCoverage(path, days, load);
}

/** Preserve the ordinary browse caller contract; the warmer also checks coverage. */
export async function fetchEspnScoreboardDays<T>(
  path: string, days: readonly string[], load?: (url: string) => Promise<{ events?: T[] }>,
): Promise<T[]> {
  return (await fetchEspnScoreboardDaysWithCoverage<T>(path, days, load)).events;
}
