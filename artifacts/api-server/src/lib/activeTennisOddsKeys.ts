/** A known inactive tournament list is not a missing cache. Never invent an
 * active tennis tournament from a hardcoded seasonal placeholder. */
export function activeTennisOddsKeys(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(row => row !== null &&
    typeof row === "object" && typeof row.key === "string" &&
    typeof row.active === "boolean")) return null;
  return [...new Set(value.filter(row => row.active && row.key.startsWith("tennis_"))
    .map(row => row.key as string))];
}
export class TennisCalendarUnavailable extends Error {
  constructor() { super("Tennis odds calendar unavailable"); }
}
