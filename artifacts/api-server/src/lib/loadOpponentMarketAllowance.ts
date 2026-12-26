import { enrichFootballEventRoster } from "./coachFootballEventRoster.js";
import { coachSoccerLeagueHint } from "./coachSoccerLeagueHint.js";
import { readFreshWarmPack } from "./coachEvidenceWarmCycle.js";
import { cacheGet } from "./store.js";
import { cachedJson, ESPN_SPORT_PATHS } from "./sports.js";
import { aggregateOpponentMarkets, opponentMarketRules, type MarketAllowanceBox, type MarketAllowanceRow } from "./opponentMarketAllowance.js";
import { buildCoachPositionEvidence, recoverThinNcaafPositionEvidence, supportsCoachPositionEvidence } from "./coachPositionEvidence.js";
import { hasWarmNflParticipation } from "./coachNflParticipation.js";
import type { AllowanceBox, PositionAllowance } from "./positionAllowance.js";

type Pack = { rows: MarketAllowanceRow[]; positionAllowances: PositionAllowance | null; completedScheduleGames?: number };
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

function coachOpponentKey(sport:string,teamId:string,ownProduction=false) {
  const withPositions=!ownProduction&&supportsCoachPositionEvidence(sport);
  const baseKey=sport+":"+teamId+(ownProduction?":production":"");
  const path=(sport==="soccer"?coachSoccerLeagueHint(teamId):undefined)??ESPN_SPORT_PATHS[sport];
  const key=sport==="soccer"?baseKey+":"+path:sport==="nfl"&&withPositions&&hasWarmNflParticipation()?baseKey+":nflverse":baseKey;
  const version=withPositions&&sport==="ncaaf"?"v11":withPositions&&["nfl","soccer"].includes(sport)?"v10":withPositions&&["nba","wnba","ncaab"].includes(sport)?"v12":"v8";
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
    ...(pack.completedScheduleGames !== undefined ? {completedScheduleGames:pack.completedScheduleGames}: {})};
}
/** A cache-only read, never enqueues work or calls a data provider. */
export async function peekCoachOpponentMarketAllowance(sport:string,teamId:string) {
  const {cacheKey,key}=coachOpponentKey(sport,teamId);
  const local=ready.get(key);
  const pack=await readFreshWarmPack(local?.pack.rows.length?local:undefined,()=>cacheGet<Pack>(cacheKey).catch(()=>undefined));
  return coachWarmPackStatus(pack ?? (local && local.expires>Date.now()?local.pack:empty));
}

/** Coach gets cached evidence immediately; cold work prewarms in background, not on ticket's critical path. */
export async function opponentMarketAllowance(sport: string, teamId: string, wait = false, ownProduction = false): Promise<MarketAllowanceRow[]> {
  return (await opponentMarketAllowanceWithState(sport, teamId, wait, ownProduction)).rows;
}

export async function opponentMarketAllowanceWithState(
  sport: string, teamId: string, wait = false, ownProduction = false,
): Promise<PackResult> {
  const withPositions = !ownProduction && supportsCoachPositionEvidence(sport);
  const result = (pack: Pack, state: State, positionState: State = state): PackResult =>
    ({ ...pack, state, positionState: withPositions && (positionState !== "settled" ||
      Boolean(pack.positionAllowances?.thresholds?.length || pack.positionAllowances?.rows.length))
      ? positionState : "unavailable" });
  if (!opponentMarketRules(sport).length) return result(empty, "unavailable");
  const {baseKey,path,key,version,cacheKey}=coachOpponentKey(sport,teamId,ownProduction);
  const old = ready.get(key);
  if (old && old.expires > Date.now() && old.pack.rows.length) return result(old.pack, "settled");
  const legacyKey = `opponent-markets:${baseKey}:v5`;
  const shared = await cacheGet<Pack>(cacheKey).catch(() => undefined);
  if (shared?.rows.length) return result(shared, "settled");
  // The old team cache remains usable during rollout; do not expose an empty
  // board solely because a new positional pack has not been populated yet.
  const prior = (version === "v11" ? await cacheGet<Pack>(`opponent-markets:${key}:v10`).catch(() => undefined) : undefined)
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
    work = bounded(() => cachedJson(cacheKey, 60 * 60 * 1000, async (): Promise<Pack> => {
      const read = async (url: string) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) throw Error("opponent source unavailable");
        return r.json();
      };
      let schedule = await read(`https://site.api.espn.com/apis/site/v2/sports/${path}/teams/${encodeURIComponent(teamId)}/schedule`) as {
        season?: { year?: number; type?: number };
        team?: {id?:string};
        events?: Array<{ id?: string; date?: string; competitions?: Array<{ status?: { type?: { completed?: boolean } } }> }>;
      };
      let scheduleVerified = Array.isArray(schedule.events) && schedule.team?.id===teamId;
      if ((schedule.events ?? []).filter(e => e.competitions?.[0]?.status?.type?.completed).length < (withPositions ? 5 : 3) && Number.isSafeInteger(schedule.season?.year) && schedule.season?.type !== 2) {
        const regular = await read(`https://site.api.espn.com/apis/site/v2/sports/${path}/teams/${encodeURIComponent(teamId)}/schedule?season=${schedule.season!.year}&seasontype=2`) as typeof schedule;
        scheduleVerified = scheduleVerified && Array.isArray(regular.events) && regular.team?.id===teamId && regular.season?.year===schedule.season?.year;
        if (regular.season?.year === schedule.season?.year) schedule = { ...schedule, events: [...(schedule.events ?? []), ...(regular.events ?? [])] };
      }
      const now = Date.now();
      const events = [...new Map((schedule.events ?? []).filter(e => e.id && e.date && Date.parse(e.date) < now && e.competitions?.[0]?.status?.type?.completed).map(e => [e.id, e])).values()].sort((a,b) => Date.parse(b.date!) - Date.parse(a.date!)).slice(0,withPositions && sport === "ncaaf" ? 12 : 8);
      type Box = MarketAllowanceBox & AllowanceBox & { header?: { season?: { year?: number } } };
      const loadBoxes = async (selected: typeof events): Promise<Box[]> => {
        const boxes: Box[] = [];
        for (let i = 0; i < selected.length; i += 4) boxes.push(...await Promise.all(selected.slice(i,i+4).map(async e => {
          try {
            const prefix = sport === "nhl" ? "nhl-shot-box" : sport === "soccer" ? `opponent-box:${sport}:${path}` : `opponent-box:${sport}`;
            const b = await cachedJson<Box>(`${prefix}:${e.id}:v1`, 6*60*60*1000, () => read(`https://site.api.espn.com/apis/site/v2/sports/${path}/summary?event=${encodeURIComponent(e.id!)}`) as Promise<Box>);
            if (b.header?.id !== e.id) return {};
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
      // Only a thin NCAAF position pack may read up to four older same-season
      // summaries, in this bounded background task; no paid Odds API calls.
      let positionAllowances: PositionAllowance | null = null;
      if (withPositions) {
        try {
          positionAllowances = buildCoachPositionEvidence(sport, teamId, boxes, now);
          if (sport === "ncaaf" && positionAllowances && events.length > 8) {
            positionAllowances = await recoverThinNcaafPositionEvidence(positionAllowances, teamId, boxes, schedule.season?.year, now, () => loadBoxes(events.slice(8,12)));
          }
        }
        catch { /* optional evidence cannot discard valid team rows */ }
      }
      return { rows, positionAllowances };
    })).catch(error => error instanceof ThinScheduleError ? {...empty,completedScheduleGames:error.games} : empty).then(pack => {
      if (!ready.has(key) && ready.size >= 256) ready.delete(ready.keys().next().value!);
      ready.set(key, { expires: Date.now() + (pack.rows.length ? 60*60*1000 : 60*1000), pack });
      return pack;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
  }
  if (wait) {
    const pack = await work;
    return result(pack.rows.length ? pack : {...fallback,...(pack.completedScheduleGames!==undefined?{completedScheduleGames:pack.completedScheduleGames}:{})}, pack.rows.length || legacy?.length ? "settled" : "unavailable", pack.rows.length ? "settled" : "unavailable");
  }
  return result(fallback, legacy?.length ? "settled" : "pending", "pending");
}
