import test from "node:test";
import assert from "node:assert/strict";
import { historicalOpponentPackTtl, COACH_OPPONENT_LOCAL_CAPACITY } from "../src/lib/coachHistoricalPackTtl.js";
import { activeTennisOddsKeys } from "../src/lib/activeTennisOddsKeys.js";

const min = 60_000;
const ready = {ncaab:true,hasRows:true,verifiedThinSchedule:false,positionReady:true,verifiedCurrentSeason:true};
test("NCAAB completed historical cache survives a 221-team bounded sweep without extending thin packs", () => {
  const cap = 40, cycle = 15 * min, board = 221;
  const ttl = historicalOpponentPackTtl(ready);
  assert.equal(ttl, 180*min);
  assert.ok(Math.ceil(board/cap)*cycle < ttl);
  assert.ok(COACH_OPPONENT_LOCAL_CAPACITY > board + 80);
  const expiry=new Map<number,number>();
  for(let t=0;t<12;t++) {
    const now=t*cycle;
    const ids=Array.from({length:board},(_,i)=>i);
    const cold=ids.filter(i=>(expiry.get(i)??0)<=now);
    for(const i of cold.slice(0,cap))expiry.set(i,now+ttl);
    if(t>=5)assert.equal(ids.filter(i=>(expiry.get(i)??0)>now).length,board);
  }
  assert.equal(historicalOpponentPackTtl({...ready,verifiedThinSchedule:true}),30*min);
  assert.equal(historicalOpponentPackTtl({...ready,positionReady:false}),15*min);
  assert.equal(historicalOpponentPackTtl({...ready,verifiedCurrentSeason:false}),60*min);
  assert.equal(historicalOpponentPackTtl({...ready,hasRows:false}),min);
  assert.equal(historicalOpponentPackTtl({...ready,ncaab:false}),60*min);
});
test("inactive French Open does not create two false cached bulk requests",()=>{
  assert.deepEqual(activeTennisOddsKeys([
    {key:"tennis_atp_french_open",active:false},
    {key:"tennis_wta_french_open",active:false},
    {key:"basketball_nba",active:true}
  ]),[]);
  assert.deepEqual(activeTennisOddsKeys([
    {key:"tennis_atp_custom",active:true},
    {key:"tennis_atp_custom",active:true},
    {key:"tennis_wta_custom",active:true}
  ]),["tennis_atp_custom","tennis_wta_custom"]);
  assert.deepEqual(activeTennisOddsKeys([]),[]);
  for(const invalid of [undefined,null,{},[null],[{key:"tennis_atp_french_open"}]])assert.equal(activeTennisOddsKeys(invalid),null);
});
