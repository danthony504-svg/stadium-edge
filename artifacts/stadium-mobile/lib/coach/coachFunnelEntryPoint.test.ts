import assert from "node:assert/strict";
import test from "node:test";
import { buildCoachParlay } from "./buildParlay.ts";
import { clearCoachContextCache } from "../coachContextCache.ts";
import { AUTO_FREE_COACH_ASK } from "../coachAutoFreePreview.ts";

for (const leaveUnsettled of [false, true]) {
  test(`Coach entry point submits ${leaveUnsettled ? "an unsettled quote" : "a reconciled fetch retry"}`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T16:00:00Z") });
    clearCoachContextCache();
    const previousDisable = process.env.CRASH_REPORTING_DISABLED;
    const previousOptIn = process.env.EXPO_PUBLIC_CRASH_REPORTING;
    process.env.EXPO_PUBLIC_CRASH_REPORTING = "1";
    t.after(() => {
      if (previousDisable === undefined) delete process.env.CRASH_REPORTING_DISABLED;
      else process.env.CRASH_REPORTING_DISABLED = previousDisable;
      if (previousOptIn === undefined) delete process.env.EXPO_PUBLIC_CRASH_REPORTING;
      else process.env.EXPO_PUBLIC_CRASH_REPORTING = previousOptIn;
    });
    const requestId = leaveUnsettled ? "coach-entry-unsettled" : "coach-entry-retry";
    const game = {
      id: "401-test", sport: "nfl", homeTeam: "San Francisco 49ers", awayTeam: "Washington Commanders",
      homeTeamId: "25", awayTeamId: "28", state: "pre", status: "pre", startsAt: "2026-12-07T19:00:00Z",
    };
    const quote = { player: "Runner", market: "player_rush_yds", line: 45.5, overPrice: -110,
      overBook: "Fixture Book", athleteId: "runner", playerTeamId: leaveUnsettled ? "28" : "99" };
    let propsRequests = 0;
    const originalFetch = globalThis.fetch;
    let submit!: (payload: unknown) => void;
    const submitted = new Promise<unknown>(resolve => { submit = resolve; });
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "https://fixture.invalid");
      if (url.pathname.endsWith("/reliability/coach-funnel")) {
        const payload = JSON.parse(String(init?.body));
        const endpoint = process.env.COACH_FUNNEL_FIXTURE_ENDPOINT;
        if (endpoint) {
          const target = new URL(endpoint);
          assert.equal(target.hostname, "127.0.0.1");
          const response = await originalFetch(target, init);
          assert.equal(response.status, 202);
          submit(payload);
          return response;
        }
        submit(payload);
        return Response.json({ accepted: true }, { status: 202 });
      }
      if (url.pathname.endsWith("/sports/games")) return Response.json(url.searchParams.get("sport") === "nfl" ? [game] : []);
      if (url.pathname.endsWith("/sports/odds")) return Response.json(url.searchParams.get("sport") === "nfl" ? [
        { ...game, id: "odds-fixture", commenceTime: game.startsAt, markets: [] },
      ] : []);
      if (url.pathname.endsWith("/sports/live-odds")) return Response.json({ games: [], odds: [] });
      if (url.pathname.endsWith("/sports/props")) {
        propsRequests++;
        if (propsRequests === 1) return new Response(null, { status: 503 });
        return Response.json({ props: [quote], propsAvailability: "loaded" });
      }
      return Response.json([]);
    });
    process.env.CRASH_REPORTING_DISABLED = "0";
    const result = await buildCoachParlay({
      requestedLegs: 2, askText: AUTO_FREE_COACH_ASK, signal: AbortSignal.timeout(10_000), reliabilityRequestId: requestId,
    });
    const record = await new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Coach did not submit a funnel")), 1500);
      void submitted.then(value => { clearTimeout(timeout); resolve(value); });
    }) as { requestId: string; cohorts: { quoteSidesReceivedByCoach: number }[]; unsettledQuotes: unknown[] };
    t.diagnostic(`coach_entry ${JSON.stringify({ record, propsRequests, legs: result.picks.length })}`);
    assert.equal(record.requestId, requestId);
    assert.ok(propsRequests >= 2, "the Coach props request retries a transient 503");
    assert.equal(record.cohorts.reduce((sum, row) => sum + row.quoteSidesReceivedByCoach, 0), 1);
    assert.equal(record.unsettledQuotes.length, leaveUnsettled ? 1 : 0);
  });
}
