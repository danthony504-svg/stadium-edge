import "../../api-server/test/register-hooks.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createRequire } from "node:module";
import { buildCoachParlay } from "../lib/coach/buildParlay.ts";
import { createCoachWorkPhases } from "../lib/coach/coachWorkPhases.ts";
const express = createRequire(new URL("../../api-server/package.json", import.meta.url))("express");

test("actual six-leg Coach build reads warm odds over HTTP with no provider calls", async t => {
  const [{ default: oddsRouter }, { cacheSet }, { logger }] = await Promise.all([
    import("../../api-server/src/routes/odds.ts"),
    import("../../api-server/src/lib/store.ts"),
    import("../../api-server/src/lib/logger.ts"),
  ]);
  const key = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => { if (key === undefined) delete process.env.ODDS_API_KEY; else process.env.ODDS_API_KEY = key; });
  const startsAt = new Date(Date.now() + 3_600_000).toISOString();
  const games = Array.from({ length: 6 }, (_, i) => ({
    id: `fixture-${i}`, sport_key: "mma_mixed_martial_arts",
    home_team: `Home ${i}`, away_team: `Away ${i}`, commence_time: startsAt,
    bookmakers: [{ title: "Fixture", markets: [{ key: "h2h", last_update: new Date().toISOString(),
      outcomes: [{ name: `Home ${i}`, price: -110 }, { name: `Away ${i}`, price: 110 }] }] }],
  }));
  await cacheSet("odds:mma_mixed_martial_arts:us:v4", games, 60_000);
  const app = express().use((req, _res, next) => { req.log = logger; next(); }).use("/api", oddsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const send = globalThis.fetch;
  let providerCalls = 0;
  let warmRequests = 0;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(String(input), "http://fixture.local");
    if (url.hostname === "api.the-odds-api.com") {
      providerCalls++;
      throw new Error("Unexpected Odds API request");
    }
    if (url.pathname.endsWith("/sports/odds")) {
      warmRequests++;
      return send(`http://127.0.0.1:${address.port}/api/sports/odds${url.search}`, init);
    }
    if (url.pathname.endsWith("/sports/live-odds")) return Response.json({ odds: [], games: [] });
    // No simulation or scoreboard evidence is manufactured for this timing run.
    return Response.json([]);
  });
  const phases = createCoachWorkPhases();
  const start = performance.now();
  const result = await buildCoachParlay({
    requestedLegs: 6, askText: "6 leg UFC moneylines only", signal: AbortSignal.timeout(8_000),
    workPhases: phases,
  });
  assert.equal(result.timedOut, false);
  assert.equal(warmRequests, 1);
  assert.equal(providerCalls, 0);
  assert.equal(result.picks.length, 0);
  t.diagnostic(JSON.stringify({ wallMs: Math.round(performance.now() - start), ...phases.snapshot(),
    games: games.length, legsRequested: 6, legsReturned: result.picks.length, providerCalls }));
});
