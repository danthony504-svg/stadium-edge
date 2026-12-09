import type { EventMeta } from "./quoteStore.js";

// Which events deserve a provider read right now. Games closer to the start get
// read more often; games already started, or too far out, are not read at all.

export type RefreshTier = { withinMs: number; everyMs: number };

export const DEFAULT_REFRESH_TIERS: readonly RefreshTier[] = [
  { withinMs: 90 * 60_000, everyMs: 10 * 60_000 },
  { withinMs: 6 * 60 * 60_000, everyMs: 20 * 60_000 },
  { withinMs: 24 * 60 * 60_000, everyMs: 60 * 60_000 },
];

export function planRefresh(args: {
  events: readonly EventMeta[];
  lastFetchedAt: (sport: string, gameId: string) => number | undefined;
  now: number;
  maxPerTick?: number;
  tiers?: readonly RefreshTier[];
}): EventMeta[] {
  const tiers = args.tiers ?? DEFAULT_REFRESH_TIERS;
  const due: Array<{ meta: EventMeta; overdue: number; start: number }> = [];
  for (const meta of args.events) {
    const start = Date.parse(meta.startsAt);
    if (!Number.isFinite(start)) continue;
    const until = start - args.now;
    if (until <= 0) continue;
    const tier = tiers.find(t => until <= t.withinMs);
    if (!tier) continue;
    const last = args.lastFetchedAt(meta.sport, meta.gameId);
    const age = last === undefined ? Infinity : args.now - last;
    if (age < tier.everyMs) continue;
    due.push({ meta, overdue: age === Infinity ? Number.MAX_SAFE_INTEGER : age / tier.everyMs, start });
  }
  due.sort((a, b) => b.overdue - a.overdue || a.start - b.start);
  return due.slice(0, args.maxPerTick ?? 6).map(d => d.meta);
}
