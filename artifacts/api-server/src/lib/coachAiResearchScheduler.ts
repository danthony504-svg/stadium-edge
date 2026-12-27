import { RESEARCH_SPORTS, researchConfig, researchEventFromBoard, warmCoachAiResearch, type ResearchEvent, type ResearchSport, type WarmResult } from "./coachAiResearch.js";
import { loadTennisGames } from "./tennis.js";
import { fetchEspnUfcFights } from "./ufcGames.js";
import { logger } from "./logger.js";

type Deps = {
  board: (sport: ResearchSport) => Promise<unknown[]>;
  warm: (event: ResearchEvent) => Promise<WarmResult>;
  now: () => number;
};
async function loadBoard(sport: ResearchSport): Promise<unknown[]> {
  // Never call the odds-backed UFC slate loader or a provider odds route.
  if (sport === "ufc") return fetchEspnUfcFights(true);
  if (sport === "tennis") return loadTennisGames();
  const url = `http://127.0.0.1:${process.env.PORT || "5000"}/api/sports/games?sport=${sport}&coachEvidenceBoard=1`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "x-internal-call": "1" } });
  if (!response.ok) throw new Error("research board unavailable");
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("invalid board");
  return rows;
}
const defaults: Deps = { board: loadBoard, warm: warmCoachAiResearch, now: Date.now };
/** One sport per tick, at most two research calls. Rotating slots mean late
 * sports and large slates get opportunities; a missing board never stops
 * other sports. A pilot cap does not promise coverage of each active event. */
export function createResearchCycle(deps: Deps = defaults) {
  let sportCursor = 0;
  const eventCursor = new Map<ResearchSport, number>();
  return async () => {
    const sport = RESEARCH_SPORTS[sportCursor++ % RESEARCH_SPORTS.length]!;
    const summary = { sport, candidates: 0, attempted: 0, results: {} as Partial<Record<WarmResult, number>>, boardUnavailable: false };
    try {
      const rows = await deps.board(sport);
      const ids = new Map<string, ResearchEvent>();
      const ambiguous = new Set<string>();
      for (const row of rows) {
        const e = researchEventFromBoard(row, sport, deps.now());
        if (!e) continue;
        const previous = ids.get(e.eventId);
        if (previous && JSON.stringify(previous) !== JSON.stringify(e)) ambiguous.add(e.eventId);
        ids.set(e.eventId, e);
      }
      const candidates = [...ids.values()].filter(e => !ambiguous.has(e.eventId))
        .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      summary.candidates = candidates.length;
      if (!candidates.length) return summary;
      const start = (eventCursor.get(sport) ?? 0) % candidates.length;
      const count = Math.min(2, candidates.length);
      eventCursor.set(sport, (start + count) % candidates.length);
      for (let i = 0; i < count; i++) {
        const event = candidates[(start + i) % candidates.length]!;
        const result = await deps.warm(event);
        summary.attempted++;
        summary.results[result] = (summary.results[result] ?? 0) + 1;
      }
    } catch { summary.boardUnavailable = true; }
    return summary;
  };
}
let timer: NodeJS.Timeout | undefined, first: NodeJS.Timeout | undefined;
let running = false;
let last: { completedAt: string; result: Awaited<ReturnType<ReturnType<typeof createResearchCycle>>> } | undefined;
export function getCoachAiResearchStatus() {
  return { enabled: !!researchConfig(), running, last: last ?? null, servesCachedOnly: true };
}
export function startCoachAiResearchScheduler() {
  if (timer || !researchConfig()) return;
  const cycle = createResearchCycle();
  const tick = async () => {
    if (running || !researchConfig()) return;
    running = true;
    try {
      const result = await cycle();
      last = { completedAt: new Date().toISOString(), result };
      logger.info({ ...result }, "coach AI research cycle");
    } finally { running = false; }
  };
  first = setTimeout(() => void tick(), 90_000); first.unref();
  timer = setInterval(() => void tick(), 5 * 60_000); timer.unref();
}
export function stopCoachAiResearchScheduler() {
  if (timer) clearInterval(timer);
  if (first) clearTimeout(first);
  timer = first = undefined;
}
