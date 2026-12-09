import type { EventMeta, Ladder } from "./quoteStore.js";
import { rungKey, type SimPool } from "./simPool.js";

// Decides which rungs of an event need a simulation. One simulation request
// covers a whole ladder, so work is counted in rungs actually missing or stale,
// never in rows the board happens to list.

export type SimPlanConfig = {
  /** A sim older than this is redone (default 6h). */
  maxSimAgeMs: number;
  /** A price move of at least this many American points makes the rung stale. */
  priceMoveCents: number;
  /** Cap on rungs sent for one event in one tick. */
  maxRungsPerEvent: number;
};

export const DEFAULT_SIM_PLAN: SimPlanConfig = { maxSimAgeMs: 6 * 60 * 60_000, priceMoveCents: 25, maxRungsPerEvent: 120 };

export type SimJob = { meta: EventMeta; rungs: Array<{ player: string; athleteId: string | null; marketKey: string; side: "Over" | "Under"; line: number; price: number }> };

function priceMoved(a: number, b: number, cents: number): boolean {
  // Compare in implied-probability space so -110 to -120 and +150 to +160 are measured alike.
  const imp = (o: number) => (o > 0 ? 100 / (o + 100) : -o / (-o + 100));
  return Math.abs(imp(a) - imp(b)) * 10_000 >= cents;
}

export function planEventSim(meta: EventMeta, ladders: readonly Ladder[], pool: SimPool, now: number, cfg: SimPlanConfig = DEFAULT_SIM_PLAN): SimJob | null {
  const rungs: SimJob["rungs"] = [];
  for (const ladder of ladders) {
    for (const q of ladder.rungs) {
      const existing = pool.get(rungKey({ sport: q.sport, gameId: q.gameId, athleteId: q.athleteId, player: q.player, marketKey: q.marketKey, side: q.side, line: q.line }));
      const stale = !existing || now - existing.simulatedAt > cfg.maxSimAgeMs || priceMoved(existing.simulatedPrice, q.price, cfg.priceMoveCents);
      if (stale) rungs.push({ player: q.player, athleteId: q.athleteId, marketKey: q.marketKey, side: q.side, line: q.line, price: q.price });
    }
  }
  if (!rungs.length) return null;
  // Main lines before alt rungs of the same ladder is not needed: rungs are already
  // sorted by line inside a ladder. Cap deterministically by ladder order.
  return { meta, rungs: rungs.slice(0, cfg.maxRungsPerEvent) };
}

/** Events to simulate this tick: soonest start first, never-simulated before refreshed. */
export function pickSimEvents(events: readonly EventMeta[], pool: SimPool, now: number, maxEvents: number): EventMeta[] {
  const upcoming = events.filter(e => Date.parse(e.startsAt) > now);
  return upcoming
    .map(meta => ({ meta, last: pool.lastGameSimAt(meta.sport, meta.gameId), start: Date.parse(meta.startsAt) }))
    .sort((a, b) => (a.last === undefined ? 0 : 1) - (b.last === undefined ? 0 : 1) || a.start - b.start)
    .slice(0, maxEvents)
    .map(x => x.meta);
}
