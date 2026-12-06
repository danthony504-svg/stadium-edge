import { countOddsOperationalEvent } from "./oddsOperationalSummary.js";
import { logger } from "./logger.js";
import { oddsProviderFetch, reportOddsOperationalAlert, type OddsCaller } from "./oddsProviderQuota.js";
import { rememberCoachOddsSource } from "./coachOddsCache.js";
import { createSingleFlight } from "./singleFlight.js";
import { cacheGet, cacheSet, rateLimitHit } from "./store.js";

const region = "us";
const ttlMs = 5 * 60_000;
const seedMarkets: ReadonlyArray<readonly [string, string]> = [
  ["basketball_nba", "h2h,spreads,totals"],
  ["americanfootball_nfl", "h2h,spreads,totals"],
  ["icehockey_nhl", "h2h,spreads,totals"],
  ["basketball_ncaab", "h2h,spreads,totals"],
  ["americanfootball_ncaaf", "h2h,spreads,totals"],
  ["soccer_uefa_champs_league", "h2h,spreads,totals"],
  ["mma_mixed_martial_arts", "h2h,totals"],
];
const fallbackMarkets = new Set(seedMarkets.map(([key]) => key));
let startup: Promise<void> | undefined;
const fill = createSingleFlight();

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
  const rows = await rememberCoachOddsSource(cacheKey, () => fetchBulkOdds<T>(key, markets, caller, signal));
  await cacheSet(cacheKey, rows, ttlMs);
  return rows;
}

export function startOddsCacheSeed(): void {
  if (startup || process.env.ODDS_CACHE_BOOTSTRAP !== "1") return;
  startup = (async () => {
    const signal = AbortSignal.timeout(8_000);
    const results = await Promise.allSettled(seedMarkets.map(async ([key, markets]) => {
      if (await cacheGet(bulkOddsCacheKey(key)) !== undefined) return "warm";
      await storeBoard(key, markets, "odds_cache_bootstrap", signal);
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
  logger.warn({ sportKey: key }, "bulk odds cache miss");
  countOddsOperationalEvent("cacheMisses");
  reportOddsOperationalAlert("bulk-odds-cache-miss", `Stadium Edge bulk odds cache miss (${key}).`);
  if (!allowProvider || !fallbackMarkets.has(key)) throw new Error("Bulk odds missing");
  return fill(bulkOddsCacheKey(key), async () => {
    const ready = await cacheGet<T[]>(bulkOddsCacheKey(key));
    if (ready !== undefined) return ready;
    if (await rateLimitHit(`odds-cache-fallback:${key}`, 60_000, 1) ||
        await rateLimitHit("odds-cache-fallback", 60_000, 2)) throw new Error("Odds fallback pacing limit reached");
    return storeBoard<T>(key, markets, "odds_cache_fallback", AbortSignal.timeout(2_500));
  });
}
