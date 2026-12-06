import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { lt } from "drizzle-orm";
import { readStoredCoachOdds } from "./coachOddsCache.js";
import { ODDS_SPORT_KEYS, resolveOddsKeys } from "./sports.js";

const compress = promisify(gzip);
const INTERVAL_MS = 5 * 60_000;
const SLOTS = 24;
const MAX_COMPRESSED_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 600;
type CachedEvent = { id: string; sport_key: string; commence_time: string };

export async function readCoachArchiveBoard(sports: readonly string[], at = Date.now(), read = readStoredCoachOdds) {
  const missing: string[] = [];
  const sources: Record<string, unknown> = Object.create(null);
  const events = new Map<string, CachedEvent>();
  async function capture<T>(key: string, required: boolean): Promise<T | undefined> {
    const value = await read<T>(key);
    if (value === undefined) {
      if (required) missing.push(key);
    } else {
      sources[key] = value;
    }
    return value;
  }

  for (const sport of sports) {
    for (const key of await resolveOddsKeys(sport, true)) {
      if (`odds:${key}:us:v4` in sources) continue;
      const games = await capture<CachedEvent[]>(`odds:${key}:us:v4`, true);
      for (const event of games ?? []) {
        const startsAt = Date.parse(event.commence_time);
        if (startsAt > at && startsAt < at + 48 * 3600_000) {
          events.set(`${event.sport_key}:${event.id}`, event);
        }
      }
    }
  }
  if (events.size > MAX_EVENTS) throw new Error("coach board archive event limit exceeded");

  // Store the raw quote families currently in cache. Include absent keys
  // explicitly so a replay can distinguish partial market coverage.
  const playerSports = /^(basketball_nba|basketball_wnba|basketball_ncaab|americanfootball_nfl|americanfootball_ncaaf|baseball_mlb|icehockey_nhl|soccer_fifa_world_cup)$/;
  const prefixes = ["props-qh:v2", "props-alt:v1", "props-alt-ext:v2", "props-ext:v1", "props-dst:v1"];
  const missingOptionalKeys: string[] = [];
  for (const event of events.values()) {
    const scope = `${event.sport_key}:${event.id}`;
    const optionalKeys = [`odds:${event.sport_key}:us:alt:${event.id}:v8`];
    if (playerSports.test(event.sport_key)) {
      await capture(`props:production:${scope}`, true);
      for (const family of prefixes) {
        const [prefix, version] = family.split(":");
        optionalKeys.push(`${prefix}:production:${scope}:${version}`);
      }
    }
    await Promise.all(optionalKeys.map(async key => {
      if (await capture(key, false) === undefined) missingOptionalKeys.push(key);
    }));
  }
  return {
    version: 1, capturedAt: new Date(at).toISOString(), sports, eventCount: events.size,
    missingRequiredKeys: missing, missingOptionalKeys, sources,
  };
}

export async function archiveSharedCoachBoard() {
  const at = Date.now();
  const key = `coach-board-archive:v1:${Math.floor(at / INTERVAL_MS) % SLOTS}`;
  const snapshot = await readCoachArchiveBoard(Object.keys(ODDS_SPORT_KEYS), at);
  const summary = { events: snapshot.eventCount, missingRequiredKeys: snapshot.missingRequiredKeys.length,
    missingOptionalKeys: snapshot.missingOptionalKeys.length };
  if (!snapshot.eventCount) return { status: "empty", ...summary };
  const buffer = await compress(JSON.stringify(snapshot));
  if (buffer.length > MAX_COMPRESSED_BYTES) return { status: "oversize", ...summary };
  const updatedAt = new Date(at);
  const value = { encoding: "gzip+base64", ...summary, payload: buffer.toString("base64") };
  const { appKvTable, db } = await import("@workspace/db");
  await db.insert(appKvTable).values({ key, value, updatedAt }).onConflictDoUpdate({
    target: appKvTable.key, set: { value, updatedAt }, setWhere: lt(appKvTable.updatedAt, updatedAt),
  });
  return { status: "saved", ...summary, compressedBytes: buffer.length };
}
