import assert from "node:assert/strict";
import test from "node:test";
import { COACH_EVIDENCE_SPORTS, describeCoachEvidenceWarm, EVIDENCE_WARM_FRESH_MS, type WarmSportSummary } from "../src/lib/coachEvidenceWarmStatus.js";
import { rememberCoachSoccerLeagueHints, coachSoccerLeagueHint } from "../src/lib/coachSoccerLeagueHint.js";
import { readEspnScoreboardCoverage } from "../src/lib/espnScoreboardCoverage.js";

const now = 1_800_000_000_000;
const rows = (): WarmSportSummary[] => COACH_EVIDENCE_SPORTS.map(sport => ({sport, boardIncomplete:false,
  upcomingGames:1, unmappedGames:0, invalidGameTimes:0,teams:2,attempted:2,settled:2,unavailable:0,
  positionExpected:sport !== "mlb",positionSettled:sport === "mlb" ? 0 : 2}));
const describe = (summary = rows()) => describeCoachEvidenceWarm({ summary, completedAt:now },false,false,now);
test("warm status distinguishes disabled, cold, failed, future and stale cycles", () => {
  assert.equal(describeCoachEvidenceWarm(null,false,true,now).state,"not_started");
  assert.equal(describeCoachEvidenceWarm(null,true,false,now).state,"disabled");
  assert.equal(describeCoachEvidenceWarm({completedAt:now+1,summary:rows()},false,false,now).state,"stale");
  assert.equal(describeCoachEvidenceWarm({completedAt:now-EVIDENCE_WARM_FRESH_MS-1,summary:rows()},false,true,now).state,"stale");
  assert.equal(describeCoachEvidenceWarm({completedAt:now-1,summary:rows()},false,false,now,now).state,"failed");
});
test("real coverage reports ready samples and labels bounded rotations", () => {
  assert.equal(describe().state,"sample_ready");
  const summary = rows();
  summary[0] = {...summary[0], teams:40} as WarmSportSummary;
  assert.equal(describe(summary).state,"rotating_sample_ready");
});
test("missing, incomplete, unmapped, unavailable or position-missing coverage is not ready", () => {
  assert.equal(describe(rows().slice(1)).state,"incomplete");
  for (const patch of [{boardUnavailable:true}, {boardIncomplete:true}, {unmappedGames:1},
    {invalidGameTimes:1}, {settled:1,unavailable:1}, {positionSettled:0}]) {
    const summary = rows(); summary[0] = {...summary[0], ...patch} as WarmSportSummary;
    assert.equal(describe(summary).state,"incomplete",JSON.stringify(patch));
  }
});
test("idle requires all sport boards covered; MLB has no new position requirement", () => {
  const idle = rows().map(r => ({...r,upcomingGames:0,teams:0,attempted:0,settled:0,positionSettled:0})) as WarmSportSummary[];
  assert.equal(describe(idle).state,"no_upcoming_games");
  idle[0] = {...idle[0],boardIncomplete:true} as WarmSportSummary;
  assert.equal(describe(idle).state,"incomplete");
});
test("soccer path selection uses the verified nearest fixture, rejects unapproved paths and expires", () => {
  const paths = ["soccer/uefa.champions","soccer/fra.1"];
  rememberCoachSoccerLeagueHints([
    {teamId:"913",path:paths[0]!,startsAt:now+20_000},
    {teamId:"913",path:paths[1]!,startsAt:now+10_000},
    {teamId:"914",path:"soccer/unknown",startsAt:now+10_000},
    {teamId:"fake",path:paths[1]!,startsAt:now+10_000},
  ],paths,now);
  assert.equal(coachSoccerLeagueHint("913",now),paths[1]);
  assert.equal(coachSoccerLeagueHint("914",now),undefined);
  assert.equal(coachSoccerLeagueHint("fake",now),undefined);
  assert.equal(coachSoccerLeagueHint("913",now+10_000),undefined);
});
test("coverage distinguishes verified empty days from partial errors and missing event arrays", async () => {
  const days = ["20261225","20261226","20261227"];
  const data = await readEspnScoreboardCoverage("soccer/fra.1",days,async url => {
    if (url.includes(days[0]!)) return {events:[]};
    if (url.includes(days[1]!)) throw Error("upstream failed");
    return {};
  });
  assert.deepEqual(data,{events:[],verifiedDays:[days[0]]});
  await assert.rejects(readEspnScoreboardCoverage("soccer/fra.1",days,async () => {throw Error("offline")}),/all_days_failed/);
});

test("real warmer cycle rotates bounded work, continues through board failures and preserves missing mapping",async()=>{
  const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
  const games=Array.from({length:20},(_,i)=>({startsAt:new Date(now+(i+1)*60_000).toISOString(),
    homeTeamId:String(i*2+1),awayTeamId:String(i*2+2)}));
  let active=0,peak=0;const seen=new Set<string>();
  const deps={games:async(sport:string)=>{if(sport==="nfl")throw Error("offline");return {games,complete:true};},
    warm:async(_sport:string,id:string)=>{seen.add(id);peak=Math.max(peak,++active);
      await new Promise(r=>setImmediate(r));active--;return {state:"settled",positionState:"settled"};}};
  const first=await runCoachEvidenceWarmCycle(deps,now,["nfl","nba"]);
  assert.deepEqual(first[0],{sport:"nfl",boardUnavailable:true});
  assert.deepEqual(first[1],{sport:"nba",boardIncomplete:false,upcomingGames:20,unmappedGames:0,invalidGameTimes:0,
    teams:40,attempted:32,settled:32,unavailable:0,positionExpected:true,positionSettled:32});
  await runCoachEvidenceWarmCycle(deps,now,["nba"]);
  assert.equal(seen.size,40);assert.equal(peak,4);
  const partial=await runCoachEvidenceWarmCycle({...deps,games:async()=>({complete:false,games:[
    {startsAt:new Date(now+60_000).toISOString(),homeTeamId:"10",awayTeamId:null},
    {startsAt:"bad",homeTeamId:"11",awayTeamId:"12"}]})},now,["nfl"]);
  assert.deepEqual(partial[0],{sport:"nfl",boardIncomplete:true,upcomingGames:1,unmappedGames:1,invalidGameTimes:1,
    teams:1,attempted:1,settled:1,unavailable:0,positionExpected:true,positionSettled:1});
});


test("bounded rotation does not imply complete board coverage; only fresh cache reads count",async()=>{
 const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
 const games=Array.from({length:20},(_,i)=>({startsAt:new Date(now+60000).toISOString(),homeTeamId:String(2*i+1),awayTeamId:String(2*i+2)}));
 const deps={games:async()=>games,warm:async()=>({state:"settled",positionState:"settled"}),
   peek:async()=>({state:"settled",positionState:"settled"})};
 const full=await runCoachEvidenceWarmCycle(deps,now,["nba"]);
 const others=rows().filter(r=>r.sport!=="nba");
 assert.equal(describe([...others,...full]).fullCoverageState,"complete");
 const partial=await runCoachEvidenceWarmCycle({...deps,peek:async()=>({state:"unavailable",positionState:"unavailable"})},now,["nba"]);
 assert.equal(describe([...others,...partial]).fullCoverageState,"incomplete");
 const old=rows();old[0]={...old[0],teams:40} as WarmSportSummary;
 assert.equal(describe(old).fullCoverageState,"unverified");
});

test("cache-only full-board checks reuse a live serving pack but reject expired local entries",async()=>{
 const {readFreshWarmPack}=await import("../src/lib/coachEvidenceWarmCycle.js");
 let calls=0;const shared=async()=>{calls++;return "shared";};
 assert.equal(await readFreshWarmPack({expires:now+1,pack:"local"},shared,now),"local");
 assert.equal(calls,0);
 assert.equal(await readFreshWarmPack({expires:now,pack:"expired"},shared,now),"shared");
 assert.equal(calls,1);
 assert.equal(await readFreshWarmPack(undefined,async()=>undefined,now),undefined);
});
test("full-board gaps identify actual team IDs and distinguish position insufficiency and cache absence",async()=>{
 const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
 const games=Array.from({length:18},(_,i)=>({startsAt:new Date(now+60000).toISOString(),homeTeamId:String(2*i+1),awayTeamId:String(2*i+2)}));
 const summary=await runCoachEvidenceWarmCycle({games:async()=>games,
   warm:async()=>({state:"settled",positionState:"unavailable",maxPositionGames:4}),
   peek:async()=>({state:"unavailable",positionState:"unavailable"})},now,["nba"]);
 const row=summary[0]!;
 assert.ok(!("boardUnavailable" in row));
 assert.equal(row.teamGaps?.length,36);
 assert.equal(row.teamGaps?.filter(g=>g.reason==="position_sample_below_minimum"&&g.maxPositionGames===4).length,32);
 assert.equal(row.teamGaps?.filter(g=>g.reason==="cache_not_ready").length,4);
 assert.equal(new Set(row.teamGaps?.map(g=>g.teamId)).size,36);
 assert.equal(describe([...rows().filter(r=>r.sport!=="nba"),row]).fullCoverageState,"incomplete");
});


test("a known thin provider schedule remains incomplete and distinct from an unknown upstream failure",async()=>{
 const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
 const summary=await runCoachEvidenceWarmCycle({games:async()=>[{startsAt:new Date(now+60000).toISOString(),homeTeamId:"1",awayTeamId:"2"}],
   warm:async(_sport,id)=>({state:"unavailable",positionState:"unavailable",...(id==="1"?{completedScheduleGames:1}:{})})},now,["ncaab"]);
 const row=summary[0]!;
 assert.ok(!("boardUnavailable" in row));
 assert.deepEqual(row.teamGaps,[
  {teamId:"1",phase:"warm",reason:"schedule_sample_below_minimum",completedScheduleGames:1},
  {teamId:"2",phase:"warm",reason:"pack_unavailable"},
 ]);
 assert.equal(describe([...rows().filter(r=>r.sport!=="ncaab"),row]).fullCoverageState,"incomplete");
});

test("72-team NCAAB slate warms every cold cache first while keeping the 40-team cap and truthful thin-source coverage",async()=>{
 const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
 const games=Array.from({length:36},(_,i)=>({startsAt:new Date(now+60000).toISOString(),homeTeamId:String(2*i+1),awayTeamId:String(2*i+2)}));
 const ready=new Set(Array.from({length:47},(_,i)=>String(i+1)));
 const selected:string[]=[];
 const knownThin=new Set(Array.from({length:16},(_,i)=>String(i+48)));
 const peek=async(_sport:string,id:string)=>ready.has(id)?{state:"settled",positionState:"settled"}:
  knownThin.has(id)?{state:"unavailable",positionState:"unavailable",completedScheduleGames:1,scheduleSources:2,scheduleSeason:2027,providerGroupId:"51"}:{state:"unavailable",positionState:"unavailable"};
 const deps={games:async()=>games,peek,warm:async(_sport:string,id:string)=>{
  selected.push(id);if(!knownThin.has(id))ready.add(id);return peek(_sport,id);
 }};
 const [r]=await runCoachEvidenceWarmCycle(deps,now,["ncaab"]);assert.ok(r&&!("boardUnavailable" in r));
 assert.equal(r.attempted,40);assert.ok([...Array(9)].every((_,i)=>selected.slice(0,9).includes(String(64+i))));
 assert.equal(r.teamGaps?.length,16);assert.equal(r.cachedUnattempted!+r.settled,56);
 assert.equal(describe([...rows().filter(r=>r.sport!=="ncaab"),r]).fullCoverageState,"incomplete");
});
test("a three-game verified provider schedule is labelled below the five-game position minimum even when team rows settle",async()=>{
 const {runCoachEvidenceWarmCycle}=await import("../src/lib/coachEvidenceWarmCycle.js");
 const [row]=await runCoachEvidenceWarmCycle({games:async()=>[{startsAt:new Date(now+60_000).toISOString(),homeTeamId:"1",awayTeamId:"2"}],
  warm:async()=>({state:"settled",positionState:"unavailable",maxPositionGames:3,completedScheduleGames:3,scheduleSources:2,scheduleSeason:2027,providerGroupId:"51"})},now,["ncaab"]);
 assert.ok(row&&!("boardUnavailable" in row));
 assert.equal(row.teamGaps?.[0]?.reason,"schedule_sample_below_position_minimum");
 assert.equal(row.teamGaps?.[0]?.completedScheduleGames,3);
 assert.equal(describe([...rows().filter(r=>r.sport!=="ncaab"),row]).state,"incomplete");
});
