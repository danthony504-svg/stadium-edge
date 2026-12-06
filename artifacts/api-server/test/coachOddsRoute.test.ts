import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import oddsRouter from "../src/routes/odds.js";
import { cacheSet } from "../src/lib/store.js";
import { logger } from "../src/lib/logger.js";

test("old and traced Coach requests read the same shared odds without reaching the provider", async t => {
  const priorKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => {
    if (priorKey === undefined) delete process.env.ODDS_API_KEY;
    else process.env.ODDS_API_KEY = priorKey;
  });
  const id = "fixture-mma-event";
  await cacheSet("odds:mma_mixed_martial_arts:us:v4", [{
    id, sport_key: "mma_mixed_martial_arts", home_team: "Home", away_team: "Away",
    commence_time: new Date(Date.now() + 60_000).toISOString(),
    bookmakers: [{ key: "book", title: "Book", markets: [{
      key: "h2h", outcomes: [{ name: "Home", price: -112 }, { name: "Away", price: 102 }],
    }] }],
  }], 60_000);
  const send = globalThis.fetch;
  let unexpectedFetches = 0;
  t.mock.method(globalThis, "fetch", async () => {
    unexpectedFetches++;
    throw new Error("unexpected network fetch");
  });
  const app = express().use((req, _res, next) => { req.log = logger; next(); }).use(oddsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const path = `http://127.0.0.1:${address.port}/sports/odds?sport=ufc&coach=1`;
  const legacy = await send(path);
  const traced = await send(path, { headers: {
    "x-coach-request-id": "fixture-request", "x-app-version": "1.1.0", "x-app-update-id": "fixture-ota",
  } });
  assert.equal(legacy.status, 200);
  assert.equal(traced.status, 200);
  const games = await legacy.json();
  assert.equal(games[0].id, id);
  assert.deepEqual(await traced.json(), games);
  assert.equal(unexpectedFetches, 0);
});
