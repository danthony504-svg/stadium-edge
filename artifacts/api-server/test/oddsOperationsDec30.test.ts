import assert from "node:assert/strict";
import { test } from "node:test";
import { activeConfiguredSoccerOddsKeys } from "../src/lib/activeTennisOddsKeys.ts";
import { filterGamePeriodOddsKeys } from "../src/lib/oddsPeriodKeys.ts";
import { cacheGet, cacheSet } from "../src/lib/store.ts";
import { sendOddsCreditAlert } from "../src/lib/oddsProviderQuota.ts";
import { warmBulkOdds, recoverBulkOdds, bulkOddsCacheKey } from "../src/lib/oddsColdStart.ts";

test("soccer only uses configured, verified active leagues and distinguishes unknown calendars", () => {
  assert.deepEqual(activeConfiguredSoccerOddsKeys([
    {key:"soccer_france_ligue_one",active:true}, {key:"soccer_uefa_champs_league",active:false},
    {key:"soccer_epl",active:true}, {key:"soccer_france_ligue_one",active:true},
  ]), ["soccer_france_ligue_one"]);
  assert.deepEqual(activeConfiguredSoccerOddsKeys([{key:"soccer_fifa_world_cup",active:false}]), []);
  assert.equal(activeConfiguredSoccerOddsKeys(undefined), null);
  assert.equal(activeConfiguredSoccerOddsKeys([{key:"soccer_uefa_champs_league"}]), null);
});

test("men's NCAA basketball excludes unsupported quarter reservations, other sports unchanged", () => {
  const keys = ["alternate_spreads","h2h_h1","team_totals_h2","spreads_q1","alternate_team_totals_q4","totals_q2"];
  assert.deepEqual(filterGamePeriodOddsKeys("basketball_ncaab", keys), keys.slice(0,3));
  for (const sport of ["basketball_nba","basketball_wnba","americanfootball_nfl","americanfootball_ncaaf"]) {
    assert.deepEqual(filterGamePeriodOddsKeys(sport, keys), keys);
  }
});

test("calendar and NCAA evidence survive generic cache churn without extending their TTLs", async () => {
  const keys = ["odds:sportslist:v1","opponent-markets:ncaab:fixture:v13","coach-ncaab-school-evidence:fixture"];
  for (const key of keys) await cacheSet(key, {verified:true}, 60_000);
  for (let i=0;i<260;i++) await cacheSet("dec30-fixture-generic:"+i, i, 60_000);
  for (const key of keys) assert.deepEqual(await cacheGet(key), {verified:true});
  await cacheSet("opponent-markets:ncaab:expired:v13", {verified:true}, -1);
  assert.equal(await cacheGet("opponent-markets:ncaab:expired:v13"), undefined);
});

test("odds alerts use the approved Telegram transport only when acknowledged", async () => {
  const env = { TELEGRAM_BOT_TOKEN:"123456:fixture-token", TELEGRAM_CHAT_ID:"-100fixture" };
  let calls = 0;
  const fake = (async (url, init) => {
    calls++;
    assert.match(String(url), /^https:\/\/api\.telegram\.org\/bot/);
    assert.equal(JSON.parse(String(init?.body)).chat_id, "-100fixture");
    return Response.json({ok:true});
  }) as typeof fetch;
  assert.equal(await sendOddsCreditAlert("fixture", env, fake), true);
  assert.equal(await sendOddsCreditAlert("fixture", {...env,RELIABILITY_TELEGRAM_ENABLED:"0"}, fake), false);
  assert.equal(calls,1);
  assert.equal(await sendOddsCreditAlert("fixture", env, async () => Response.json({ok:false})), false);
  assert.equal(await sendOddsCreditAlert("fixture", env, async () => new Response("",{status:403})), false);
  const explicit = (async url => {
    assert.equal(String(url),"https://alerts.example.test/fixture");
    return new Response("",{status:500});
  }) as typeof fetch;
  assert.equal(await sendOddsCreditAlert("fixture", {...env,ODDS_CREDIT_ALERT_WEBHOOK_URL:"https://alerts.example.test/fixture"}, explicit), false);
});

test("cold Coach read joins a running scheduled fill, never issues a second paid request", async () => {
  const originalFetch = globalThis.fetch;
  const oldKey = process.env.ODDS_API_KEY;
  process.env.ODDS_API_KEY = "fixture-ops-dec30";
  let calls = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release=resolve; });
  globalThis.fetch = async () => {
    calls++;
    await pending;
    return Response.json([{id:"verified-fixture"}]);
  };
  try {
    const sportKey = "basketball_dec30_fixture";
    const scheduled = warmBulkOdds<{id:string}>(sportKey,"h2h","scheduled_refresh");
    const coach = recoverBulkOdds<{id:string}>(sportKey,"h2h",false);
    release();
    assert.deepEqual(await scheduled, [{id:"verified-fixture"}]);
    assert.deepEqual(await coach, [{id:"verified-fixture"}]);
    assert.equal(calls,1);
    assert.deepEqual(await cacheGet(bulkOddsCacheKey(sportKey)), [{id:"verified-fixture"}]);
  } finally {
    globalThis.fetch=originalFetch;
    if (oldKey === undefined) delete process.env.ODDS_API_KEY; else process.env.ODDS_API_KEY=oldKey;
  }
});
