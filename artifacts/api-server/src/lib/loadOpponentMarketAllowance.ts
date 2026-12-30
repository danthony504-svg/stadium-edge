import { historicalOpponentPackTtl, COACH_OPPONENT_LOCAL_CAPACITY } from "./coachHistoricalPackTtl.js";
import { enrichFootballEventRoster } from "./coachFootballEventRoster.js";
import { coachSoccerLeagueHint } from "./coachSoccerLeagueHint.js";
import { readFreshWarmPack } from "./coachEvidenceWarmCycle.js";
import { cacheGet } from "./store.js";
import { cachedJson, ESPN_SPORT_PATHS } from "./sports.js";
import { aggregateOpponentMarkets, opponentMarketRules, type MarketAllowanceBox, type MarketAllowanceRow } from "./opponentMarketAllowance.js";
import { buildCoachPositionEvidence, recoverThinNcaafPositionEvidence, recoverThinNcaabPositionEvidence, supportsCoachPositionEvidence } from "./coachPositionEvidence.js";
import { hasWarmNflParticipation } from "./coachNflParticipation.js";
import type { AllowanceBox, PositionAllowance } from "./positionAllowance.js";
import { resolveCoachNcaabSchedule, type CoachSchedule } from "./coachNcaabSchedule.js";
import { mergeSchoolEvidence, peekSchoolEvidence } from "./coachNcaabSchoolCache.js";

type Pack = { rows: MarketAllowanceRow[]; positionAllowances: PositionAllowance | null; completedScheduleGames?: number; scheduleSources?: number; scheduleSeason?: number; providerGroupId?: string; officialBoxGames?:number; officialPositionGames?:number };
class ThinScheduleError extends Error {
  readonly games: number;
  constructor(games: number) {
    super("Insufficient completed games in provider schedule");
    this.games = games;
  }
}
type State = "settled" | "pending" | "unavailable";
export type PackResult = Pack & { state: State; positionState: State };
const ready = new Map<string, { expires: number; pack: Pack }>();
const pending = new Map<string, Promise<Pack>>();
const MAX_ACTIVE = 8;
const MAX_PENDING = 256;
let active = 0;
const queued: Array<() => void> = [];
function bounded<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      active++;
      Promise.resolve().then(run).then(resolve, reject).finally(() => {
        active--;
        queued.shift()?.();
      });
    };
    if (active < MAX_ACTIVE) start(); else queued.push(start);
  });
}
const empty: Pack = { rows: [], positionAllowances: null };
function verifiedNcaabThin(pack:Pack):boolean {
  return pack.scheduleSources===2 && pack.completedScheduleGames!==undefined && pack.completedScheduleGames<3;
}
function opponentPackTtl(ncaab:boolean,pack:Pack):number {
  return historicalOpponentPackTtl({
    ncaab, hasRows:pack.rows.length>0,
    verifiedThinSchedule:pack.scheduleSources===2 && (pack.completedScheduleGames??5)<5,
    positionReady:ncaab && coachWarmPackStatus(pack).positionState==="settled",
    verifiedCurrentSeason:ncaab && canReuseNcaabV12(pack),
  });
}

function coachOpponentKey(sport:string,teamId:string,ownProduction=false) {
  const withPositions=!ownProduction&&supportsCoachPositionEvidence(sport);
  const baseKey=sport+":"+teamId+(ownProduction?":production":"");
  const path=(sport==="soccer"?coachSoccerLeagueHint(teamId):undefined)??ESPN_SPORT_PATHS[sport];
  const key=sport==="soccer"?baseKey+":"+path:sport==="nfl"&&withPositions&&hasWarmNflParticipation()?baseKey+":nflverse":baseKey;
  const version=withPositions&&sport==="ncaaf"?"v11":withPositions&&["nfl","soccer"].includes(sport)?"v10":withPositions&&sport==="ncaab"?"v13":withPositions&&["nba","wnba"].includes(sport)?"v12":"v8";
  return {baseKey,path,key,version,cacheKey:`opponent-markets:${key}:${version}`};
}
/** Readiness requires at least one usable five-game position row per team.
 * This is pack coverage, not a guarantee of a usable row for every market. */
export function coachWarmPackStatus(pack:Pack) {
  const p=pack.positionAllowances;
  const maxPositionGames=Math.max(0,...(p?.thresholds??[]).map(row=>row.games.filter(g=>g.values.length>0).length),
    ...(p?.rows??[]).map(row=>row.games));
  const positionReady=pack.rows.length>0 && maxPositionGames>=5;
  return {state:pack.rows.length?"settled":"unavailable",positionState:positionReady?"settled":"unavailable",maxPositionGames,
    ...(pack.completedScheduleGames !== undefined ? {completedScheduleGames:pack.completedScheduleGames}: {}),
    ...(pack.scheduleSources !== undefined ? {scheduleSources:pack.scheduleSources}: {}),
    ...(pack.scheduleSeason !== undefined ? {scheduleSeason:pack.scheduleSeason}: {}),
    ...(pack.providerGroupId !== undefined ? {providerGroupId:pack.providerGroupId}: {}),
    ...(pack.officialBoxGames!==undefined?{officialBoxGames:pack.officialBoxGames,officialPositionGames:pack.officialPositionGames}:{})};
}
/** During v13 rollout, an already-ready v12 pack may serve until its original
 * shared-cache TTL expires, only if its recorded samples are from the current
 * NCAAB season. Thin or unverified prior packs must rebuild under v13. */
function canReuseNcaabV12(pack:Pack|undefined,now=Date.now()):pack is Pack {
  if(!pack?.rows.length || coachWarmPackStatus(pack).positionState!=="settled")return false;
  const d=new Date(now), seasonStart=Date.UTC(d.getUTCFullYear()-(d.getUTCMonth()<6?1:0),6,1);
  const current=(value:string)=>Number.isFinite(Date.parse(value))&&Date.parse(value)>=seasonStart&&Date.parse(value)<now;
  if(!pack.rows.every(r=>r.sampleSize>=3&&current(r.firstGame)&&current(r.lastGame)))return false;
  return Boolean(pack.positionAllowances?.thresholds?.some(r=>new Set(r.games.filter(g=>g.values.length>0&&current(g.date)).map(g=>g.eventId)).size>=5)
    ||pack.positionAllowances?.rows.some(r=>r.games>=5&&current(r.firstGame)&&current(r.lastGame)));
}
/** A cache-only read, never enqueues work or calls a data provider. */
export async function peekCoachOpponentMarketAllowance(sport:string,teamId:string) {
  const {cacheKey,key,version}=coachOpponentKey(sport,teamId);
  const local=ready.get(key);
  const trustedLocal=local&&(local.pack.rows.length||(version==="v13"&&verifiedNcaabThin(local.pack)))?local:undefined;
  const pack=await readFreshWarmPack(trustedLocal,()=>cacheGet<Pack>(cacheKey).catch(()=>undefined));
  if(!pack && version==="v13"){
    const prior=await cacheGet<Pack>(`opponent-markets:${key}:v12`).catch(()=>undefined);
    if(canReuseNcaabV12(prior))return coachWarmPackStatus(mergeSchoolEvidence(prior,await peekSchoolEvidence(teamId)));
  }
  const base=pack ?? (local && local.expires>Date.now()?local.pack:empty);
  return coachWarmPackStatus(sport==="ncaab"?mergeSchoolEvidence(base,await peekSchoolEvidence(teamId)):base);
}

/** Coach gets cached evidence immediately; cold work prewarms in background, not on ticket's critical path. */
export async function opponentMarketAllowance(sport: string, teamId: string, wait = false, ownProduction = false): Promise<MarketAllowanceRow[]> {
  return (await opponentMarketAllowanceWithState(sport, teamId, wait, ownProduction)).rows;
}

export async function opponentMarketAllowanceWithState(
  sport: string, teamId: string, wait = false, ownProduction = false,
): Promise<PackResult> {
  const base=await opponentMarketAllowanceEspn(sport,teamId,wait,ownProduction);
  if(sport!=="ncaab"||ownProduction)return base;
  const merged=mergeSchoolEvidence(base,await peekSchoolEvidence(teamId));
  const status=coachWarmPackStatus(merged);
  return {...merged,state:status.state==="settled"?"settled":base.state,positionState:status.positionState==="settled"?"settled":base.positionState==="pending"?"pending":"unavailable"};
}
async function opponentMarketAllowanceEspn(
  sport: string, teamId: string, wait = false, ownProduction = false,
): Promise<PackResult> {
  const withPositions = !ownProduction && supportsCoachPositionEvidence(sport);
  const ncaab=withPositions&&sport==="ncaab";
  const result = (pack: Pack, state: State, positionState: State = state): PackResult =>
    ({ ...pack, state, positionState: withPositions && (positionState !== "settled" ||
      Boolean(pack.positionAllowances?.thresholds?.length || pack.positionAllowances?.rows.length))
      ? positionState : "unavailable" });
  if (!opponentMarketRules(sport).length) return result(empty, "unavailable");
  const {baseKey,path,key,version,cacheKey}=coachOpponentKey(sport,teamId,ownProduction);
  const old = ready.get(key);
  if (old && old.expires > Date.now()) {
    // Keep an actively used pack in the bounded LRU without re-dating it.
    ready.delete(key);
    ready.set(key, old);
    if (old.pack.rows.length) return result(old.pack,"settled");
    if (ncaab && verifiedNcaabThin(old.pack)) return result(old.pack,"unavailable","unavailable");
  }
  const legacyKey = `opponent-markets:${baseKey}:v5`;
  const shared = await cacheGet<Pack>(cacheKey).catch(() => undefined);
  if (shared?.rows.length) return result(shared, "settled");
  if (ncaab && shared && verifiedNcaabThin(shared)) return result(shared,"unavailable","unavailable");
  // The old team cache remains usable during rollout; do not expose an empty
  // board solely because a new positional pack has not been populated yet.
  const priorNcaab = version==="v13" ? await cacheGet<Pack>(`opponent-markets:${key}:v12`).catch(()=>undefined) : undefined;
  if(!shared && canReuseNcaabV12(priorNcaab)) return result(priorNcaab,"settled");
  const prior = priorNcaab
    ?? (version === "v11" ? await cacheGet<Pack>(`opponent-markets:${key}:v10`).catch(() => undefined) : undefined)
    ?? (["v10", "v11"].includes(version) ? await cacheGet<Pack>(`opponent-markets:${key}:v9`).catch(() => undefined) : undefined)
    ?? (version !== "v8" ? await cacheGet<Pack>(`opponent-markets:${key}:v8`).catch(() => undefined) : undefined)
    ?? (key !== baseKey && sport === "nfl" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v8`).catch(() => undefined) : undefined)
    ?? await cacheGet<Pack>(`opponent-markets:${key}:v7`).catch(() => undefined)
    ?? (sport === "nfl" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v7`).catch(() => undefined) : undefined)
    ?? (sport === "soccer" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v7`).catch(() => undefined) : undefined)
    ?? await cacheGet<Pack>(`opponent-markets:${baseKey}:v6`).catch(() => undefined);
  const legacy = prior?.rows?.length ? prior.rows : await cacheGet<MarketAllowanceRow[]>(legacyKey).catch(() => undefined);
  if (!withPositions && legacy?.length) return result({ rows: legacy, positionAllowances: null }, "settled");
  const fallback = { rows: legacy ?? [], positionAllowances: null };
  if (old && old.expires > Date.now()) return result({...fallback,...(old.pack.completedScheduleGames!==undefined?{completedScheduleGames:old.pack.completedScheduleGames}:{})}, legacy?.length ? "settled" : "unavailable", "unavailable");
  let work = pending.get(key);
  if (!work && pending.size >= MAX_PENDING) return result(fallback, legacy?.length ? "settled" : "unavailable", "unavailable");
  if (!work) {
    work = bounded(() => cachedJson<Pack>(cacheKey, pack=>opponentPackTtl(ncaab,pack), async (): Promise<Pack> => {
      const read = async (url: string) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) throw Error("opponent source unavailable");
        return r.json();
      };
      const scheduleUrl=`https://site.api.espn.com/apis/site/v2/sports/${path}/teams/${encodeURIComponent(teamId)}/schedule`;
      let schedule = await read(scheduleUrl) as CoachSchedule;
      const now = Date.now();
      const maxEvents=withPositions && (sport==="ncaaf"||sport==="ncaab") ? 12 : 8;
      let scheduleVerified = Array.isArray(schedule.events) && schedule.team?.id===teamId;
      let details:Partial<Pack>={};
      let events: NonNullable<CoachSchedule["events"]>;
      if(ncaab){
        const verified=await resolveCoachNcaabSchedule(schedule,teamId,now,async year=>await read(scheduleUrl+`?season=${year}&seasontype=2`) as CoachSchedule);
        events=verified.events.slice(0,maxEvents);
        scheduleVerified=verified.verified;
        if (scheduleVerified) details={completedScheduleGames:verified.events.length,scheduleSources:verified.sourceCount,
          scheduleSeason:verified.seasonYear,...(verified.groupId?{providerGroupId:verified.groupId}:{})};
        // A verified short provider sample is cached briefly instead of
        // repeatedly re-reading the same schedule. It is never a ready pack.
        if(verified.events.length<3) {
          if(scheduleVerified) return {...empty,...details};
          throw Error("Insufficient unverified NCAAB schedule");
        }
      }else{
        if ((schedule.events ?? []).filter(e => e.competitions?.[0]?.status?.type?.completed).length < (withPositions ? 5 : 3) && Number.isSafeInteger(schedule.season?.year) && schedule.season?.type !== 2) {
          const regular = await read(scheduleUrl+`?season=${schedule.season!.year}&seasontype=2`) as CoachSchedule;
          scheduleVerified = scheduleVerified && Array.isArray(regular.events) && regular.team?.id===teamId && regular.season?.year===schedule.season?.year;
          if (regular.season?.year === schedule.season?.year) schedule = { ...schedule, events: [...(schedule.events ?? []), ...(regular.events ?? [])] };
        }
        events = [...new Map((schedule.events ?? []).filter(e => e.id && e.date && Date.parse(e.date) < now && e.competitions?.[0]?.status?.type?.completed).map(e => [e.id, e])).values()].sort((a,b) => Date.parse(b.date!) - Date.parse(a.date!)).slice(0,maxEvents);
      }
      type Box = MarketAllowanceBox & AllowanceBox & { header?: { season?: { year?: number } } };
      const loadBoxes = async (selected: typeof events): Promise<Box[]> => {
        const boxes: Box[] = [];
        for (let i = 0; i < selected.length; i += 4) boxes.push(...await Promise.all(selected.slice(i,i+4).map(async e => {
          try {
            const prefix = sport === "nhl" ? "nhl-shot-box" : sport === "soccer" ? `opponent-box:${sport}:${path}` : `opponent-box:${sport}`;
            const b = await cachedJson<Box>(`${prefix}:${e.id}:v1`, 6*60*60*1000, () => read(`https://site.api.espn.com/apis/site/v2/sports/${path}/summary?event=${encodeURIComponent(e.id!)}`) as Promise<Box>);
            if (b.header?.id !== e.id) return {};
            const boxSeason=b.header?.season?.year;
            if(ncaab && boxSeason!==undefined && boxSeason!==schedule.season?.year) return {};
            if (withPositions && (sport === "ncaaf" || (sport === "nfl" && !hasWarmNflParticipation()))) {
              try {
                const enriched=await enrichFootballEventRoster(sport,teamId,b,(url,key,ttl)=>cachedJson(key,ttl,()=>read(url)));
                return {...b,rosters:enriched.rosters};
              } catch { /* optional official roster must not discard the box */ }
            }
            return b;
          } catch { return {}; }
        })));
        return boxes;
      };
      const boxes = await loadBoxes(events.slice(0,8));
      const rows = aggregateOpponentMarkets(sport, teamId, boxes, now, ownProduction);
      if (!rows.length) {
        // This is a source sample count (not proof of a genuinely empty season).
        // Do not classify errors, mismatched schedules, or missing arrays as thin.
        if (scheduleVerified && events.length < 3) throw new ThinScheduleError(events.length);
        throw new Error("No verified opponent market samples");
      }
      // Team-wide samples always keep the most recent eight completed games.
      // Only a thin NCAAF/NCAAB position pack may read up to four older same-season
      // summaries, in this bounded background task; no paid Odds API calls.
      let positionAllowances: PositionAllowance | null = null;
      if (withPositions) {
        try {
          positionAllowances = buildCoachPositionEvidence(sport, teamId, boxes, now);
          if (sport === "ncaaf" && positionAllowances && events.length > 8) {
            positionAllowances = await recoverThinNcaafPositionEvidence(positionAllowances, teamId, boxes, schedule.season?.year, now, () => loadBoxes(events.slice(8,12)));
          } else if (ncaab && positionAllowances && events.length > 8) {
            positionAllowances = await recoverThinNcaabPositionEvidence(positionAllowances,teamId,boxes,schedule.season?.year,now,()=>loadBoxes(events.slice(8,12)));
          }
        }
        catch { /* optional evidence cannot discard valid team rows */ }
      }
      return { rows, positionAllowances, ...details };
    })).catch(error => error instanceof ThinScheduleError ? {...empty,completedScheduleGames:error.games} : empty).then(pack => {
      ready.delete(key);
      if (ready.size >= COACH_OPPONENT_LOCAL_CAPACITY) ready.delete(ready.keys().next().value!);
      ready.set(key, { expires: Date.now() + opponentPackTtl(ncaab,pack), pack });
      return pack;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
  }
  if (wait) {
    const pack = await work;
    if(ncaab && verifiedNcaabThin(pack)) return result(pack,"unavailable","unavailable");
    return result(pack.rows.length ? pack : {...fallback,...(pack.completedScheduleGames!==undefined?{completedScheduleGames:pack.completedScheduleGames}:{})}, pack.rows.length || legacy?.length ? "settled" : "unavailable", pack.rows.length ? "settled" : "unavailable");
  }
  return result(fallback, legacy?.length ? "settled" : "pending", "pending");
}
