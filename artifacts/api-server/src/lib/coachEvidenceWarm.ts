import { opponentMarketAllowanceWithState } from "./loadOpponentMarketAllowance.js";
import { logger } from "./logger.js";

const SPORTS = ["nfl", "ncaaf", "nba", "wnba", "ncaab", "nhl", "soccer", "mlb"] as const;
type BoardGame = { startsAt: string; homeTeamId?: string | null; awayTeamId?: string | null };
type Deps = {
  games: (sport: string) => Promise<BoardGame[]>;
  warm: (sport: string, id: string) => Promise<{state: string; positionState: string}>;
};
const cursor = new Map<string, number>();
const defaults: Deps = {
  async games(sport) {
    const url = `http://127.0.0.1:${process.env.PORT || "5000"}/api/sports/games?sport=${sport}&coachEvidenceBoard=1`;
    const response = await fetch(url, { headers: { "x-internal-call": "1" }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error("board unavailable");
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error("board response invalid");
    return rows as BoardGame[];
  },
  warm: (sport, id) => opponentMarketAllowanceWithState(sport, id, true),
};
/** ESPN only, independent of the paid-odds switches. No user requests or
 * frozen tickets; rotate bounded work so busy slates are not starved. */
export async function warmCoachEvidence(deps: Deps = defaults, now = Date.now(), sports: readonly string[] = SPORTS) {
  const summary = [];
  for (const sport of sports) {
    let games: BoardGame[];
    try { games = await deps.games(sport); }
    catch { summary.push({ sport, boardUnavailable: true }); continue; }
    const ids = [...new Set(games.filter(g => Date.parse(g.startsAt) > now && Date.parse(g.startsAt) <= now + 48 * 3600_000)
      .sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
      .flatMap(g => [g.homeTeamId, g.awayTeamId]).filter((id): id is string => !!id && /^\d{1,20}$/.test(id)))];
    const max = sport === "ncaab" ? 40 : 24;
    const start = (cursor.get(sport) ?? 0) % Math.max(1, ids.length);
    const selected = Array.from({length: Math.min(max, ids.length)}, (_, i) => ids[(start + i) % ids.length]!);
    cursor.set(sport, (start + selected.length) % Math.max(1, ids.length));
    let settled = 0, unavailable = 0, positionSettled = 0;
    for (let i = 0; i < selected.length; i += 4) {
      await Promise.all(selected.slice(i, i + 4).map(async id => {
        try {
          const r = await deps.warm(sport, id);
          if (r.state === "settled") settled++; else unavailable++;
          if (r.positionState === "settled") positionSettled++;
        } catch { unavailable++; }
      }));
    }
    summary.push({ sport, teams: ids.length, attempted: selected.length, settled, unavailable, positionSettled });
  }
  logger.info({ summary }, "coach evidence warm completed");
  return summary;
}

let timer: NodeJS.Timeout | undefined;
let first: NodeJS.Timeout | undefined;
let running = false;
export function startCoachEvidenceScheduler(run = warmCoachEvidence) {
  if (timer || process.env.COACH_EVIDENCE_WARM_DISABLED === "1") return;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await run(); }
    catch (err) { logger.warn({ err }, "coach evidence warm failed"); }
    finally { running = false; }
  };
  first = setTimeout(() => void tick(), 60_000); first.unref();
  timer = setInterval(() => void tick(), 15 * 60_000); timer.unref();
}
export function stopCoachEvidenceScheduler() {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = timer = undefined;
}
