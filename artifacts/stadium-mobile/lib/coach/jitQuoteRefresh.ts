import { API_BASE } from "../apiBase.ts";
import type { ParsedPick } from "../pickCardModel.ts";
import { coachQuoteRejection } from "./quoteFreshness.ts";

// Build-time refresh of the quotes behind legs that qualified but would be
// blocked as expired. The server spends under a daily credit cap, so this is
// best-effort: any failure leaves the legs exactly as they were.

export const JIT_MAX_LEGS = 15;
export const JIT_MIN_REMAINING_MS = 4_000;
export const JIT_MAX_WAIT_MS = 4_000;

export type JitFreshQuote = { price: number; sourceUpdatedAt: string };
export type JitQuoteMap = Map<string, JitFreshQuote | "moved">;

export function jitRefreshEnabled(env?: Record<string, string | undefined>): boolean {
  // Expo inlines only a direct process.env.EXPO_PUBLIC_* reference.
  return (env ? env.EXPO_PUBLIC_COACH_JIT_REFRESH : process.env.EXPO_PUBLIC_COACH_JIT_REFRESH) === "1";
}

export function jitPickKey(pick: Pick<ParsedPick, "eventId" | "athleteId" | "player" | "propMarketKey" | "propLine" | "propSide" | "propIsAlt">): string {
  return [pick.eventId, pick.athleteId ?? pick.player, pick.propMarketKey, pick.propLine, pick.propSide?.toLowerCase(), pick.propIsAlt ? "alt" : "main"].join("|");
}

/** Qualified prop legs whose only blocker so far is quote age. */
export function jitRefreshCandidates(picks: readonly ParsedPick[], now = Date.now()): ParsedPick[] {
  const seen = new Set<string>();
  const out: ParsedPick[] = [];
  for (const pick of picks) {
    if (!pick.isProp || !pick.eventId || !pick.player || !pick.propMarketKey || pick.propLine == null || !pick.propSide) continue;
    if (!coachQuoteRejection({ market: pick.market, isProp: true, propIsAlt: pick.propIsAlt, sourceUpdatedAt: pick.sourceUpdatedAt,
      maxQuoteAgeMinutes: pick.maxQuoteAgeMinutes ?? 3 }, now)) continue;
    const key = jitPickKey(pick);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pick);
    if (out.length >= JIT_MAX_LEGS) break;
  }
  return out;
}

type ServerQuote = { id: string; status: string; price?: number; sourceUpdatedAt?: string };

/**
 * Returns fresh quotes keyed by jitPickKey. A quote at a worse price than the
 * leg was qualified at is marked "moved" so the caller drops it instead of
 * delivering a price the user cannot get.
 */
export async function refreshQualifiedQuotes(
  picks: readonly ParsedPick[],
  opts: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<JitQuoteMap> {
  const out: JitQuoteMap = new Map();
  const targets = jitRefreshCandidates(picks, opts.now);
  if (!targets.length) return out;
  const send = opts.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(Math.min(opts.timeoutMs ?? JIT_MAX_WAIT_MS, JIT_MAX_WAIT_MS));
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  try {
    const response = await send(`${API_BASE}/sports/coach/refresh-quotes`, {
      method: "POST", headers: { "content-type": "application/json" }, signal,
      body: JSON.stringify({ legs: targets.map((pick, i) => ({
        id: String(i), sport: pick.sport, eventId: pick.eventId, player: pick.player,
        marketKey: pick.propMarketKey!.replace(/_alternate$/, ""), line: pick.propLine, side: pick.propSide,
        alt: pick.propIsAlt === true,
      })) }),
    });
    if (!response.ok) return out;
    const body = (await response.json()) as { quotes?: ServerQuote[] };
    for (const quote of body.quotes ?? []) {
      const pick = targets[Number(quote.id)];
      if (!pick || quote.status !== "fresh" || typeof quote.price !== "number" ||
          !Number.isFinite(quote.price) || Math.abs(quote.price) < 100 || !quote.sourceUpdatedAt) continue;
      if (coachQuoteRejection({ ...pick, sourceUpdatedAt: quote.sourceUpdatedAt,
        maxQuoteAgeMinutes: pick.maxQuoteAgeMinutes ?? 3 }, opts.now)) continue;
      out.set(jitPickKey(pick), quote.price >= pick.odds
        ? { price: quote.price, sourceUpdatedAt: quote.sourceUpdatedAt } : "moved");
    }
  } catch { /* best effort: legs stay as they were */ }
  return out;
}
