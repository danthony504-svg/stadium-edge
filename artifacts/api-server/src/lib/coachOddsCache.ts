import { cacheGet, cacheSet, rateLimitHit, reserveDailyOddsCredits } from "./store.js";
import { createSingleFlight } from "./singleFlight.js";
import { logger } from "./logger.js";

export class CoachOddsCacheMiss extends Error {
  constructor() {
    super("COACH_ODDS_CACHE_MISS");
  }
}

// Keep an expiry marker for recently populated entries. The ordinary cache
// keeps its existing freshness TTL. An expired quote is never a Coach input.
export async function rememberOddsCacheFill<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const value = await load();
  if (value != null) await cacheSet(`coach:odds-seen:${key}`, true, ttlMs * 2);
  return value;
}

/** Coach reads only. A recently expired bulk entry can enqueue a bounded refresh for the next build. */
export function createCoachOddsReader(reserve = reserveDailyOddsCredits) {
  const refresh = createSingleFlight();
  return async function readCoachOddsCache<T>(
    key: string,
    fallback?: { maxCredits: number; load: (signal: AbortSignal) => Promise<T>; ttlMs: number },
  ): Promise<T> {
    const value = await cacheGet<T>(key);
    if (value !== undefined) return value;
    if (fallback) {
      void refresh(key, async () => {
        if (await cacheGet<T>(key) !== undefined) return;
        if (!await cacheGet<boolean>(`coach:odds-seen:${key}`)) return;
        if (await rateLimitHit(`coach-odds-stale:${key}`, 60_000, 1)) return;
        if (await rateLimitHit("coach-odds-stale", 60_000, 2)) return;
        if (!await reserve("coach_stale_refresh", fallback.maxCredits, 60, true)) return;
        const updated = await rememberOddsCacheFill(key, fallback.ttlMs, () =>
          fallback.load(AbortSignal.timeout(2_500)));
        await cacheSet(key, updated, fallback.ttlMs);
      }).catch(() => logger.info("Coach odds stale refresh did not complete"));
    }
    throw new CoachOddsCacheMiss();
  };
}

export const readCoachOddsCache = createCoachOddsReader();
