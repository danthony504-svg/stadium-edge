import test from "node:test";
import assert from "node:assert/strict";
import { researchPositionEvidence } from "./researchPositionEvidence.ts";
import type { FootballOppDefenseSlice } from "../footballRushDefense.ts";
const cutoff = Date.parse("2026-12-15");
const games = [1,2,3,4,5].map(i=>({eventId:String(i),date:`2026-12-0${i}`,values:[10,3]}));
const defense: FootballOppDefenseSlice = {
 positionEvidence: { sport:"nba", teamId:"DEF",state:"settled",pack:{
   source:"ESPN completed opposing player box scores",receivedAt:"2026-12-14",rows:[],
   thresholds:[{position:"G",market:"player_points",games},{position:"PG",market:"player_points",games:games.map(g=>({...g,values:[3]}))}],
 }},
};
const opts = { sport:"nba", opponentId:"DEF", position:"G", market:"player_points", line:8.5, side:"Over" as const, cutoff, minimumGames:5, defense };
test("broad guards use real G entries, not team total or PG-only stats",()=>{
 const result=researchPositionEvidence(opts);
 assert.match(result.used[0]!,/guards \(G\/PG\/SG grouped\): 6.5 points.*5 games, 10 entries/);
 assert.match(result.used[1]!,/5\/10.*Over 8.5.*not this player's win probability/);
 assert.deepEqual(result.thin,[]);
 assert.match(researchPositionEvidence({...opts,position:"PG",side:"Under"}).used[1]!,/5\/5 opposing point guards.*Under/);
});
test("wrong sport, team, position and market never borrow other evidence",()=>{
 for(const change of [{sport:"wnba"},{opponentId:"OTHER"},{position:"SG"},{position:"G/F"},{market:"player_rebounds"}]){
   assert.deepEqual(researchPositionEvidence({...opts,...change}).used,[]);
 }
 assert.match(researchPositionEvidence({...opts,sport:"mlb"}).thin[0]!,/handedness/);
});
test("empty group, duplicated dates/event IDs and future games cannot inflate the sample",()=>{
 const check=(sample:typeof games)=>researchPositionEvidence({...opts,defense:{positionEvidence:{...defense.positionEvidence!,pack:{...defense.positionEvidence!.pack!,thresholds:[{position:"G",market:"player_points",games:sample}]}}}});
 assert.match(check([...games.slice(0,4),{...games[4]!,values:[]}]).thin[0]!,/4\/5/);
 assert.deepEqual(check([...games.slice(0,4),games[0]!]).used,[]);
 assert.deepEqual(check([...games.slice(0,4),{...games[4]!,date:"2026-12-16"}]).used,[]);
});
test("pending, fallback, and ambiguous source never look like verified position evidence",()=>{
 const result=researchPositionEvidence({...opts,defense:{positionEvidence:{...defense.positionEvidence!,state:"pending"}}});
 assert.match(result.thin[0]!,/still loading/);
 assert.deepEqual(result.used,[]);
 const unbound=researchPositionEvidence({...opts,defense:{opponentMarkets:[]}});
 assert.deepEqual(unbound.used,[]);
});
