// Shared store for cache + rate-limit state.
//
// In a single-instance deployment everything lives in-process (Maps). To run
// MULTIPLE server instances behind a load balancer, set REDIS_URL — cache
// entries and rate-limit buckets then live in Redis so every instance shares
// the same view (a per-IP/per-user limit stays a single limit no matter which
// instance serves the request, and a cached odds payload is reused across all
// instances instead of each one re-hitting the paid upstream).
//
// Redis is OPTIONAL. With no REDIS_URL the code behaves exactly as before. Any
// Redis error fails OPEN (cache miss / allow the request) so a Redis hiccup can
// never take the API down — at worst we briefly fall back to per-instance state.
import Redis from "ioredis";
import { logger } from "./logger";

let redisClient: Redis | null | undefined; // undefined = not yet initialized

function getRedis(): Redis | null {
  if (redisClient !== undefined) return redisClient;
  const url = process.env.REDIS_URL;
  if (!url) {
    redisClient = null;
    return null;
  }
  try {
    const client = new Redis(url, {
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      connectTimeout: 5000,
      // Cap reconnection backoff so a down Redis doesn't spin hot.
      retryStrategy: (times) => Math.min(times * 200, 3000),
    });
    client.on("error", (err: Error) => {
      logger.warn({ err: err?.message }, "redis error (store fails open)");
    });
    client.on("connect", () => logger.info("redis store connected"));
    redisClient = client;
    logger.info("redis store enabled (shared cache + rate limits)");
    return client;
  } catch (err) {
    logger.warn(
      { err: (err as Error)?.message },
      "redis init failed; using in-memory store",
    );
    redisClient = null;
    return null;
  }
}

export function redisEnabled(): boolean {
  return getRedis() !== null;
}

// ---------------------------------------------------------------------------
// Cache (JSON value + TTL)
// ---------------------------------------------------------------------------
type CacheEntry = { value: unknown; expiresAt: number };
const CACHE_MAX = 200;
const memCache = new Map<string, CacheEntry>();
type OddsMemoryCache = {
  entries: Map<string, CacheEntry & { size: number }>;
  bytes: number;
  maxBytes: number;
  maxEntries: number;
};
const bulkOddsMemory: OddsMemoryCache = {
  entries: new Map(), bytes: 0, maxBytes: 12 * 1024 * 1024, maxEntries: 128,
};
const eventOddsMemory: OddsMemoryCache = {
  entries: new Map(), bytes: 0, maxBytes: 24 * 1024 * 1024, maxEntries: 384,
};
// Prevent high-volume ESPN box-score writes from evicting the live calendar
// or current-season NCAA research packs. These are byte- and entry-bounded
// cache partitions, not an extension of their evidence or quote TTLs.
const calendarMemory: OddsMemoryCache = {
  entries: new Map(), bytes: 0, maxBytes: 512 * 1024, maxEntries: 2,
};
const ncaabPackMemory: OddsMemoryCache = {
  entries: new Map(), bytes: 0, maxBytes: 16 * 1024 * 1024, maxEntries: 512,
};
const schoolEvidenceMemory: OddsMemoryCache = {
  entries: new Map(), bytes: 0, maxBytes: 8 * 1024 * 1024, maxEntries: 128,
};
const retainedOddsPrefix = "coach:odds-retained:";

function oddsMemoryCache(key: string): OddsMemoryCache | undefined {
  const source = key.startsWith(retainedOddsPrefix) ? key.slice(retainedOddsPrefix.length) : key;
  if (source === "odds:sportslist:v1") return calendarMemory;
  if (source.startsWith("opponent-markets:ncaab:")) return ncaabPackMemory;
  if (source.startsWith("coach-ncaab-school-evidence:")) return schoolEvidenceMemory;
  if (/^odds:[^:]+:us:v4$/.test(source)) return bulkOddsMemory;
  if (/^(odds:[^:]+:us:alt:|props(?:-[^:]+)?:production:)/.test(source)) return eventOddsMemory;
  return undefined;
}

function removeOddsMemoryEntry(cache: OddsMemoryCache, key: string): void {
  const entry = cache.entries.get(key);
  if (!entry) return;
  cache.bytes -= entry.size;
  cache.entries.delete(key);
}

export async function cacheGet<T>(key: string): Promise<T | undefined> {
  const r = getRedis();
  if (r) {
    try {
      const raw = await r.get(`cache:${key}`);
      if (raw == null) return undefined;
      return JSON.parse(raw) as T;
    } catch (err) {
      logger.warn(
        { err: (err as Error)?.message },
        "redis cacheGet failed; falling back to in-memory cache",
      );
      // fall through to the in-memory path (degraded, per-instance)
    }
  }
  const now = Date.now();
  const oddsCache = oddsMemoryCache(key);
  const entries = oddsCache?.entries ?? memCache;
  const hit = entries.get(key);
  if (hit && hit.expiresAt > now) {
    // refresh LRU ordering
    if (oddsCache) {
      const entry = oddsCache.entries.get(key)!;
      oddsCache.entries.delete(key);
      oddsCache.entries.set(key, entry);
    } else {
      memCache.delete(key);
      memCache.set(key, hit);
    }
    return hit.value as T;
  }
  if (oddsCache) removeOddsMemoryEntry(oddsCache, key);
  return undefined;
}

export async function cacheSet<T>(
  key: string,
  value: T,
  ttlMs: number,
): Promise<void> {
  if (value === undefined) return; // can't serialize; treat as uncacheable
  const r = getRedis();
  if (r) {
    try {
      await r.set(`cache:${key}`, JSON.stringify(value), "PX", ttlMs);
      return;
    } catch (err) {
      logger.warn(
        { err: (err as Error)?.message },
        "redis cacheSet failed; falling back to in-memory cache",
      );
      // fall through to the in-memory path (degraded, per-instance)
    }
  }
  const oddsCache = oddsMemoryCache(key);
  if (oddsCache) {
    const size = Buffer.byteLength(JSON.stringify(value));
    if (size > oddsCache.maxBytes) return;
    removeOddsMemoryEntry(oddsCache, key);
    while (oddsCache.bytes + size > oddsCache.maxBytes || oddsCache.entries.size >= oddsCache.maxEntries) {
      const oldest = oddsCache.entries.keys().next().value;
      if (oldest === undefined) break;
      removeOddsMemoryEntry(oddsCache, oldest);
    }
    oddsCache.bytes += size;
    oddsCache.entries.set(key, { value, expiresAt: Date.now() + ttlMs, size });
    return;
  }
  if (!memCache.has(key) && memCache.size >= CACHE_MAX) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
  memCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

// ---------------------------------------------------------------------------
// Rate limiting (sliding window)
// ---------------------------------------------------------------------------
// Atomic sliding-window counter in Redis: drop expired members, count, and only
// then admit (matching the in-memory semantics — up to `max` per window, the
// (max+1)-th is rejected WITHOUT consuming a slot). Returns 1 when limited.
const RL_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
if count >= max then
  return 1
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return 0
`;

const rlMem = new Map<string, number[]>();
const RL_MAX_KEYS = 5000;

// Returns true when the request should be rejected (limit exceeded).
export async function rateLimitHit(
  bucketKey: string,
  windowMs: number,
  max: number,
): Promise<boolean> {
  const now = Date.now();
  const r = getRedis();
  if (r) {
    try {
      const member = `${now}-${Math.random().toString(36).slice(2)}`;
      const limited = (await r.eval(
        RL_LUA,
        1,
        `rl:${bucketKey}`,
        String(now),
        String(windowMs),
        String(max),
        member,
      )) as number;
      return limited === 1;
    } catch (err) {
      logger.warn(
        { err: (err as Error)?.message },
        "redis rateLimit failed; falling back to in-memory limiter",
      );
      // fall through to the in-memory limiter (degraded, per-instance) rather
      // than disabling rate limiting entirely during a Redis outage.
    }
  }
  const arr = (rlMem.get(bucketKey) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    rlMem.set(bucketKey, arr);
    return true;
  }
  arr.push(now);
  if (rlMem.size >= RL_MAX_KEYS) {
    const oldest = rlMem.keys().next().value;
    if (oldest !== undefined) rlMem.delete(oldest);
  }
  rlMem.set(bucketKey, arr);
  return false;
}

const localCreditReservations = new Map<string, number>();
let localReservationDay = "";

/** Reserve the upper-bound cost before an upstream call. */
export async function reserveDailyOddsCredits(caller: string, credits: number, limit: number, requireRedis = false): Promise<boolean> {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (credits === 0 && !requireRedis) return true;
  const key = `odds-credits:${day}:${caller}`;
  const redis = getRedis();
  if (redis) {
    try {
      return (await redis.eval(
        "local used=tonumber(redis.call('GET',KEYS[1]) or '0'); if used+tonumber(ARGV[1])>tonumber(ARGV[2]) then return 0 end; redis.call('INCRBY',KEYS[1],ARGV[1]); redis.call('EXPIRE',KEYS[1],86400); return 1",
        1, key, credits, limit,
      )) === 1;
    } catch {
      logger.warn({ caller }, "odds credit reservation unavailable");
      return false;
    }
  }
  if (requireRedis || process.env.REDIS_URL) return false;
  if (day !== localReservationDay) { localCreditReservations.clear(); localReservationDay = day; }
  const used = localCreditReservations.get(key) ?? 0;
  if (used + credits > limit) return false;
  localCreditReservations.set(key, used + credits);
  return true;
}

/** Dedicated cross-instance AI budget AND per-event cooldown. Fail closed:
 * no memory fallback, no retries/credit refunds, no sharing of odds credits.
 * One Lua operation prevents two replicas reserving the same event. */
export async function reserveCoachAiResearchCall(eventKey: string, limit: number): Promise<boolean> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return false;
  const redis = getRedis();
  if (!redis) return false;
  const day = new Date().toISOString().slice(0, 10);
  try {
    return (await redis.eval(
      "if redis.call('EXISTS',KEYS[2])==1 then return 0 end; local used=tonumber(redis.call('GET',KEYS[1]) or '0'); if used>=tonumber(ARGV[1]) then return 0 end; redis.call('INCR',KEYS[1]); redis.call('EXPIRE',KEYS[1],172800); redis.call('SET',KEYS[2],'1','EX',1800); return 1",
      2, `coach:ai-research:daily:${day}`, `coach:ai-research:attempt:${eventKey}`, limit,
    )) === 1;
  } catch {
    logger.warn("coach AI research reservation unavailable");
    return false;
  }
}
