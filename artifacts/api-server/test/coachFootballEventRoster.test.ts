import test from "node:test";
import assert from "node:assert/strict";
import {enrichFootballEventRoster} from "../src/lib/coachFootballEventRoster.js";
import type {AllowanceBox} from "../src/lib/positionAllowance.js";
const base="https://sports.core.api.espn.com/v2/sports/football/leagues/college-football";
const roster=base+"/events/100/competitions/100/competitors/2/roster";
const box:AllowanceBox={header:{id:"100",competitions:[{status:{type:{completed:true}},competitors:[{team:{id:"1"}},{team:{id:"2"}}]}]},boxscore:{players:[{team:{id:"2"},statistics:[{name:"receiving",athletes:[{athlete:{id:"10"}},{athlete:{id:"11"}}]}]}]}};
test("verified event roster self-reference, unique role, valid participant and official definition are required",async()=>{
 const result=await enrichFootballEventRoster("ncaaf","1",box,async url=>{
  if(url===roster)return {$ref:roster.replace("https:","http:")+"?region=us",entries:[
   {playerId:10,period:0,valid:true,position:{$ref:base+"/positions/1"}},
   {playerId:11,period:0,valid:false,position:{$ref:base+"/positions/1"}},
   {playerId:12,period:0,valid:true,position:{$ref:base+"/positions/1"}}
  ]};
  assert.equal(url,base+"/positions/1");return {id:"1",abbreviation:"WR"};
 });
 assert.deepEqual(result.rosters,[{team:{id:"2"},roster:[{athlete:{id:"10",position:{abbreviation:"WR"}}}]}]);
 const rejected=await enrichFootballEventRoster("ncaaf","1",box,async()=>({$ref:roster.replace("/competitors/2/","/competitors/1/"),entries:[]}));
 assert.equal(rejected,box);
});
