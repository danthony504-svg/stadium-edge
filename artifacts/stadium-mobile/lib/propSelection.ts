import { propSimulationResultKey } from "./propSimulationResultKey.ts";
// Multi-factor prop SELECTION ranking — same six-signal rubric used for grading
// (matchup, trend, EV, injury, line-shopping, simulation) but applied to pick
// WHICH props to surface. Simulation is a major factor, never the sole driver.

import type { ParsedPick } from "@/components/PickCard";
import type { BuiltChatContext, PropPoolEntry, RealPropEntry } from "@/lib/api";
import { fetchPropSimulations } from "@/lib/api";
import {
  attachPickScores,
  type PlayerHistorySlice,
  type PropSimAttachOpts,
} from "@/lib/pickScoreContext";
import { varietyRankKey } from "@/lib/varietySeed";

import { isBinaryNullLineMarket } from "./binaryPropMarket.ts";

const SIM_SELECTION_TIMEOUT_MS = 2800;

export type PropSelectionOpts = PropSimAttachOpts & {
  propSimulations?: Map<string, { hitProbability: number | null }>;
  /** Per-build seed so identical prompts don't always surface the same top props. */
  varietySeed?: string;
};

export type EnrichChatContextOpts = {
  /** Scale quick-sim batch to ticket size (3–15 leg parlays). */
  requestedLegs?: number;
};

export function propSimKey(
  player: string,
  market: string,
  line: number | null | undefined,
  side: string,
): string | null {
  if (line == null || !Number.isFinite(line)) return null;
  const s = side === "Under" ? "Under" : side === "Over" ? "Over" : null;
  if (!s) return null;
  return `${player}|${market}|${line}|${s}`;
}

/** Canonical MC map key — prefers ESPN marketKey from the prop pool row. */
export function propSimLookupKey(
  pick: {
    espnEventId?: string | null;
    player?: string;
    propMarketKey?: string | null;
    market?: string;
    propLine?: number | null;
    propSide?: string | null;
  },
  poolRow?: { marketKey?: string | null } | null,
): string | null {
  if (!pick.player || pick.propLine == null || !pick.propSide) return null;
  const side = pick.propSide === "Under" ? "Under" : pick.propSide === "Over" ? "Over" : null;
  if (!side) return null;
  const market = pick.propMarketKey ?? poolRow?.marketKey ?? pick.market ?? "";
  const key = propSimKey(pick.player, market, pick.propLine, side);
  return key && propSimulationResultKey(key, pick.espnEventId);
}

export function lookupPropSimHit(
  pick: Parameters<typeof propSimLookupKey>[0],
  poolRow: Parameters<typeof propSimLookupKey>[1],
  hits: Map<string, { hitProbability: number | null }> | null | undefined,
): number | null {
  if (!hits) return null;
  const keys = new Set<string>();
  const primary = propSimLookupKey(pick, poolRow);
  if (primary) keys.add(primary);
  const altMarket = pick.propMarketKey ? pick.market : pick.propMarketKey;
  if (altMarket) {
    const alt = propSimLookupKey({ ...pick, propMarketKey: altMarket }, poolRow);
    if (alt) keys.add(alt);
  }
  for (const key of keys) {
    const hit = hits.get(key)?.hitProbability;
    if (hit != null && Number.isFinite(hit)) return hit;
  }
  return null;
}

export function parsedPickFromPoolEntry(e: PropPoolEntry): ParsedPick {
  // Yes/No binary markets have a settlement threshold, not a provider point.
  const line = e.line ?? (isBinaryNullLineMarket(e.marketKey) ? 0.5 : null);
  const side = isBinaryNullLineMarket(e.marketKey)
    ? String(e.side) === "No" ? "Under" : String(e.side) === "Yes" ? "Over" : e.side
    : e.side;
  const pick =
    line != null
      ? `${e.player} ${side} ${line} ${e.marketLabel}`
      : `${e.player} ${e.marketLabel}`;
  return {
    game: e.game,
    market: e.marketLabel,
    pick,
    odds: e.odds,
    sport: e.sport,
    isProp: true,
    propIsAlt: !!e.alt,
    startsAt: e.startsAt,
    headshot: e.headshot,
    teamAbbr: e.teamAbbr,
    player: e.player,
    athleteId: e.athleteId,
    playerTeamId: e.playerTeamId,
    propMarketKey: e.marketKey,
    propLine: line,
    propSide: side,
    eventId: e.eventId ?? null,
    sportsbook: e.sportsbook ?? null,
    sourceUpdatedAt: e.sourceUpdatedAt ?? null,
  };
}

/** Composite selection score for one prop pool row (null when ungradeable). */
export function selectionScoreForEntry(
  entry: PropPoolEntry,
  propPool: PropPoolEntry[],
  opts: PropSelectionOpts,
): number | null {
  const scored = attachPickScores([parsedPickFromPoolEntry(entry)], {
    ...opts,
    propPool,
  })[0];
  return scored?.scores?.composite ?? null;
}

/** Rank prop pool rows best-first by multi-factor composite (sim is one input). */
export function rankPropPoolEntries(
  entries: PropPoolEntry[],
  opts: PropSelectionOpts,
): PropPoolEntry[] {
  if (!entries.length) return entries;
  const pool = opts.propPool?.length ? opts.propPool : entries;
  const withScore = entries.map((e) => ({
    e,
    score: selectionScoreForEntry(e, pool, opts),
  }));
  const seed = opts.varietySeed;
  const entryKey = (e: PropPoolEntry) =>
    `${e.game}|${e.player}|${e.marketLabel}|${e.line ?? ""}|${e.side}`;
  return withScore
    .sort((a, b) => {
      const as = a.score ?? -1;
      const bs = b.score ?? -1;
      if (seed) {
        // Mix within a score band so the same top prop doesn't win every rebuild.
        const tierA = Math.floor(as / 4);
        const tierB = Math.floor(bs / 4);
        if (tierB !== tierA) return tierB - tierA;
        return varietyRankKey(seed, entryKey(a.e)) - varietyRankKey(seed, entryKey(b.e));
      }
      if (bs !== as) return bs - as;
      const edgeDiff = (b.e.edge ?? 0) - (a.e.edge ?? 0);
      if (edgeDiff !== 0) return edgeDiff;
      return 0;
    })
    .map((x) => x.e);
}

/** Preferred side for a realProps row: +EV side when flagged, else Over if priced. */
export function preferredPropSide(rp: RealPropEntry): "Over" | "Under" | null {
  if (rp.evSide === "Over" || rp.evSide === "Under") return rp.evSide;
  if (rp.over != null && rp.under == null) return "Over";
  if (rp.under != null && rp.over == null) return "Under";
  if (rp.over != null && rp.under != null) {
    return (rp.over ?? 0) >= (rp.under ?? 0) ? "Over" : "Under";
  }
  return null;
}

/** Attach simHitPct from the simulation map and return props sorted by selection score. */
export function enrichAndSortRealProps(
  realProps: RealPropEntry[],
  propPool: PropPoolEntry[],
  opts: PropSelectionOpts,
): RealPropEntry[] {
  const sims = opts.propSimulations;
  const enriched = realProps.map((rp) => {
    const side = preferredPropSide(rp);
    const key = side ? propSimKey(rp.player, rp.market, rp.line, side) : null;
    const hit = key && sims ? sims.get(key)?.hitProbability : null;
    const poolEntry =
      side && rp.line != null
        ? propPool.find(
            (e) =>
              e.player === rp.player &&
              e.marketKey === rp.market &&
              e.line === rp.line &&
              e.side === side &&
              e.game === rp.game,
          )
        : undefined;
    const selectionScore =
      poolEntry != null ? selectionScoreForEntry(poolEntry, propPool, opts) : null;
    return {
      ...rp,
      ...(hit != null ? { simHitPct: Math.round(hit * 100) } : {}),
      ...(selectionScore != null ? { selectionScore } : {}),
    };
  });

  return [...enriched].sort((a, b) => {
    const as = (a as RealPropEntry & { selectionScore?: number }).selectionScore ?? -1;
    const bs = (b as RealPropEntry & { selectionScore?: number }).selectionScore ?? -1;
    if (bs !== as) return bs - as;
    const ae = a.edge ?? 0;
    const be = b.edge ?? 0;
    if (be !== ae) return be - ae;
    const ash = (a as RealPropEntry & { simHitPct?: number }).simHitPct ?? 0;
    const bsh = (b as RealPropEntry & { simHitPct?: number }).simHitPct ?? 0;
    return bsh - ash;
  });
}

/** Build ParsedPick stubs for quick simulation of main prop pool lines. */
export function picksForPropSimBatch(
  propPool: PropPoolEntry[],
  limit = 32,
): ParsedPick[] {
  const seen = new Set<string>();
  const out: ParsedPick[] = [];
  for (const e of propPool) {
    if (e.line == null) continue;
    const k = `${e.player}|${e.marketKey ?? e.marketLabel}|${e.line}|${e.side}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(parsedPickFromPoolEntry(e));
    if (out.length >= limit) break;
  }
  return out;
}

/** Quick-sim batch size scales with requested leg count. */
export function propSimBatchLimitForLegs(requestedLegs: number): number {
  const n = requestedLegs > 0 ? requestedLegs : 6;
  return Math.min(48, Math.max(20, 12 + n * 2));
}

/**
 * Quick-tier server sim + multi-factor sort for realProps (blocks until quick
 * tier returns or times out). Deep tier warms server cache in the background.
 */
export async function enrichChatContextProps(
  built: BuiltChatContext,
  signal?: AbortSignal,
  enrichOpts?: EnrichChatContextOpts,
): Promise<{
  built: BuiltChatContext;
  propSimulations: Map<string, { hitProbability: number | null }>;
}> {
  const { context, propPool } = built;
  if (!propPool.length || !context.realProps?.length) {
    return { built, propSimulations: new Map() };
  }

  const simLimit = propSimBatchLimitForLegs(enrichOpts?.requestedLegs ?? 0);
  let propSimulations = new Map<string, { hitProbability: number | null }>();
  const simPicks = picksForPropSimBatch(propPool, simLimit);

  try {
    if (simPicks.length) {
      propSimulations = await Promise.race([
        fetchPropSimulations(simPicks, propPool, { tier: "quick" }, signal).then((m) => {
          const out = new Map<string, { hitProbability: number | null }>();
          for (const [k, v] of m.hits) out.set(k, { hitProbability: v.hitProbability });
          return out;
        }),
        new Promise<Map<string, { hitProbability: number | null }>>((resolve) => {
          setTimeout(() => resolve(new Map()), SIM_SELECTION_TIMEOUT_MS);
        }),
      ]);

      // Warm deep-tier cache for post-pick card grading — never blocks the build.
      void fetchPropSimulations(simPicks, propPool, { tier: "deep" }).catch(() => {});
    }
  } catch {
    /* selection proceeds without sim */
  }

  const selectionOpts: PropSelectionOpts = {
    propPool,
    matchupHistory: context.matchupHistory,
    matchupInjuries: context.matchupInjuries,
    playerHistory: context.playerHistory as Record<string, PlayerHistorySlice> | undefined,
  };

  const sortedProps = enrichAndSortRealProps(context.realProps, propPool, {
    ...selectionOpts,
    propSimulations,
  });

  return {
    built: {
      ...built,
      context: { ...context, realProps: sortedProps },
    },
    propSimulations,
  };
}
