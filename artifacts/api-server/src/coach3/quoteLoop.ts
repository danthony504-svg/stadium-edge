import { logger } from "../lib/logger.js";
import { QuoteStore, type EventMeta } from "./quoteStore.js";
import { planRefresh, type RefreshTier } from "./refreshPlan.js";

// In-process refresh loop for the Coach v3 quote store. Runs inside the Render
// web service, so it does not depend on GitHub or Render cron. Off unless
// COACH3_QUOTE_STORE=1. Provider spend goes through the existing props route
// with the internal marker, so it lands in the scheduled_refresh budget and
// ODDS_SCHEDULED_REFRESH_DISABLED=1 pauses it. A route response younger than
// its 5 minute cache TTL costs no credits.

export const coach3Store = new QuoteStore();

const TICK_MS = 60_000;
const EVENT_LIST_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 15_000;

export type QuoteLoopDeps = {
  listEvents: () => Promise<EventMeta[]>;
  fetchProps: (meta: EventMeta) => Promise<{ props: Array<Record<string, unknown>>; oddsEventId: string | null } | null>;
  now: () => number;
  store: QuoteStore;
  maxPerTick: number;
  tiers?: readonly RefreshTier[];
};

export type QuoteTickResult = { planned: number; ingested: number; failed: number; quotes: number; pruned: number };

/** One tick: plan, read the due events (bounded concurrency), ingest, prune. */
export async function runQuoteTick(deps: QuoteLoopDeps): Promise<QuoteTickResult> {
  const now = deps.now();
  const events = await deps.listEvents();
  const due = planRefresh({ events, lastFetchedAt: (s, g) => deps.store.lastFetchedAt(s, g), now,
    maxPerTick: deps.maxPerTick, tiers: deps.tiers });
  const result: QuoteTickResult = { planned: due.length, ingested: 0, failed: 0, quotes: 0, pruned: 0 };
  let next = 0;
  const worker = async () => {
    while (next < due.length) {
      const meta = due[next++]!;
      try {
        const response = await deps.fetchProps(meta);
        if (!response) { result.failed++; continue; }
        result.quotes += deps.store.ingest(meta, response.props, deps.now(), response.oddsEventId);
        result.ingested++;
      } catch { result.failed++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, due.length) }, worker));
  result.pruned = deps.store.prune(deps.now());
  return result;
}

type GameRow = { id: string; startsAt: string; status?: string; state?: string | null;
  homeTeam: string | null; awayTeam: string | null; homeTeamId?: string | null; awayTeamId?: string | null; homeAbbr?: string | null; awayAbbr?: string | null };

function apiBase(): string {
  return `http://127.0.0.1:${process.env.PORT || "5000"}/api`;
}

async function loopbackGet<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(`${apiBase()}${path}`, { headers: { "x-internal-call": "1" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!r.ok) { await r.text().catch(() => {}); return null; }
    return (await r.json()) as T;
  } catch { return null; }
}

let eventListCache: { at: number; events: EventMeta[] } | null = null;

async function listUpcomingEvents(): Promise<EventMeta[]> {
  if (eventListCache && Date.now() - eventListCache.at < EVENT_LIST_TTL_MS) return eventListCache.events;
  const [{ MARKETS_BY_SPORT }] = await Promise.all([import("../routes/props.js")]);
  const sports = [...new Set([...Object.keys(MARKETS_BY_SPORT), "tennis"])];
  const events: EventMeta[] = [];
  for (const sport of sports) {
    const games = await loopbackGet<GameRow[]>(`/sports/games?sport=${encodeURIComponent(sport)}`);
    for (const g of Array.isArray(games) ? games : []) {
      const state = (g.state || "").toLowerCase();
      const status = (g.status || "").toLowerCase();
      if (state === "post" || status === "final" || !g.homeTeam || !g.awayTeam) continue;
      if (!MARKETS_BY_SPORT[sport]) continue;
      events.push({ sport, gameId: g.id, home: g.homeTeam, away: g.awayTeam, startsAt: g.startsAt,
        homeTeamId: g.homeTeamId ?? null, awayTeamId: g.awayTeamId ?? null,
        homeAbbr: g.homeAbbr ?? null, awayAbbr: g.awayAbbr ?? null });
    }
  }
  eventListCache = { at: Date.now(), events };
  return events;
}

async function fetchEventProps(meta: EventMeta): Promise<{ props: Array<Record<string, unknown>>; oddsEventId: string | null } | null> {
  const q = new URLSearchParams({ sport: meta.sport, eventId: meta.gameId, home: meta.home, away: meta.away, startsAt: meta.startsAt });
  if (meta.homeTeamId) q.set("homeTeamId", meta.homeTeamId);
  if (meta.awayTeamId) q.set("awayTeamId", meta.awayTeamId);
  const body = await loopbackGet<{ props?: Array<Record<string, unknown>>; oddsEventId?: string | null }>(`/sports/props?${q.toString()}`);
  if (!body || !Array.isArray(body.props)) return null;
  return { props: body.props, oddsEventId: body.oddsEventId ?? null };
}

export function coach3QuoteStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COACH3_QUOTE_STORE === "1";
}

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;
let running = false;
let lastTick: (QuoteTickResult & { at: number }) | null = null;

export function lastQuoteTick() { return lastTick; }

export function startQuoteLoop(overrides: Partial<QuoteLoopDeps> = {}): void {
  if (timer || !coach3QuoteStoreEnabled()) return;
  const max = Number(process.env.COACH3_MAX_EVENTS_PER_TICK);
  const deps: QuoteLoopDeps = { listEvents: listUpcomingEvents, fetchProps: fetchEventProps, now: Date.now, store: coach3Store,
    maxPerTick: Number.isInteger(max) && max >= 1 && max <= 20 ? max : 6, ...overrides };
  const tick = async () => {
    if (running || process.env.ODDS_SCHEDULED_REFRESH_DISABLED === "1") return;
    running = true;
    try {
      const result = await runQuoteTick(deps);
      lastTick = { ...result, at: deps.now() };
      if (result.planned) logger.info({ result }, "coach3 quote refresh tick");
    } catch (err) {
      logger.warn({ err }, "coach3 quote refresh tick failed");
    } finally { running = false; }
  };
  first = setTimeout(() => { void tick(); }, 90_000);
  first.unref();
  timer = setInterval(() => { void tick(); }, TICK_MS);
  timer.unref();
  logger.info({ tickMs: TICK_MS }, "coach3 quote refresh loop started");
}

export function stopQuoteLoop(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = null;
  timer = null;
}
