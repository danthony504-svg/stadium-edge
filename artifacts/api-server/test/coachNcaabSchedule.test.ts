import test from "node:test";
import assert from "node:assert/strict";
import { resolveCoachNcaabSchedule, type CoachSchedule, type CoachScheduleEvent } from "../src/lib/coachNcaabSchedule.js";
import { opponentMarketAllowanceWithState, peekCoachOpponentMarketAllowance, coachWarmPackStatus } from "../src/lib/loadOpponentMarketAllowance.js";
import { cacheGet } from "../src/lib/store.js";

const now=Date.parse("2026-12-27T06:00:00Z");
const event=(id:string,daysAgo=1,completed=true):CoachScheduleEvent=>({id,date:new Date(now-daysAgo*86400_000).toISOString(),competitions:[{status:{type:{completed}}}]});
const schedule=(events:CoachScheduleEvent[],id="42",year=2027,type=2):CoachSchedule=>({team:{id,groups:{id:"51"}},season:{year,type},events});

test("a thin regular-season default is rechecked explicitly and recovered without double-counting",async()=>{
 let calls=0;
 const got=await resolveCoachNcaabSchedule(schedule([event("one"),event("two",2)]),"42",now,async year=>{
  calls++;assert.equal(year,2027);
  return schedule([event("one"),event("three",3),event("four",4),event("five",5),event("future",-1),event("not-final",1,false)]);
 });
 assert.equal(calls,1);
 assert.deepEqual(got.events.map(e=>e.id),["one","two","three","four","five"]);
 assert.equal(got.verified,true);assert.equal(got.sourceCount,2);
});
test("wrong-team, previous-year and non-regular fallback schedules never supply history or certify shortage",async()=>{
 for (const alternate of [schedule([event("injected")],"999"),schedule([event("injected")],"42",2026),schedule([event("injected")],"42",2027,3)]){
  const got=await resolveCoachNcaabSchedule(schedule([event("one")]),"42",now,async()=>alternate);
  assert.equal(got.verified,false);assert.equal(got.sourceCount,1);assert.deepEqual(got.events.map(e=>e.id),["one"]);
 }
 await assert.rejects(resolveCoachNcaabSchedule(schedule([event("one")],"999"),"42",now,async()=>schedule([])),/Unverified/);
 await assert.rejects(resolveCoachNcaabSchedule(schedule([],"42",2026),"42",now,async()=>schedule([])),/Unverified/);
 const error=await resolveCoachNcaabSchedule(schedule([]),"42",now,async()=>{throw Error("timeout");});
 assert.equal(error.verified,false);
});
test("healthy five-game schedule is not fetched twice; malformed and duplicate records do not count",async()=>{
 const recent=Array.from({length:5},(_,i)=>event(String(i),i+1));
 const got=await resolveCoachNcaabSchedule(schedule([...recent,recent[0]!,{id:"bad",date:"?",competitions:[{status:{type:{completed:true}}}]}]),"42",now,async()=>{throw Error("unexpected");});
 assert.equal(got.events.length,5);assert.equal(got.sourceCount,1);
});
test("real loader caches confirmed provider-short history and never builds or reports a ready position pack",async t=>{
 const id="981151";
 const current=new Date();const year=current.getUTCFullYear()+(current.getUTCMonth()>=6?1:0);
 let reads=0;
 t.mock.method(globalThis,"fetch",async(input:unknown)=>{
  const url=new URL(String(input));assert.ok(url.pathname.endsWith("/schedule"));
  assert.ok(url.pathname.includes(id));reads++;
  if(reads===2){assert.equal(url.searchParams.get("season"),String(year));assert.equal(url.searchParams.get("seasontype"),"2");}
  return Response.json(schedule([{...event("thin-fixture",2),date:new Date(Date.now()-2*86400_000).toISOString()}],id,year));
 });
 const first=await opponentMarketAllowanceWithState("ncaab",id,true);
 assert.equal(first.state,"unavailable");assert.equal(first.positionState,"unavailable");assert.equal(first.completedScheduleGames,1);
 assert.equal(first.scheduleSources,2);assert.equal(first.providerGroupId,"51");
 const cached=await cacheGet<{completedScheduleGames:number;rows:unknown[] }>(`opponent-markets:ncaab:${id}:v13`);
 assert.equal(cached?.completedScheduleGames,1);assert.deepEqual(cached?.rows,[]);
 assert.equal((await peekCoachOpponentMarketAllowance("ncaab",id)).state,"unavailable");
 await opponentMarketAllowanceWithState("ncaab",id,true);
 assert.equal(reads,2,"cache avoids further ESPN requests");
});
test("provider read failure is not cached or labelled a verified short season",async t=>{
 const id="981152";const current=new Date();const year=current.getUTCFullYear()+(current.getUTCMonth()>=6?1:0);
 t.mock.method(globalThis,"fetch",async(input:unknown)=>new URL(String(input)).search
  ? new Response("upstream unavailable",{status:503})
  : Response.json(schedule([],id,year)));
 const pack=await opponentMarketAllowanceWithState("ncaab",id,true);
 assert.equal(pack.completedScheduleGames,undefined);
 assert.equal(coachWarmPackStatus(pack).state,"unavailable");
 assert.equal(await cacheGet(`opponent-markets:ncaab:${id}:v13`),undefined);
});

test("v13 rollout reuses a fully ready current-season v12 pack only for its existing cache lifetime",async t=>{
 const {cacheSet}=await import("../src/lib/store.js");
 const id="981153",date=new Date(Date.now()-60_000).toISOString();
 const positionGames=Array.from({length:5},(_,i)=>({eventId:String(i),date,values:[15]}));
 await cacheSet(`opponent-markets:ncaab:${id}:v12`,{
   rows:[{market:"player_points",sampleSize:5,firstGame:date,lastGame:date}],
   positionAllowances:{source:"fixture",receivedAt:date,rows:[],thresholds:[{position:"PG",market:"player_points",games:positionGames}]}
 },60_000);
 let reads=0;t.mock.method(globalThis,"fetch",async()=>{reads++;throw Error("no network on ready cached pack");});
 assert.equal((await peekCoachOpponentMarketAllowance("ncaab",id)).positionState,"settled");
 assert.equal((await opponentMarketAllowanceWithState("ncaab",id,true)).positionState,"settled");
 assert.equal(reads,0);
 assert.equal(await cacheGet(`opponent-markets:ncaab:${id}:v13`),undefined,"old TTL is not renewed");
});

test("NCAAB loader fetches at most 12 boxes for thin position recovery and retains exactly eight general samples",async t=>{
 const id="981154",opponent="981155";
 const current=new Date();const year=current.getUTCFullYear()+(current.getUTCMonth()>=6?1:0);
 const events=Array.from({length:13},(_,i)=>({...event(`ncaab-pos-${i}`,i+1),date:new Date(Date.now()-(i+1)*86400_000).toISOString()}));
 const reads:string[]=[];
 t.mock.method(globalThis,"fetch",async(input:unknown)=>{
  const url=new URL(String(input));
  if(url.pathname.endsWith("/schedule"))return Response.json(schedule(events,id,year));
  const e=events.find(e=>e.id===url.searchParams.get("event"))!;
  assert.ok(e);reads.push(e.id!);const index=events.indexOf(e);
  const position=index<3||index>=8?"PG":"";
  return Response.json({header:{id:e.id,season:{year},competitions:[{date:e.date,status:{type:{completed:true}},
    competitors:[{team:{id},score:"70"},{team:{id:opponent},score:"80"}]}]},
    boxscore:{teams:[{team:{id:opponent},statistics:[{name:"points",value:80}]}],
      players:[{team:{id:opponent},statistics:[{labels:["MIN","PTS","REB","AST"],athletes:[
        {athlete:{id:"fixture-athlete",position:{abbreviation:position}},stats:["25","16","4","3"]}
      ]}]}]}});
 });
 const pack=await opponentMarketAllowanceWithState("ncaab",id,true);
 assert.equal(coachWarmPackStatus(pack).positionState,"settled");
 assert.equal(reads.length,12);assert.equal(new Set(reads).size,12);
 assert.ok(!reads.includes(events[12]!.id!));
 assert.equal(pack.rows.find(r=>r.market==="player_points")?.sampleSize,8);
 const row=pack.positionAllowances?.thresholds?.find(r=>r.position==="PG"&&r.market==="player_points");
 assert.equal(row?.games.length,7);assert.ok(row?.games.every(g=>g.values[0]===16));
});
