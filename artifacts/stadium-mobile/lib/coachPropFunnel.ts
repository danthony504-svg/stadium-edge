import type { PropPoolEntry } from "./api.ts";

type Stage = "rawRows" | "pricedRows" | "matchedRows" | "eligibleRows";
type Counts = Record<Stage, number>;
const emptyCounts = (): Counts => ({ rawRows: 0, pricedRows: 0, matchedRows: 0, eligibleRows: 0 });

type EventCounts = Counts & {
  sport: string;
  eventId: string;
  response: "not_attempted" | "pending" | "failed" | "received";
  source?: string;
  eventsWithProps?: boolean;
};

export type CoachPropFunnel = {
  exact: boolean;
  events: EventCounts[];
  totals: Counts & { cacheMissEvents: number; eventsWithProps: number };
};

export function createCoachPropFunnel() {
  const events: EventCounts[] = [];
  const provenance = new WeakMap<PropPoolEntry, { event: EventCounts; row: object }>();
  let eligibilityReached = false;
  return {
    event(sport: string, eventId: string) {
      const event: EventCounts = { ...emptyCounts(), sport, eventId, response: "not_attempted" };
      events.push(event);
      return {
        started() { event.response = "pending"; },
        failed() { event.response = "failed"; },
        received(rawRows: number, pricedRows: number, matchedRows: number, source?: string | null) {
          Object.assign(event, { response: "received", rawRows, pricedRows, matchedRows,
            eventsWithProps: pricedRows > 0, ...(source ? { source } : {}) });
        },
        side(side: PropPoolEntry, row: object) { provenance.set(side, { event, row }); },
      };
    },
    eligible(sides: readonly PropPoolEntry[]) {
      for (const event of events) event.eligibleRows = 0;
      const counted = new Map<EventCounts, Set<object>>();
      let allSidesTracked = true;
      for (const side of sides) {
        const origin = provenance.get(side);
        if (!origin) { allSidesTracked = false; continue; }
        let rows = counted.get(origin.event);
        if (!rows) { rows = new Set(); counted.set(origin.event, rows); }
        if (rows.has(origin.row)) continue;
        rows.add(origin.row);
        origin.event.eligibleRows++;
      }
      eligibilityReached = allSidesTracked;
    },
    snapshot(): CoachPropFunnel {
      const totals = { ...emptyCounts(), cacheMissEvents: 0, eventsWithProps: 0 };
      for (const event of events) {
        totals.rawRows += event.rawRows;
        totals.pricedRows += event.pricedRows;
        totals.matchedRows += event.matchedRows;
        totals.eligibleRows += event.eligibleRows;
        if (event.source === "coach_odds_cache_miss") totals.cacheMissEvents++;
        if (event.eventsWithProps) totals.eventsWithProps++;
      }
      return { exact: eligibilityReached && events.every(event => event.response === "received"),
        events: events.map(event => ({ ...event })), totals };
    },
  };
}

export type CoachPropFunnelRecorder = ReturnType<typeof createCoachPropFunnel>;

export function formatCoachPropFunnel(funnel: CoachPropFunnel | undefined): string {
  if (!funnel?.exact) return "";
  const { rawRows, pricedRows, matchedRows, eligibleRows } = funnel.totals;
  return `Player prop funnel (rows): ${rawRows.toLocaleString()} raw rows received → ${pricedRows.toLocaleString()} priced → ${matchedRows.toLocaleString()} matched → ${eligibleRows.toLocaleString()} prop rows eligible for evaluation.`;
}
