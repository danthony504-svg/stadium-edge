import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchSlateGameSimulationsWithStatus} from './coachGameMonteCarlo.ts';

test('full-game simulation does not wait for irrelevant team period fetches; NBA period queries retain them', async t => {
 const requests: {url:string,body:any}[]=[];
 t.mock.method(globalThis,'fetch',async (url:any,init:any) => {
   requests.push({url:String(url),body:init?.body ? JSON.parse(init.body):null});
   return new Response('null',{status:200,headers:{'content-type':'application/json'}});
 });
 const game='Audit Away @ Audit Home';
 const ids=new Map([[game,{sport:'nba',homeTeamId:'audit-home',awayTeamId:'audit-away',homeTeam:'Audit Home',awayTeam:'Audit Away'}]]);
 await fetchSlateGameSimulationsWithStatus(new Map([[game,[{sport:'nba',game,market:'Moneyline',pick:'Audit Home',odds:-110}]]]),ids);
 assert.equal(requests.filter(r=>r.url.includes('team-period-stats')).length,0);
 assert.equal(requests.find(r=>r.url.includes('game-outcome'))?.body.simulations,10000);
 requests.length=0;
 await fetchSlateGameSimulationsWithStatus(new Map([[game,[{sport:'nba',game,market:'Q1 Spread',pick:'Audit Home -2.5',odds:-110}]]]),ids);
 assert.equal(requests.filter(r=>r.url.includes('team-period-stats')).length,2);
});

test("bound rematches issue distinct simulation requests without a label fallback", async t => {
  const requests: { espnEventId: string; homeTeamId: string; awayTeamId: string }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    return Response.json({ espnEventId: body.espnEventId });
  });
  const game = "Rematch Away @ Rematch Home";
  const line = { sport: "nba", game, market: "Moneyline", pick: "Rematch Home", odds: -110 };
  const ids = { sport: "nba", homeTeamId: "11", awayTeamId: "22", homeTeam: "Rematch Home", awayTeam: "Rematch Away" };
  const board = new Map([["401900001", [line]], ["401900002", [line]], ["unbound", [line]]]);
  const bound = new Map([["401900001", ids], ["401900002", ids]]);
  const result = await fetchSlateGameSimulationsWithStatus(board, new Map([[game, ids]]), undefined, bound);
  assert.deepEqual(requests.map(({ espnEventId, homeTeamId, awayTeamId }) =>
    [espnEventId, homeTeamId, awayTeamId]).sort(), [
    ["401900001", "11", "22"], ["401900002", "11", "22"],
  ]);
  assert.deepEqual([...result.sims.keys()].sort(), ["401900001", "401900002"]);
  assert.deepEqual(result.unresolved, ["unbound"]);
});

test("legacy and event-aware simulation clients enforce the paired response contract", async t => {
  const { fetchGameOutcomeSimulation } = await import("./api.ts");
  const opts = {
    sport: "nba", homeTeamId: "11", awayTeamId: "22", homeTeam: "Home", awayTeam: "Away",
  };
  let reply: Record<string, unknown> = {};
  let sent: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return Response.json(reply);
  });
  assert.deepEqual(await fetchGameOutcomeSimulation(opts), {});
  assert.equal(sent.espnEventId, undefined);
  const eventAware = { ...opts, espnEventId: "401900003" };
  reply = { espnEventId: "401900003" };
  assert.deepEqual(await fetchGameOutcomeSimulation(eventAware), reply);
  assert.equal(sent.espnEventId, "401900003");
  for (const oldOrWrongReply of [{}, { espnEventId: "401900004" }]) {
    reply = oldOrWrongReply;
    await assert.rejects(fetchGameOutcomeSimulation(eventAware), /game_simulation_event_id_mismatch/);
  }
});

test("full-board scanner rejects a missing ESPN slate explicitly", async () => {
  const { buildTopLegsFromFullBoardScan } = await import("./boardMarketScanner.ts");
  await assert.rejects(buildTopLegsFromFullBoardScan({
    target: 2, oddsGames: [], propPool: [], realOdds: [], gameMeta: [], teamIdMap: new Map(),
  }), /coach_espn_slate_missing/);
});

test("Coach prop rematches use bound team IDs and keep prop results separate when the input order changes", async t => {
  const { fetchPropSimulations } = await import("./api.ts");
  const calls: { homeTeamId: string; awayTeamId: string; props: Array<{ opponentTeamId: string }> }[] = [];
  const key = "Player One|player_points|20.5|Over";
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json({ props: [{ key, market: "player_points", simulations: 10000, hitProbability: body.awayTeamId === "22" ? 0.7 : 0.6 }] });
  });
  const game = "Away @ Home";
  const rows = ["first", "second", "unbound"].map(eventId => ({
    eventId, game, sport: "nba", player: "Player One", line: 20.5, side: "Over" as const,
    odds: -110, marketLabel: "Points", marketKey: "player_points",
    playerTeamId: "11", athleteId: "123",
  }));
  const picks = rows.map(row => ({
    ...row, isProp: true, propLine: row.line, propSide: row.side, propMarketKey: row.marketKey,
  }));
  const boundPropEvents = new Map([
    ["first", { sport: "nba", homeTeam: "Home", awayTeam: "Away", homeTeamId: "11", awayTeamId: "22", espnEventId: "101" }],
    ["second", { sport: "nba", homeTeam: "Home", awayTeam: "Away", homeTeamId: "11", awayTeamId: "33", espnEventId: "102" }],
  ]);
  const result = await fetchPropSimulations(picks, rows, { boundPropEvents });
  assert.deepEqual(calls.map(c => [c.homeTeamId, c.awayTeamId, c.props[0]?.opponentTeamId]).sort(), [
    ["11", "22", "22"], ["11", "33", "33"],
  ]);
  assert.equal(result.hits.has(key), false);
  assert.equal(result.hits.get(`espn:101|${key}`)?.hitProbability, 0.7);
  assert.equal(result.hits.get(`espn:102|${key}`)?.hitProbability, 0.6);

  const { simPropBatch } = await import("./boardMarketScanner.ts");
  const scannerPicks = picks.map(p => ({ ...p, market: "Points", pick: "Player One Over 20.5 Points",
    espnEventId: boundPropEvents.get(p.eventId)?.espnEventId,
  }));
  const { lookupPropSimHit } = await import("./propSelection.ts");
  for (const order of [scannerPicks, [...scannerPicks].reverse()]) {
    const { hits } = await simPropBatch(order, rows, undefined, undefined, { boundPropEvents });
    assert.equal(hits.get(`espn:101|${key}`)?.hitProbability, 0.7);
    assert.equal(hits.get(`espn:102|${key}`)?.hitProbability, 0.6);
    assert.equal(hits.size, 2);
    assert.deepEqual(Object.fromEntries(order.map(pick => [pick.eventId, lookupPropSimHit(pick, null, hits)])), {
      first: 0.7, second: 0.6, unbound: null,
    });
  }
});
