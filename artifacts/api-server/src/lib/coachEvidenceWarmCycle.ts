import { supportsCoachPositionEvidence } from "./coachPositionEvidence.js";
import { COACH_EVIDENCE_SPORTS, type WarmSportSummary, type WarmTeamGap } from "./coachEvidenceWarmStatus.js";
export type BoardGame = { startsAt: string; homeTeamId?: string | null; awayTeamId?: string | null };
export type WarmPackCheck = {state:string;positionState:string;maxPositionGames?:number;completedScheduleGames?:number};
export type WarmDeps = {
  games: (sport: string) => Promise<BoardGame[] | { games: BoardGame[]; complete: boolean }>;
  peek?: (sport:string,id:string)=>Promise<WarmPackCheck>;
  warm: (sport: string, id: string) => Promise<WarmPackCheck>;
};


/** Local pack cache and shared cache must have the same view as the serving path.
 * The shared generic cache can evict packs under box-score load; never count an
 * expired local entry, or start provider work just to verify coverage. */
export async function readFreshWarmPack<T>(
  local: {expires:number;pack:T}|undefined, shared:()=>Promise<T|undefined>, now=Date.now(),
):Promise<T|undefined> {
  if(local && local.expires>now)return local.pack;
  return shared();
}

const cursor = new Map<string,number>();
/** Pure scheduling and aggregation; callers supply board and evidence sources. */
export async function runCoachEvidenceWarmCycle(deps: WarmDeps, now = Date.now(), sports: readonly string[] = COACH_EVIDENCE_SPORTS) {
  const summary: WarmSportSummary[] = [];
  for (const sport of sports) {
    let games: BoardGame[], boardIncomplete: boolean;
    try {
      const result = await deps.games(sport);
      games = Array.isArray(result) ? result : result.games;
      boardIncomplete = !Array.isArray(result) && !result.complete;
    } catch { summary.push({ sport, boardUnavailable: true }); continue; }
    const validId = (id: unknown): id is string => typeof id === "string" && /^\d{1,20}$/.test(id);
    const invalidGameTimes = games.filter(g => !Number.isFinite(Date.parse(g.startsAt))).length;
    const upcoming = games.filter(g => Date.parse(g.startsAt) > now && Date.parse(g.startsAt) <= now + 48 * 3600_000)
      .sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    const unmappedGames = upcoming.filter(g => !validId(g.homeTeamId) || !validId(g.awayTeamId) || g.homeTeamId === g.awayTeamId).length;
    const ids = [...new Set(upcoming.flatMap(g => [g.homeTeamId, g.awayTeamId]).filter(validId))];
    const max = sport === "ncaab" ? 40 : ["nba","nhl"].includes(sport) ? 32 : 24;
    const start = (cursor.get(sport) ?? 0) % Math.max(1, ids.length);
    const selected = Array.from({length: Math.min(max, ids.length)}, (_, i) => ids[(start + i) % ids.length]!);
    cursor.set(sport, (start + selected.length) % Math.max(1, ids.length));
    let settled = 0, unavailable = 0, positionSettled = 0;
    const positionExpected=supportsCoachPositionEvidence(sport);
    const teamGaps:WarmTeamGap[]=[];
    function recordGap(id:string,phase:"warm"|"cache",r:WarmPackCheck) {
      if(r.state!=="settled")teamGaps.push({teamId:id,phase,
        ...(r.completedScheduleGames!==undefined&&Number.isInteger(r.completedScheduleGames)&&r.completedScheduleGames>=0&&r.completedScheduleGames<3
          ? {reason:"schedule_sample_below_minimum" as const,completedScheduleGames:r.completedScheduleGames}
          : {reason:phase==="cache"?"cache_not_ready":"pack_unavailable"})});
      else if(positionExpected&&r.positionState!=="settled")teamGaps.push({teamId:id,phase,
        reason:(r.maxPositionGames??0)>0?"position_sample_below_minimum":"position_unavailable",
        ...(r.maxPositionGames!==undefined?{maxPositionGames:r.maxPositionGames}:{})});
    }
    for (let i = 0; i < selected.length; i += 4) {
      await Promise.all(selected.slice(i, i + 4).map(async id => {
        try {
          const r = await deps.warm(sport, id);
          if (r.state === "settled") settled++; else unavailable++;
          if (r.positionState === "settled") positionSettled++;
          recordGap(id,"warm",r);
        } catch { unavailable++;teamGaps.push({teamId:id,phase:"warm",reason:"check_failed"}); }
      }));
    }
    let cachedUnattempted=0,cachedPositionUnattempted=0;
    if (deps.peek) {
      const unselected=ids.filter(id=>!selected.includes(id));
      for(let i=0;i<unselected.length;i+=4)await Promise.all(unselected.slice(i,i+4).map(async id=>{
        try {
          const r=await deps.peek!(sport,id);
          if(r.state==="settled")cachedUnattempted++;
          if(r.positionState==="settled")cachedPositionUnattempted++;
          recordGap(id,"cache",r);
        }catch{teamGaps.push({teamId:id,phase:"cache",reason:"check_failed"});}
      }));
    }
    summary.push({ sport, boardIncomplete, upcomingGames: upcoming.length, unmappedGames, invalidGameTimes,
      teams: ids.length, attempted: selected.length, settled, unavailable, positionExpected, positionSettled,
      ...(teamGaps.length?{teamGaps:teamGaps.sort((a,b)=>a.teamId.localeCompare(b.teamId))}:{}),
      ...(deps.peek?{cachedUnattempted,cachedPositionUnattempted}:{}) });
  }
  return summary;
}
