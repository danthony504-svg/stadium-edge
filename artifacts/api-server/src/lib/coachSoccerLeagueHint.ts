/** Hints from actual ESPN scoreboards, never from an odds team name or guess.
 * Match the nearest known upcoming event; do not retain unbounded team state. */
type Hint = { teamId: string; path: string; startsAt: number };
const HINT_TTL_MS = 60 * 60_000;
const MAX_TEAMS = 256;
const hints = new Map<string, Hint & {expires: number}>();
export function rememberCoachSoccerLeagueHints(rows: readonly Hint[], allowed: readonly string[], now = Date.now()) {
  for (const [id, hint] of hints) if (hint.expires <= now || hint.startsAt <= now) hints.delete(id);
  for (const row of [...rows].sort((a,b) => a.startsAt - b.startsAt)) {
    if (!/^\d{1,20}$/.test(row.teamId) || !allowed.includes(row.path) ||
        !Number.isFinite(row.startsAt) || row.startsAt <= now) continue;
    const old = hints.get(row.teamId);
    if (old && old.startsAt <= row.startsAt) continue;
    if (!old && hints.size >= MAX_TEAMS) break;
    hints.set(row.teamId, { ...row, expires: now + HINT_TTL_MS });
  }
}
export function coachSoccerLeagueHint(teamId: string, now = Date.now()): string | undefined {
  const hint = hints.get(teamId);
  return hint && hint.expires > now && hint.startsAt > now ? hint.path : undefined;
}
