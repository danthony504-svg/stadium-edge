// Coach v3, phase 1: live quote store.
//
// Holds the posted prop quotes of upcoming events with the provider's own
// timestamp and our fetch time. It never calls the provider; the refresh loop
// feeds it. Later phases (graded leg pool, selector) read from here, so the
// store is the single place that knows how old each quote is.

export type EventMeta = {
  sport: string;
  /** ESPN game id the props route is keyed by. */
  gameId: string;
  home: string;
  away: string;
  startsAt: string;
  homeTeamId?: string | null;
  awayTeamId?: string | null;
  homeAbbr?: string | null;
  awayAbbr?: string | null;
};

export type StoredQuote = {
  sport: string;
  gameId: string;
  /** Provider (Odds API) event id when the props response carried one. */
  oddsEventId: string | null;
  player: string;
  athleteId: string | null;
  marketKey: string;
  side: "Over" | "Under";
  line: number;
  price: number;
  book: string | null;
  alt: boolean;
  /** Provider last_update; null means the quote age cannot be verified. */
  providerUpdatedAt: string | null;
  fetchedAt: number;
  /** Scoring context carried from the props row. Never invented; null when absent. */
  playerTeamId: string | null;
  position: string | null;
  edge: number | null;
  bookSpread: number | null;
};

export type Ladder = {
  sport: string;
  gameId: string;
  oddsEventId: string | null;
  player: string;
  athleteId: string | null;
  marketKey: string;
  side: "Over" | "Under";
  rungs: StoredQuote[];
};

type StoredEvent = { meta: EventMeta; oddsEventId: string | null; fetchedAt: number; quotes: StoredQuote[] };

export type QuoteStoreStats = {
  events: number;
  quotes: number;
  unverified: number;
  ageMinutes: { p50: number | null; p90: number | null; max: number | null };
  fetchAgeMinutes: { p50: number | null; max: number | null };
  bySport: Record<string, { events: number; quotes: number }>;
};

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const stamp = (v: unknown): string | null =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null;

function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

export class QuoteStore {
  private events = new Map<string, StoredEvent>();
  private readonly maxEvents: number;
  constructor(maxEvents = 400) { this.maxEvents = maxEvents; }

  /** Replace one event's quotes. Rows are the props route's aggregated rows. */
  ingest(meta: EventMeta, rows: ReadonlyArray<Record<string, unknown>>, fetchedAt: number, oddsEventId: string | null = null): number {
    const quotes: StoredQuote[] = [];
    for (const row of rows) {
      const player = typeof row.player === "string" ? row.player : "";
      const marketKey = typeof row.market === "string" ? row.market : "";
      if (!player || player === "—" || !marketKey || !finite(row.line)) continue;
      const athleteId = row.athleteId != null ? String(row.athleteId) : null;
      const rowEvent = typeof row.eventId === "string" && row.eventId ? row.eventId : oddsEventId;
      for (const side of ["Over", "Under"] as const) {
        const price = side === "Over" ? row.overPrice : row.underPrice;
        if (!finite(price) || price === 0) continue;
        quotes.push({
          sport: meta.sport, gameId: meta.gameId, oddsEventId: rowEvent ?? null, player, athleteId, marketKey, side,
          line: row.line, price,
          book: (side === "Over" ? row.overBook : row.underBook) as string | null ?? null,
          alt: row.alt === true,
          providerUpdatedAt: stamp(side === "Over" ? row.overSourceUpdatedAt : row.underSourceUpdatedAt),
          fetchedAt,
          playerTeamId: typeof row.playerTeamId === "string" && row.playerTeamId ? row.playerTeamId : row.playerTeamId != null ? String(row.playerTeamId) : null,
          position: typeof row.position === "string" && row.position ? row.position : null,
          edge: row.evSide === side && finite(row.edge) ? row.edge : null,
          bookSpread: finite(side === "Over" ? row.overSpread : row.underSpread) ? (side === "Over" ? row.overSpread : row.underSpread) as number : null,
        });
      }
    }
    this.events.set(`${meta.sport}:${meta.gameId}`, { meta, oddsEventId, fetchedAt, quotes });
    this.evict();
    return quotes.length;
  }

  private evict(): void {
    if (this.events.size <= this.maxEvents) return;
    const oldest = [...this.events.entries()].sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);
    for (const [key] of oldest.slice(0, this.events.size - this.maxEvents)) this.events.delete(key);
  }

  /** Drop events that started more than graceMs ago. */
  prune(now: number, graceMs = 30 * 60_000): number {
    let removed = 0;
    for (const [key, ev] of this.events) {
      if (Date.parse(ev.meta.startsAt) + graceMs < now) { this.events.delete(key); removed++; }
    }
    return removed;
  }

  lastFetchedAt(sport: string, gameId: string): number | undefined {
    return this.events.get(`${sport}:${gameId}`)?.fetchedAt;
  }

  quotes(sport: string, gameId: string): readonly StoredQuote[] {
    return this.events.get(`${sport}:${gameId}`)?.quotes ?? [];
  }

  allEvents(): EventMeta[] {
    return [...this.events.values()].map(ev => ev.meta);
  }

  /** One ladder per player, market and side: every posted rung, sorted by line. */
  ladders(sport: string, gameId: string): Ladder[] {
    const ev = this.events.get(`${sport}:${gameId}`);
    if (!ev) return [];
    const groups = new Map<string, Ladder>();
    for (const q of ev.quotes) {
      const key = `${q.athleteId ?? q.player}|${q.marketKey}|${q.side}`;
      const ladder = groups.get(key) ?? { sport: q.sport, gameId: q.gameId, oddsEventId: q.oddsEventId, player: q.player,
        athleteId: q.athleteId, marketKey: q.marketKey, side: q.side, rungs: [] };
      ladder.rungs.push(q);
      groups.set(key, ladder);
    }
    for (const ladder of groups.values()) ladder.rungs.sort((a, b) => a.line - b.line);
    return [...groups.values()];
  }

  stats(now: number): QuoteStoreStats {
    const ages: number[] = [];
    const fetchAges: number[] = [];
    let quotes = 0;
    let unverified = 0;
    const bySport: QuoteStoreStats["bySport"] = {};
    for (const ev of this.events.values()) {
      const slot = bySport[ev.meta.sport] ?? { events: 0, quotes: 0 };
      slot.events++;
      slot.quotes += ev.quotes.length;
      bySport[ev.meta.sport] = slot;
      fetchAges.push(Math.max(0, now - ev.fetchedAt) / 60_000);
      for (const q of ev.quotes) {
        quotes++;
        if (!q.providerUpdatedAt) { unverified++; continue; }
        ages.push(Math.max(0, now - Date.parse(q.providerUpdatedAt)) / 60_000);
      }
    }
    ages.sort((a, b) => a - b);
    fetchAges.sort((a, b) => a - b);
    const round = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);
    return {
      events: this.events.size, quotes, unverified,
      ageMinutes: { p50: round(pct(ages, 0.5)), p90: round(pct(ages, 0.9)), max: round(ages.length ? ages[ages.length - 1]! : null) },
      fetchAgeMinutes: { p50: round(pct(fetchAges, 0.5)), max: round(fetchAges.length ? fetchAges[fetchAges.length - 1]! : null) },
      bySport,
    };
  }
}
