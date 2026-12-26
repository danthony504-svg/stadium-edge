import test from "node:test";
import assert from "node:assert/strict";
import {researchPositionEvidence} from "../lib/coach/researchPositionEvidence.ts";
import type {FootballOppDefenseSlice} from "../lib/footballRushDefense.ts";
test("soccer starter cohort is labeled and cannot affect player ranking",()=>{
 const cutoff=Date.parse("2026-12-15");
 const defense={positionEvidence:{sport:"soccer",teamId:"123",state:"settled",pack:{
  source:"ESPN completed opposing starting lineups; starters only (substitutes excluded)",receivedAt:"2026-12-14",
  rows:[],thresholds:[{position:"F",market:"player_shots",games:[1,2,3,4,5].map(i=>({eventId:String(i),date:"2026-12-0"+i,values:[3,4]}))}]
 }}} as FootballOppDefenseSlice;
 const r=researchPositionEvidence({sport:"soccer",opponentId:"123",position:"FW",market:"player_shots",line:1.5,side:"Over",defense,cutoff,minimumGames:5});
 assert.match(r.used.join(" "),/starting forwards.*starters only \(substitutes excluded\)/);
 assert.equal(r.rankAdjustment,0);
 const exact=researchPositionEvidence({sport:"soccer",opponentId:"123",position:"CF",market:"player_shots",line:1.5,side:"Over",defense,cutoff,minimumGames:5});
 assert.equal(exact.used.length,0);
});
