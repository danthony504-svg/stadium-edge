import { opponentMarketAllowanceWithState, peekCoachOpponentMarketAllowance, coachWarmPackStatus } from "./loadOpponentMarketAllowance.js";
import { logger } from "./logger.js";
import { COACH_EVIDENCE_SPORTS, describeCoachEvidenceWarm, type WarmCycle } from "./coachEvidenceWarmStatus.js";

import { runCoachEvidenceWarmCycle, type WarmDeps, type BoardGame } from "./coachEvidenceWarmCycle.js";

import { warmSchoolEvidence } from "./coachNcaabSchoolCache.js";
import { warmNflParticipation } from "./coachNflParticipation.js";

const SPORTS = COACH_EVIDENCE_SPORTS;
const defaults: WarmDeps = {
  async games(sport) {
    if (sport === "nfl" && process.env.COACH_NFLVERSE_EVIDENCE === "1") {
      const ready = await warmNflParticipation();
      logger.info({ ready }, "coach NFL historical participation warm");
    }
    const url = `http://127.0.0.1:${process.env.PORT || "5000"}/api/sports/games?sport=${sport}&coachEvidenceBoard=1`;
    const response = await fetch(url, { headers: { "x-internal-call": "1" }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error("board unavailable");
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error("board response invalid");
    return { games: rows as BoardGame[], complete: response.headers.get("x-coach-evidence-board-complete") === "1" };
  },
  warm: async (sport, id) => {
    const status=coachWarmPackStatus(await opponentMarketAllowanceWithState(sport,id,true));
    if(sport!=="ncaab"||status.positionState==="settled")return status;
    const school=await warmSchoolEvidence(id);
    return school===undefined?status:peekCoachOpponentMarketAllowance(sport,id);
  },
  peek: peekCoachOpponentMarketAllowance,
};
/** ESPN and opt-in NFLverse, independent of the paid-odds switches. No user requests or
 * frozen tickets; rotate bounded work so busy slates are not starved. */
export async function warmCoachEvidence(deps: WarmDeps = defaults, now = Date.now(), sports: readonly string[] = SPORTS) {
  const summary = await runCoachEvidenceWarmCycle(deps, now, sports);
  logger.info({ summary }, "coach evidence warm completed");
  return summary;
}

let timer: NodeJS.Timeout | undefined;
let first: NodeJS.Timeout | undefined;
let running = false;
let lastCompleted: WarmCycle | null = null;
let lastFailedAt: number | null = null;
/** Only returns the latest recorded background run, with no network or DB access. */
export function getCoachEvidenceWarmStatus(now = Date.now()) {
  return describeCoachEvidenceWarm(lastCompleted, process.env.COACH_EVIDENCE_WARM_DISABLED === "1", running, now, lastFailedAt);
}
export function startCoachEvidenceScheduler(run = warmCoachEvidence) {
  if (timer || process.env.COACH_EVIDENCE_WARM_DISABLED === "1") return;
  const tick = async () => {
    if (running) return;
    running = true;
    try { const summary = await run(); lastCompleted = { completedAt: Date.now(), summary }; lastFailedAt = null; }
    catch (err) { lastFailedAt = Date.now(); logger.warn({ err }, "coach evidence warm failed"); }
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
