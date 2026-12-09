import type { CoachScanFailureReason } from "./coachScanFailureReason.ts";

/** Counts only: never persist provider bodies, player records or error text. */
export type CoachBoardAvailability = {
  failedSports: number;
  unavailableOddsCacheSports?: number;
  receivedGames: number;
  startedGames: number;
  outsideHorizonGames: number;
  invalidStartGames: number;
  pregameGames: number;
  scheduledPregameGamesWithoutOdds?: number;
  /** Sports asked for; an empty board across many of them is a load problem. */
  requestedSports?: number;
};

export function summarizeCoachBoard(
  rows: readonly { commenceTime?: string }[], failedSports: number, requestedSports?: number, now = Date.now(),
): CoachBoardAvailability {
  const counts: CoachBoardAvailability = { failedSports, receivedGames: rows.length,
    startedGames: 0, outsideHorizonGames: 0, invalidStartGames: 0, pregameGames: 0,
    ...(requestedSports != null ? { requestedSports } : {}) };
  for (const row of rows) {
    const time = Date.parse(row.commenceTime ?? "");
    if (!Number.isFinite(time)) counts.invalidStartGames++;
    else if (time <= now) counts.startedGames++;
    else if (time >= now + 48 * 3600_000) counts.outsideHorizonGames++;
    else counts.pregameGames++;
  }
  return counts;
}

export function emptyCoachBoardReason(c: CoachBoardAvailability): CoachScanFailureReason | null {
  // An upcoming game outside the requested scope cannot establish board health.
  if (c.pregameGames > 0 && !c.scheduledPregameGamesWithoutOdds) return null;
  if (c.failedSports > 0) return { code: "ODDS_BOARD_LOAD_FAILED",
    detail: c.unavailableOddsCacheSports ? "Shared odds cache is empty or expired." : `odds board request failed for ${c.failedSports} sport(s); usable availability unknown` };
  if (c.scheduledPregameGamesWithoutOdds) return {
    code: "ODDS_BOARD_LOAD_FAILED",
    detail: "Upcoming games were found, but their odds could not be loaded.",
  };
  // Every league empty with no error is a failed load, not proof of no odds.
  if (c.receivedGames === 0 && (c.requestedSports ?? 0) >= 5) return { code: "ODDS_BOARD_LOAD_FAILED",
    detail: `odds board returned no games for any of ${c.requestedSports} sports after one retry; usable availability unknown` };
  if (c.invalidStartGames > 0) return null;
  if (c.receivedGames > 0) return { code: "NO_UPCOMING_ODDS",
    detail: `loaded ${c.receivedGames} odds games; ${c.startedGames} started; ${c.outsideHorizonGames} outside 48h pregame horizon` };
  return null;
}
