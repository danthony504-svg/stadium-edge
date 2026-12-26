import { coachSoccerLeagueHint } from "./coachSoccerLeagueHint.js";
import { cacheGet } from "./store.js";
import { cachedJson, ESPN_SPORT_PATHS } from "./sports.js";
import { aggregateOpponentMarkets, opponentMarketRules, type MarketAllowanceBox, type MarketAllowanceRow } from "./opponentMarketAllowance.js";
import { buildCoachPositionEvidence, supportsCoachPositionEvidence } from "./coachPositionEvidence.js";
import { hasWarmNflParticipation } from "./coachNflParticipation.js";
import type { AllowanceBox, PositionAllowance } from "./positionAllowance.js";

type Pack = { rows: MarketAllowanceRow[]; positionAllowances: PositionAllowance | null };
type State = "settled" | "pending" | "unavailable";
type PackResult = Pack & { state: State; positionState: State };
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
  const baseKey = sport + ":" + teamId + (ownProduction ? ":production" : "");
  // Soccer's default is UCL, but a verified scoreboard can place the team
  // in another supported competition. Keep separate cache entries so a
  // UCL miss cannot suppress a real domestic-league history.
  const path = (sport === "soccer" ? coachSoccerLeagueHint(teamId) : undefined) ?? ESPN_SPORT_PATHS[sport];
  const key = sport === "soccer" ? baseKey + ":" + path : sport === "nfl" && withPositions && hasWarmNflParticipation() ? baseKey + ":nflverse" : baseKey;
  const old = ready.get(key);
  if (old && old.expires > Date.now() && old.pack.rows.length) return result(old.pack, "settled");
  const legacyKey = `opponent-markets:${baseKey}:v5`;
  const cacheKey = `opponent-markets:${key}:v8`;
  const shared = await cacheGet<Pack>(cacheKey).catch(() => undefined);
  if (shared?.rows.length) return result(shared, "settled");
  // The old team cache remains usable during rollout; do not expose an empty
  // board solely because a new positional pack has not been populated yet.
  const prior = (key !== baseKey && sport === "nfl" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v8`).catch(() => undefined) : undefined)
    ?? await cacheGet<Pack>(`opponent-markets:${key}:v7`).catch(() => undefined)
    ?? (sport === "nfl" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v7`).catch(() => undefined) : undefined)
    ?? (sport === "soccer" ? await cacheGet<Pack>(`opponent-markets:${baseKey}:v7`).catch(() => undefined) : undefined)
    ?? await cacheGet<Pack>(`opponent-markets:${baseKey}:v6`).catch(() => undefined);
  const legacy = prior?.rows?.length ? prior.rows : await cacheGet<MarketAllowanceRow[]>(legacyKey).catch(() => undefined);
  if (!withPositions && legacy?.length) return result({ rows: legacy, positionAllowances: null }, "settled");
  const fallback = { rows: legacy ?? [], positionAllowances: null };
  if (old && old.expires > Date.now()) return result(fallback, legacy?.length ? "settled" : "unavailable", "unavailable");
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
        events?: Array<{ id?: string; date?: string; competitions?: Array<{ status?: { type?: { completed?: boolean } } }> }>;
      };
      if ((schedule.events ?? []).filter(e => e.competitions?.[0]?.status?.type?.completed).length < 3 && Number.isSafeInteger(schedule.season?.year) && schedule.season?.type !== 2) {
        const regular = await read(`https://site.api.espn.com/apis/site/v2/sports/${path}/teams/${encodeURIComponent(teamId)}/schedule?season=${schedule.season!.year}&seasontype=2`) as typeof schedule;
        if (regular.season?.year === schedule.season?.year) schedule = { ...schedule, events: [...(schedule.events ?? []), ...(regular.events ?? [])] };
      }
      const now = Date.now();
      const events = [...new Map((schedule.events ?? []).filter(e => e.id && e.date && Date.parse(e.date) < now && e.competitions?.[0]?.status?.type?.completed).map(e => [e.id, e])).values()].sort((a,b) => Date.parse(b.date!) - Date.parse(a.date!)).slice(0,8);
      const boxes: (MarketAllowanceBox & AllowanceBox)[] = [];
      for (let i = 0; i < events.length; i += 4) boxes.push(...await Promise.all(events.slice(i,i+4).map(async e => {
        try {
          const prefix = sport === "nhl" ? "nhl-shot-box" : sport === "soccer" ? `opponent-box:${sport}:${path}` : `opponent-box:${sport}`;
          const b = await cachedJson<MarketAllowanceBox & AllowanceBox>(`${prefix}:${e.id}:v1`, 6*60*60*1000, () => read(`https://site.api.espn.com/apis/site/v2/sports/${path}/summary?event=${encodeURIComponent(e.id!)}`) as Promise<MarketAllowanceBox & AllowanceBox>);
          return b.header?.id === e.id ? b : {};
        } catch { return {}; }
      })));
      const rows = aggregateOpponentMarkets(sport, teamId, boxes, now, ownProduction);
      if (!rows.length) throw new Error("No verified opponent market samples");
      // Same verified box scores, same bounded background work and cache;
      // no additional ESPN summary or Odds API call.
      let positionAllowances: PositionAllowance | null = null;
      if (withPositions) {
        try { positionAllowances = buildCoachPositionEvidence(sport, teamId, boxes, now); }
        catch { /* optional evidence cannot discard valid team rows */ }
      }
      return { rows, positionAllowances };
    })).catch(() => empty).then(pack => {
      if (ready.size >= 256) ready.delete(ready.keys().next().value!);
      ready.set(key, { expires: Date.now() + (pack.rows.length ? 60*60*1000 : 60*1000), pack });
      return pack;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
  }
  if (wait) {
    const pack = await work;
    return result(pack.rows.length ? pack : fallback, pack.rows.length || legacy?.length ? "settled" : "unavailable", pack.rows.length ? "settled" : "unavailable");
  }
  return result(fallback, legacy?.length ? "settled" : "pending", "pending");
}
