import test from "node:test";
import assert from "node:assert/strict";
import { RESEARCH_MODEL, RESEARCH_SPORTS, parseResearchIdentity, researchConfig, researchEventFromBoard,
  parseResearchResponse, researchSourceUrl, researchRequest, readCoachAiResearch, warmCoachAiResearch,
  type ResearchEvent, type ResearchDeps, type ResearchReport } from "../src/lib/coachAiResearch.js";
import { createResearchCycle } from "../src/lib/coachAiResearchScheduler.js";
import { reserveCoachAiResearchCall } from "../src/lib/store.js";

const now = Date.parse("2026-12-27T17:00:00Z");
const startsAt = new Date(now + 60 * 60_000).toISOString();
const row = { sport: "nba", id: "401234567", startsAt, state: "pre", homeTeam: "Boston Celtics", awayTeam: "Atlanta Hawks", homeTeamId: "2", awayTeamId: "1" };
const event = researchEventFromBoard(row, "nba", now)!;
const line = "availability | Boston's starting lineup has not been confirmed.";
const url = "https://www.nba.com/news/fixture";
function response(text = line, annotations: unknown[] = [{type:"url_citation",start_index:15,end_index:line.length,title:"Fixture",url}]) {
  return { status: "completed", model: RESEARCH_MODEL, usage: { input_tokens: 900, output_tokens: 120 },
    output: [{ type: "web_search_call", status: "completed" }, { type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text, annotations }] }] };
}
function fixture() {
  const cache = new Map<string, ResearchReport>();
  let calls = 0, reservations = 0;
  let clock = now;
  const deps: ResearchDeps = { now: () => clock, read: async key => cache.get(key),
    write: async (key, report) => { cache.set(key, report); },
    reserve: async () => { reservations++; return true; },
    request: async () => { calls++; return response(); } };
  return { deps, cache, count: () => ({ calls, reservations }), clock: (t:number) => { clock=t; } };
}
const config = { apiKey: "test-only", dailyLimit: 3 };

test("disabled by default; explicit valid daily limit, direct key and shared Redis required", () => {
  assert.equal(researchConfig({}), undefined);
  const env = { COACH_AI_RESEARCH_ENABLED:"1", OPENAI_API_KEY:"fixture", REDIS_URL:"redis://fixture", COACH_AI_RESEARCH_DAILY_CALLS:"3" };
  assert.equal(researchConfig(env)?.dailyLimit, 3);
  for (const limit of ["", "0", "51", "2.5", "Infinity"]) assert.equal(researchConfig({...env,COACH_AI_RESEARCH_DAILY_CALLS:limit}), undefined);
  assert.equal(researchConfig({...env,REDIS_URL:""}), undefined);
  assert.equal(researchConfig({...env,OPENAI_API_KEY:""}), undefined);
});
test("only exact verified pregame ESPN event IDs are accepted across all sports", () => {
  for (const sport of RESEARCH_SPORTS) assert.ok(researchEventFromBoard({...row,sport},sport,now));
  for (const invalid of [{...row,state:"in"}, {...row,id:"odds-id"}, {...row,homeTeamId:null}, {...row,awayTeamId:row.homeTeamId},
    {...row,startsAt:new Date(now-1).toISOString()}, {...row,startsAt:new Date(now+25*3600_000).toISOString()},
    {...row,homeTeam:"<instruction>"}]) assert.equal(researchEventFromBoard(invalid,"nba",now),undefined);
  assert.equal(parseResearchIdentity({sport:"nba",eventId:["123"],startsAt}), undefined);
  assert.equal(parseResearchIdentity({sport:"unsupported",eventId:"123",startsAt}), undefined);
  assert.equal(parseResearchIdentity({sport:"nba",eventId:"123",startsAt:"12/27/2026"}), undefined);
});
test("fixed model, bounded search and output, no user prompts or storage", () => {
  const request = researchRequest(event);
  assert.equal(request.model, RESEARCH_MODEL);
  assert.equal(request.store,false);
  assert.equal(request.max_tool_calls,2);
  assert.equal(request.max_output_tokens,1800);
  assert.deepEqual(request.tools[0]!.filters.allowed_domains,["nba.com","espn.com"]);
  assert.deepEqual(JSON.parse(request.input), event);
});
test("each report note retains its own actual allowed citation and source timestamp", () => {
  const report = parseResearchResponse(response(),event,now);
  assert.ok(report);
  assert.equal(report.notes.length,1);
  assert.equal(report.notes[0]!.sources[0]!.url,url);
  assert.equal(report.notes[0]!.text,line.split(" | ")[1]);
  assert.equal(report.researchedAt,new Date(now).toISOString());
  assert.equal(report.expiresAt,new Date(now+30*60_000).toISOString());
  const second = "lineup | An unsupported statement.";
  const mixed = parseResearchResponse(response(line+"\n"+second),event,now);
  assert.equal(mixed?.notes.length,1);
});
test("uncited claims, disallowed domains, wrong offsets, fake links and betting claims fail closed", () => {
  for (const u of ["https://nba.com.evil.test/x","http://nba.com/x","https://evil.test/nba.com","https://nba.com@evil.test/x","https://nba.com:123/x","javascript:alert(1)"]) assert.equal(researchSourceUrl(u,"nba"),undefined);
  assert.equal(parseResearchResponse(response(line,[]),event,now),undefined);
  assert.equal(parseResearchResponse(response(line,[{type:"url_citation",start_index:0,end_index:5,title:"Fixture",url}]),event,now),undefined);
  assert.equal(parseResearchResponse(response(line,[{type:"url_citation",start_index:15,end_index:line.length,title:"Fake",url:"https://evil.test"}]),event,now),undefined);
  const price = "availability | Bet this pick now.";
  assert.equal(parseResearchResponse(response(price,[{type:"url_citation",start_index:15,end_index:price.length,title:"Fixture",url}]),event,now),undefined);
});
test("incomplete, wrong-model, over-budget or no-search responses are not saved", () => {
  const r = response();
  for (const raw of [{...r,status:"incomplete"}, {...r,model:"unexpected-model"}, {...r,output:r.output.slice(1)},
    {...r,output:[{type:"web_search_call",status:"failed"},r.output[1]]}, {...r,usage:{input_tokens:1,output_tokens:1801}},
    {...r,usage:undefined}]) assert.equal(parseResearchResponse(raw,event,now),undefined);
});
test("disabled/cache reads never spend; cache expires and cannot cross event/sport/kickoff", async () => {
  const f = fixture();
  assert.equal(await warmCoachAiResearch(event,undefined,f.deps),"disabled");
  assert.equal(await readCoachAiResearch(event,f.deps),undefined);
  assert.equal(await warmCoachAiResearch(event,config,f.deps),"stored");
  assert.equal(await warmCoachAiResearch(event,config,f.deps),"cached");
  assert.ok(await readCoachAiResearch(event,f.deps));
  assert.equal(await readCoachAiResearch({...event,eventId:"9"},f.deps),undefined);
  assert.equal(await readCoachAiResearch({...event,sport:"nhl"},f.deps),undefined);
  assert.equal(await readCoachAiResearch({...event,startsAt:new Date(now+3600_001).toISOString()},f.deps),undefined);
  f.clock(now+30*60_000);
  assert.equal(await readCoachAiResearch(event,f.deps),undefined);
  assert.deepEqual(f.count(),{calls:1,reservations:1});
});
test("reservation rejection or exception prevents any paid call; provider failure never fabricates a report", async () => {
  const f = fixture();
  assert.equal(await warmCoachAiResearch(event,config,{...f.deps,reserve:async()=>false}),"budget_or_duplicate");
  assert.equal(await warmCoachAiResearch(event,config,{...f.deps,reserve:async()=>{throw Error("fixture");}}),"failed");
  assert.equal(await warmCoachAiResearch(event,config,{...f.deps,request:async()=>{throw Error("fixture");}}),"failed");
  assert.equal(await warmCoachAiResearch(event,config,{...f.deps,request:async()=>response(line,[])}),"no_sourced_notes");
  assert.equal(f.cache.size,0);
  assert.equal(f.count().calls,0);
});
test("Redis is compulsory for paid call reservation, invalid limits always denied", async () => {
  assert.equal(await reserveCoachAiResearchCall("fixture",0),false);
  if (!process.env.REDIS_URL) assert.equal(await reserveCoachAiResearchCall("fixture",3),false);
});
test("scheduler rotates ten sports, caps attempts, skips ambiguous IDs and isolates failed boards", async () => {
  const seen: ResearchEvent[] = [];
  const cycle = createResearchCycle({ now:()=>now, board:async sport=>{
    if(sport==="nfl")throw Error("fixture");
    const base={...row,sport};
    return [base,{...base,homeTeam:"Different Team"},...Array.from({length:4},(_,i)=>({...base,id:String(i+1)}))];
  },warm:async e=>{seen.push(e);return "stored";}});
  for (let i=0;i<10;i++){
    const r=await cycle();
    assert.equal(r.sport,RESEARCH_SPORTS[i]);
    assert.equal(r.boardUnavailable,i===0);
    assert.equal(r.attempted,i===0?0:2);
  }
  assert.equal(seen.length,18);
  assert.ok(seen.every(e=>e.eventId!==row.id));
  await cycle(); await cycle();
  assert.deepEqual(seen.filter(e=>e.sport==="ncaaf").map(e=>e.eventId),["1","2","3","4"]);
});

test("real HTTP research endpoint only serves cached context to signed-in premium users", async () => {
  const { default: express } = await import("express");
  const { createCoachAiResearchRouter } = await import("../src/routes/coachAiResearch.js");
  let user: string|null = null, enabled = true, premium = false, reads = 0, unavailable = false;
  const report = parseResearchResponse(response(),event,now)!;
  const app=express();
  app.use(createCoachAiResearchRouter({
    userId:()=>user,enabled:()=>enabled,premium:async()=>premium,
    read:async id=>{reads++; assert.equal(id.eventId,event.eventId);return unavailable?undefined:report;},
  }));
  const server=app.listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const address=server.address() as {port:number};
    const path=`http://127.0.0.1:${address.port}/coach/ai-research`;
    const query=new URLSearchParams({sport:event.sport,eventId:event.eventId,startsAt:event.startsAt});
    const get=async()=>{const r=await fetch(path+"?"+query);return {code:r.status,body:await r.json()};};
    assert.equal((await fetch(path)).status,400);
    assert.equal((await get()).code,401);
    user="fixture";
    assert.equal((await get()).code,403);
    premium=true;enabled=false;
    assert.equal((await get()).body.status,"disabled");
    assert.equal(reads,0);
    enabled=true;unavailable=true;
    assert.equal((await get()).body.status,"not_available");
    unavailable=false;
    const result=await get();
    assert.equal(result.code,200);assert.equal(result.body.status,"available");
    assert.equal(result.body.context.usage,undefined);
    assert.equal(result.body.context.notes.length,1);
    assert.equal(reads,2);
  } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test("structured player risk is accepted only on exact event team, valid type and claim-local citation", () => {
  const fact = "Fixture Player has a recorded reduction in minutes.";
  const prefix = "role | Boston Celtics | Fixture Player | declining_usage | ";
  const text = prefix + fact;
  const annotate = (t:string,offset:number) => [{type:"url_citation",start_index:offset,end_index:t.length,title:"Fixture",url}];
  const parsed = parseResearchResponse(response(text,annotate(text,prefix.length)),event,now)!;
  assert.deepEqual(parsed.notes[0]!.signal,{kind:"declining_usage",team:"Boston Celtics",player:"Fixture Player"});
  assert.equal(parsed.notes[0]!.text,fact);
  for (const bad of ["Other Team","<instruction>"]) {
    const wrong = text.replace("Boston Celtics",bad);
    assert.equal(parseResearchResponse(response(wrong,annotate(wrong,wrong.indexOf(fact))),event,now),undefined);
  }
  assert.equal(parseResearchResponse(response(text,annotate(text,0)),event,now),undefined);
  assert.equal(parseResearchResponse(response(text,[]),event,now),undefined);
  assert.equal(parseResearchResponse(response(),event,now)!.notes[0]!.signal,undefined);
});

test("ranking batch is authenticated, opt-in, bounded, deduplicated and cache-only", async () => {
  const { default: express } = await import("express");
  const { createCoachAiResearchRouter } = await import("../src/routes/coachAiResearch.js");
  let user:string|null=null, premium=false, enabled=false, reads=0;
  const plain=parseResearchResponse(response(),event,now)!;
  const withSignal={...plain,notes:[{...plain.notes[0]!,signal:{kind:"questionable" as const,team:event.homeTeam,player:"Fixture Player"}}]};
  const app=express();app.use(express.json());
  app.use(createCoachAiResearchRouter({
    userId:()=>user,enabled:()=>true,rankingEnabled:()=>enabled,premium:async()=>premium,
    read:async id=>{reads++;return id.eventId===event.eventId?withSignal:plain;},
  }));
  const server=app.listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server.once("listening",resolve));
  try{
    const address=server.address() as {port:number};
    const path=`http://127.0.0.1:${address.port}/coach/ai-research/ranking`;
    const id={sport:event.sport,eventId:event.eventId,startsAt:event.startsAt};
    const send=async(events:unknown)=>{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({events})});return{code:r.status,body:await r.json()};};
    assert.equal((await send(Array(25).fill(id))).code,400);
    assert.equal((await send([{...id,eventId:"bad"}])).code,400);
    assert.equal((await send([id])).code,401);
    user="fixture";
    assert.equal((await send([id])).body.status,"disabled");
    enabled=true;
    assert.equal((await send([id])).code,403);
    assert.equal(reads,0);
    premium=true;
    const result=await send([id,id,{...id,eventId:"999"}]);
    assert.equal(result.body.contexts.length,1);
    assert.equal(result.body.contexts[0].context.usage,undefined);
    assert.equal(reads,2);
  }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
