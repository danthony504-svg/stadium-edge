import test from "node:test";
import assert from "node:assert/strict";
import { aiResearchEventForGame, parseAiResearchContext, aiResearchSourceUrl } from "./aiResearchContext.ts";
import { redactPremiumPickFields } from "../coachPremiumGate.ts";
const now = Date.parse("2026-12-27T17:00:00Z");
const startsAt = new Date(now + 60*60_000).toISOString();
const game={sport:"nba",id:"123",startsAt,homeTeam:"Boston Celtics",awayTeam:"Atlanta Hawks",homeTeamId:"2",awayTeamId:"1"};
const event=aiResearchEventForGame(game)!;
const good={status:"available",context:{schema:1,event,model:"gpt-6.3-astra",researchedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*60_000).toISOString(),
  notes:[{category:"availability",text:"No confirmed starting lineup.",sources:[{title:"League report",url:"https://nba.com/news/fixture"}]}]}};
test("real ESPN event only; provider odds ID or repeated participant blocked",()=>{
  assert.equal(event.eventId,"123");
  assert.equal(aiResearchEventForGame({...game,id:"odds-id"}),undefined);
  assert.equal(aiResearchEventForGame({...game,awayTeamId:"2"}),undefined);
  assert.equal(aiResearchEventForGame({...game,sport:"unsupported"}),undefined);
});
test("source context must match exact event, teams, IDs, kickoff and freshness",()=>{
  assert.equal(parseAiResearchContext(good,event,now)?.notes.length,1);
  for(const expected of [{...event,eventId:"124"},{...event,awayTeam:"Other"},{...event,homeTeamId:"8"},
    {...event,startsAt:new Date(now+7200_000).toISOString()},{...event,sport:"nhl"}])assert.equal(parseAiResearchContext(good,expected,now),undefined);
  assert.equal(parseAiResearchContext(good,event,now+30*60_000),undefined);
  assert.equal(parseAiResearchContext({status:"not_available"},event,now),undefined);
});
test("untrusted URL rejected independently on mobile; notes without valid source hidden",()=>{
  for(const url of ["http://nba.com","https://nba.com.evil.test","javascript:alert(1)","https://nba.com@evil.test","https://nba.com:8888"])assert.equal(aiResearchSourceUrl(url,"nba"),undefined);
  const bad={...good,context:{...good.context,notes:[{category:"availability",text:"Fixture",sources:[{url:"https://evil.test",title:"Fake"}]}]}};
  assert.equal(parseAiResearchContext(bad,event,now),undefined);
});
test("locked and free-preview redaction cannot leak AI event metadata",()=>{
  const locked=redactPremiumPickFields({game:"Fixture",pick:"Fixture",market:"Moneyline",odds:200,aiResearchEvent:event});
  assert.equal(locked.aiResearchEvent,undefined);
  assert.doesNotMatch(JSON.stringify(locked),/Boston Celtics|Atlanta Hawks/);
});
