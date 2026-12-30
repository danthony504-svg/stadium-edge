import { logger } from "./logger.js";
import { oddsProviderFetch, reportOddsOperationalAlert, type OddsCaller } from "./oddsProviderQuota.js";
import { rememberCoachOddsSource, rememberOddsCacheFill } from "./coachOddsCache.js";
import { createSingleFlight } from "./singleFlight.js";
import { cacheGet, cacheSet, rateLimitHit } from "./store.js";
import { CONFIGURED_SOCCER_ODDS_KEYS, activeConfiguredSoccerOddsKeys } from "./activeTennisOddsKeys.js";

const region = "us";
const ttlMs = 5 * 60_000;
const seedMarkets: ReadonlyArray<readonly [string, string]> = [
  ["basketball_nba", "h2h,spreads,totals"],
  ["americanfootball_nfl", "h2h,spreads,totals"],
  ["icehockey_nhl", "h2h,spreads,totals"],
  ["basketball_ncaab", "h2h,spreads,totals"],
  ["americanfootball_ncaaf", "h2h,spreads,totals"],
  ["mma_mixed_martial_arts", "h2h,totals"],
];
const fallbackMarkets = new Set([...seedMarkets.map(([key]) => key), ...CONFIGURED_SOCCER_ODDS_KEYS]);
let startup: Promise<void> | undefined;
const fill = createSingleFlight();
const warming = new Map<string, Promise<unknown[]>>();

export const bulkOddsCacheKey = (key: string) => `odds:${key}:${region}:v4`;

export async function fetchBulkOdds<T>(key: string, markets: string, caller: OddsCaller, signal?: AbortSignal): Promise<T[]> {
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) throw new Error("ODDS_API_KEY not configured");
  const query = new URLSearchParams({ apiKey, regions: region, markets, oddsFormat: "american" });
  const response = await oddsProviderFetch(`https://api.the-odds-api.com/v4/sports/${key}/odds/?${query}`, caller, { signal });
  if (!response.ok) throw new Error(`Odds bulk upstream ${response.status}`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error("Invalid bulk odds response");
  return rows as T[];
}

async function storeBoard<T>(key: string, markets: string, caller: OddsCaller, signal: AbortSignal): Promise<T[]> {
  const cacheKey = bulkOddsCacheKey(key);
  const rows = await rememberOddsCacheFill(cacheKey, ttlMs, () => rememberCoachOddsSource(cacheKey, () => fetchBulkOdds<T>(key, markets, caller, signal)));
  await cacheSet(cacheKey, rows, ttlMs);
  return rows;
}

/** Join a scheduled or startup fill instead of issuing a parallel paid fetch. */
export function warmBulkOdds<T>(key: string, markets: string, caller: OddsCaller, signal?: AbortSignal): Promise<T[]> {
  const cacheKey = bulkOddsCacheKey(key);
  const work = fill(cacheKey, async () => {
    const cached = await cacheGet<T[]>(cacheKey);
    if (cached !== undefined) return cached;
    return storeBoard<T>(key, markets, caller, signal ?? AbortSignal.timeout(12_000));
  });
  return trackWarm(cacheKey, work);
}

function trackWarm<T>(cacheKey: string, work: Promise<T[]>): Promise<T[]> {
  warming.set(cacheKey, work);
  const clear = () => { if (warming.get(cacheKey) === work) warming.delete(cacheKey); };
  void work.then(clear, clear);
  return work;
}

export function startOddsCacheSeed(): void {
  if (startup || process.env.ODDS_CACHE_BOOTSTRAP !== "1") return;
  startup = (async () => {
    const signal = AbortSignal.timeout(8_000);
    const activeSoccer = activeConfiguredSoccerOddsKeys(await cacheGet("odds:sportslist:v1")) ?? [];
    const soccerKey = activeSoccer.includes("soccer_uefa_champs_league") ? "soccer_uefa_champs_league" : activeSoccer[0];
    const keys = soccerKey ? [...seedMarkets, [soccerKey, "h2h,spreads,totals"] as const] : seedMarkets;
    const results = await Promise.allSettled(keys.map(async ([key, markets]) => {
      if (await cacheGet(bulkOddsCacheKey(key)) !== undefined) return "warm";
      await warmBulkOdds(key, markets, "odds_cache_bootstrap", signal);
      return "seeded";
    }));
    const counts = { seeded: 0, alreadyWarm: 0, failed: 0 };
    for (const result of results) {
      if (result.status === "rejected") counts.failed++;
      else if (result.value === "seeded") counts.seeded++;
      else counts.alreadyWarm++;
    }
    logger.info(counts, "odds cache startup seed completed");
  })().catch(() => logger.warn("odds cache startup seed failed"));
}

export async function recoverBulkOdds<T>(key: string, markets: string, allowProvider: boolean): Promise<T[]> {
  await startup;
  const cached = await cacheGet<T[]>(bulkOddsCacheKey(key));
  if (cached !== undefined) return cached;
  const inProgress = warming.get(bulkOddsCacheKey(key));
  if (inProgress) {
    // Bound interactive waiting; the scheduled fill itself continues.
    const bound = AbortSignal.timeout(2_500);
    return new Promise<T[]>((resolve, reject) => {
      const abort = () => reject(new Error("Bulk odds fill still in progress"));
      bound.addEventListener("abort", abort, { once: true });
      void inProgress.then(
        rows => { bound.removeEventListener("abort", abort); resolve(rows as T[]); },
        err => { bound.removeEventListener("abort", abort); reject(err); },
      );
    });
  }
  logger.warn({ sportKey: key }, "bulk odds cache miss");
  reportOddsOperationalAlert("bulk-odds-cache-miss", `Stadium Edge bulk odds cache miss (${key}).`);
  if (!allowProvider || !fallbackMarkets.has(key)) throw new Error("Bulk odds missing");
  const cacheKey = bulkOddsCacheKey(key);
  return trackWarm(cacheKey, fill(cacheKey, async () => {
    const ready = await cacheGet<T[]>(bulkOddsCacheKey(key));
    if (ready !== undefined) return ready;
    if (await rateLimitHit(`odds-cache-fallback:${key}`, 60_000, 1) ||
        await rateLimitHit("odds-cache-fallback", 60_000, 2)) throw new Error("Odds fallback pacing limit reached");
    return storeBoard<T>(key, markets, "odds_cache_fallback", AbortSignal.timeout(2_500));
  }));
}
