import { ODDS_SPORT_KEYS } from "./sports.js";
import { oddsProviderFetch, OddsQuotaExhausted } from "./oddsProviderQuota.js";
import {
  ALT_MARKETS_BY_SPORT, ALT_MARKETS_EXTENDED_BY_SPORT, MARKETS_BY_SPORT,
  MARKETS_DST_BY_SPORT, MARKETS_EXTENDED_BY_SPORT, QH_MARKETS_BY_SPORT,
} from "../routes/props.js";

// Build-time refresh for the few legs a Coach ticket is about to deliver. The
// bulk and prop caches stay the source for scanning; this only re-reads the
// quotes of qualified legs so the delivery freshness check sees current times.
// Spend is capped per UTC day under the coach_jit_refresh caller (500 credits
// by default, ODDS_DAILY_BUDGET_COACH_JIT_REFRESH overrides).

export const COACH_JIT_MAX_LEGS = 15;
export const COACH_JIT_MAX_EVENTS = 6;
export const COACH_JIT_MAX_MARKETS_PER_EVENT = 6;

export type JitLegRequest = {
  id: string;
  sport: string;
  eventId: string;
  player: string;
  marketKey: string;
  line: number;
  side: string;
  alt?: boolean;
};

export type JitQuoteStatus = "fresh" | "unavailable" | "skipped";
export type JitQuote = {
  id: string;
  status: JitQuoteStatus;
  reason?: string;
  price?: number;
  book?: string;
  sourceUpdatedAt?: string;
};

export type JitRefreshResult = { quotes: JitQuote[]; creditsRequested: number; quotaExhausted: boolean };

type RawOdds = {
  bookmakers?: Array<{
    title?: string; last_update?: string;
    markets?: Array<{ key: string; last_update?: string;
      outcomes?: Array<{ name: string; description?: string; price: number; point?: number }> }>;
  }>;
};

export function coachJitRefreshEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COACH_JIT_REFRESH_ENABLED === "1";
}

export function normalizePlayerName(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function allowedMarketKeys(sport: string): Set<string> {
  const lists = [MARKETS_BY_SPORT, MARKETS_EXTENDED_BY_SPORT, MARKETS_DST_BY_SPORT,
    QH_MARKETS_BY_SPORT, ALT_MARKETS_BY_SPORT, ALT_MARKETS_EXTENDED_BY_SPORT];
  const keys = new Set<string>();
  for (const list of lists) for (const key of list[sport] ?? []) keys.add(key.replace(/_alternate$/, ""));
  return keys;
}

/** The provider key for a canonical client market key (runs scored is the one rename). */
function providerKey(key: string): string {
  return key === "batter_runs" ? "batter_runs_scored" : key;
}

const better = (a: number, b: number) => (b > a ? b : a);

export async function refreshCoachQuotes(
  legs: JitLegRequest[],
  opts: { apiKey: string; fetchProvider?: typeof oddsProviderFetch },
): Promise<JitRefreshResult> {
  const fetchProvider = opts.fetchProvider ?? oddsProviderFetch;
  const quotes = new Map<string, JitQuote>();
  const skip = (leg: JitLegRequest, reason: string) => quotes.set(leg.id, { id: leg.id, status: "skipped", reason });
  const groups = new Map<string, JitLegRequest[]>();
  for (const leg of legs.slice(0, COACH_JIT_MAX_LEGS)) {
    const allowed = allowedMarketKeys(leg.sport);
    if (!/^[a-f0-9]{32}$/i.test(leg.eventId)) { skip(leg, "event_id_not_provider_id"); continue; }
    if (!ODDS_SPORT_KEYS[leg.sport]) { skip(leg, "unsupported_sport"); continue; }
    if (!allowed.has(leg.marketKey)) { skip(leg, "unsupported_market"); continue; }
    const key = `${leg.sport}|${leg.eventId}`;
    groups.set(key, [...(groups.get(key) ?? []), leg]);
  }
  const eligible = [...groups.entries()];
  for (const [, group] of eligible.slice(COACH_JIT_MAX_EVENTS)) for (const leg of group) skip(leg, "event_limit");
  let creditsRequested = 0;
  let quotaExhausted = false;

  for (const [, group] of eligible.slice(0, COACH_JIT_MAX_EVENTS)) {
    if (quotaExhausted) { for (const leg of group) skip(leg, "quota_exhausted"); continue; }
    const first = group[0]!;
    const markets = new Set<string>();
    for (const leg of group) {
      const key = providerKey(leg.marketKey);
      markets.add(leg.alt ? `${key}_alternate` : key);
    }
    if (markets.size > COACH_JIT_MAX_MARKETS_PER_EVENT) {
      for (const leg of group) skip(leg, "market_limit");
      continue;
    }
    const raw = ODDS_SPORT_KEYS[first.sport]!;
    const leagueKeys = Array.isArray(raw) ? raw : [raw];
    let data: RawOdds | null = null;
    let failure = "provider_unavailable";
    for (const league of leagueKeys) {
      try {
        const url = `https://api.the-odds-api.com/v4/sports/${league}/events/${first.eventId}/odds?apiKey=${opts.apiKey}&regions=us&markets=${[...markets].join(",")}&oddsFormat=american`;
        const response = await fetchProvider(url, "coach_jit_refresh");
        if (response.status === 404 || response.status === 422) { failure = "event_not_found"; continue; }
        if (response.status === 403) { failure = "daily_budget_reached"; quotaExhausted = true; break; }
        if (!response.ok) { failure = `provider_${response.status}`; break; }
        creditsRequested += markets.size;
        data = (await response.json()) as RawOdds;
        break;
      } catch (err) {
        if (err instanceof OddsQuotaExhausted) { failure = "quota_exhausted"; quotaExhausted = true; break; }
        failure = "provider_unavailable";
        break;
      }
    }
    if (!data) { for (const leg of group) skip(leg, failure); continue; }
    for (const leg of group) {
      const wanted = normalizePlayerName(leg.player);
      const side = leg.side.toLowerCase();
      const wantedKeys = new Set([providerKey(leg.marketKey), `${providerKey(leg.marketKey)}_alternate`]);
      let price: number | undefined;
      let book: string | undefined;
      let at: string | undefined;
      for (const bookmaker of data.bookmakers ?? []) {
        for (const market of bookmaker.markets ?? []) {
          if (!wantedKeys.has(market.key)) continue;
          for (const o of market.outcomes ?? []) {
            if (o.point !== leg.line || o.name.toLowerCase() !== side) continue;
            if (normalizePlayerName(o.description ?? "") !== wanted) continue;
            const stamp = market.last_update ?? bookmaker.last_update;
            if (typeof stamp !== "string" || !Number.isFinite(Date.parse(stamp))) continue;
            const rounded = Math.round(o.price);
            if (price === undefined || better(price, rounded) !== price) {
              price = rounded; book = bookmaker.title; at = stamp;
            }
          }
        }
      }
      quotes.set(leg.id, price === undefined
        ? { id: leg.id, status: "unavailable", reason: "line_not_posted" }
        : { id: leg.id, status: "fresh", price, book, sourceUpdatedAt: at });
    }
  }
  return { quotes: legs.slice(0, COACH_JIT_MAX_LEGS).map(leg => quotes.get(leg.id) ?? { id: leg.id, status: "skipped" as const, reason: "not_processed" }),
    creditsRequested, quotaExhausted };
}
