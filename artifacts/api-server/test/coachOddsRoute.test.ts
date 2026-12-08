import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import oddsRouter from "../src/routes/odds.js";
import propsRouter from "../src/routes/props.js";
import { cacheGet, cacheSet } from "../src/lib/store.js";
import { logger } from "../src/lib/logger.js";

test("Coach props distinguish an unfilled cache from a cached board without posted props", async t => {
  const priorKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => {
    if (priorKey === undefined) delete process.env.ODDS_API_KEY;
    else process.env.ODDS_API_KEY = priorKey;
  });
  const coldEvent = "e".repeat(32);
  const emptyEvent = "f".repeat(32);
  await cacheSet(`props:production:basketball_nba:${emptyEvent}`, {
    home_team: "Miami Heat", away_team: "Boston Celtics", bookmakers: [],
  }, 60_000);
  const send = globalThis.fetch;
  const provider = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Coach prop reads must stay cache-only");
  });
  const app = express().use((req, _res, next) => { req.log = logger; next(); }).use(propsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/sports/props?sport=nba&fullBoard=1&eventId=`;
  const miss = await send(url + coldEvent);
  assert.equal(miss.status, 409);
  assert.equal(miss.headers.get("x-coach-props-cache"), "miss");
  assert.deepEqual(await miss.json(), { code: "COACH_PROPS_CACHE_MISS", sport: "nba", eventId: coldEvent, props: [], propsAvailability: "cache_miss" });
  const empty = await send(url + emptyEvent);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("x-coach-props-cache"), "hit");
  const payload = await empty.json();
  assert.equal(payload.propsAvailability, "no_props_posted");
  assert.deepEqual(payload.props, []);
  assert.equal(provider.mock.callCount(), 0);
});

test("context and per-event odds churn cannot evict the seeded bulk board", async () => {
  const key = "odds:fixture_bulk:us:v4";
  const retained = `coach:odds-retained:${key}`;
  const board = [{ id: "seeded" }];
  await cacheSet(key, board, 60_000);
  await cacheSet(retained, board, 60_000);
  for (let i = 0; i < 410; i++) {
    await cacheSet(`fixture-context:${i}`, { i }, 60_000);
    await cacheSet(`props:production:basketball_nba:${i}`, { i }, 60_000);
  }
  assert.deepEqual(await cacheGet(key), board);
  assert.deepEqual(await cacheGet(retained), board);
  assert.equal(await cacheGet("fixture-context:0"), undefined);
  assert.equal(await cacheGet("props:production:basketball_nba:0"), undefined);
});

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

test("cold legacy Coach and Browse share one bounded bulk request and return posted odds", async t => {
  const priorKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => { if (priorKey === undefined) delete process.env.ODDS_API_KEY; else process.env.ODDS_API_KEY = priorKey; });
  const send = globalThis.fetch;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assert.equal(url.searchParams.get("regions"), "us");
    assert.equal(url.searchParams.get("markets"), "h2h,spreads,totals");
    return Response.json([{
      id: "cold-fixture", sport_key: "icehockey_nhl", home_team: "Home", away_team: "Away",
      commence_time: new Date(Date.now() + 60_000).toISOString(),
      bookmakers: [{ key: "book", markets: [{ key: "h2h", outcomes: [{ name: "Home", price: -112 }] }] }],
    }], { headers: { "x-requests-last": "3" } });
  });
  const app = express().use((req, _res, next) => { req.log = logger; next(); }).use(oddsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const path = `http://127.0.0.1:${address.port}/sports/odds?sport=nhl`;
  const client = { headers: { "X-Forwarded-For": "192.0.2.15" } };
  app.set("trust proxy", "loopback");
  const [legacy, browse] = await Promise.all([send(`${path}&coach=1`, client), send(path, client)]);
  assert.equal(legacy.status, 200);
  assert.equal(browse.status, 200);
  assert.equal((await legacy.json())[0].id, "cold-fixture");
  assert.equal((await browse.json())[0].id, "cold-fixture");
  assert.equal((await send(path, client)).status, 200);
  assert.deepEqual(calls, ["/v4/sports/icehockey_nhl/odds/"]);
});

test("Browse lists make no provider calls; an open game fetches just its own alternate markets", async t => {
  const priorKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => { if (priorKey === undefined) delete process.env.ODDS_API_KEY; else process.env.ODDS_API_KEY = priorKey; });
  const ids = ["a".repeat(32), "b".repeat(32)];
  await cacheSet("odds:basketball_nba:us:v4", ids.map(id => ({
    id, sport_key: "basketball_nba", home_team: "Home", away_team: "Away",
    commence_time: new Date(Date.now() + 3600_000).toISOString(),
    bookmakers: [{ key: "book", title: "Book", markets: [{
      key: "h2h", last_update: "2026-12-06T18:55:00Z", outcomes: [{ name: "Home", price: -110 }],
    }] }],
  })), 60_000);
  const send = globalThis.fetch;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async input => {
    calls.push(new URL(String(input)).pathname);
    return Response.json({ bookmakers: [] });
  });
  const logRateLimits: Array<Record<string, unknown>> = [];
  const app = express().use((req, _res, next) => {
    const account = req.get("x-test-account");
    if (account) Object.assign(req, { auth: () => ({ userId: account, tokenType: "session_token" }) });
    req.log = { info(fields: Record<string, unknown>, message: string) {
      if (message === "browse odds rate limited") logRateLimits.push(fields);
    } } as typeof logger;
    next();
  }).use(oddsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const path = `http://127.0.0.1:${address.port}/sports/odds?sport=nba`;
  const browse = await (await send(path)).json();
  assert.equal(browse.length, 2);
  assert.equal(browse[0].markets[0].outcomes[0].sourceUpdatedAt, "2026-12-06T18:55:00Z");
  assert.deepEqual(calls, []);
  const opened = await (await send(`${path}&eventId=${ids[1]}`)).json();
  assert.deepEqual(opened.map((g: { id: string }) => g.id), [ids[1]]);
  assert.deepEqual(calls, [`/v4/sports/basketball_nba/events/${ids[1]}/odds/`]);
  await send(`${path}&eventId=${"c".repeat(32)}`);
  assert.equal(calls.length, 1);
  let last: Response | undefined;
  for (let i = 0; i < 28; i++) last = await send(path);
  assert.equal(last?.status, 429);
  assert.equal(logRateLimits.length, 1);
  assert.equal(logRateLimits[0]?.clientKind, "ip");
  assert.match(String(logRateLimits[0]?.clientKey), /^[a-f0-9]{24}$/);
  const auth = { headers: { "x-test-account": "fixture-account" } };
  const firstSignedIn = await send(path, auth);
  assert.equal(firstSignedIn.status, 200, "account receives a separate allowance from its IP");
  for (let i = 0; i < 30; i++) last = await send(path, auth);
  assert.equal(last?.status, 429);
  assert.equal(logRateLimits.length, 2);
  assert.equal(logRateLimits[1]?.clientKind, "user");
  assert.match(String(logRateLimits[1]?.clientKey), /^[a-f0-9]{24}$/);
  assert.notEqual(logRateLimits[1]?.clientKey, logRateLimits[0]?.clientKey);
  assert.equal(calls.length, 1);
});

test("browse props retain their HTTP error and add a not-loaded state when the provider fails", async t => {
  const priorKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-key";
  t.after(() => {
    if (priorKey === undefined) delete process.env.ODDS_API_KEY;
    else process.env.ODDS_API_KEY = priorKey;
  });
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "fixture unavailable" }, { status: 503 }));
  const app = express().use((req, _res, next) => { req.log = logger; next(); }).use(propsRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const unresolved = await send(`http://127.0.0.1:${address.port}/sports/props?sport=nba&eventId=espn-fixture`);
  assert.equal(unresolved.status, 200);
  const empty = await unresolved.json();
  assert.deepEqual(empty.props, []);
  assert.equal(empty.propsAvailability, "not_loaded");
  // Scope to one base market: optional bundles can outlive a failed base response.
  const response = await send(`http://127.0.0.1:${address.port}/sports/props?sport=nba&marketKeys=player_double_double&eventId=${"e".repeat(32)}`);
  assert.equal(response.status, 502);
  assert.equal((await response.json()).propsAvailability, "not_loaded");
});
