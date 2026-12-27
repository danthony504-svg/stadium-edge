import test from "node:test";
import assert from "node:assert/strict";
import { selectResearchTicket } from "../lib/coach/researchOnly.ts";
import { createAiResearchRanker, aiResearchRankingEvents, MAX_AI_RESEARCH_RANK_PENALTY } from "../lib/coach/aiResearchRanking.ts";
import { researchEventBindings, verifiedResearchPropBinding } from "../lib/coach/researchBindings.ts";
import { aiResearchEventForGame } from "../lib/coach/aiResearchContext.ts";
import type { EspnGame, OddsGame, PropPoolEntry } from "../lib/api.ts";
type ResearchInput = Parameters<typeof selectResearchTicket>[0];
const now = Date.parse("2026-12-27T18:00:00Z");
const startsAt = new Date(now + 3 * 3600_000).toISOString();
const date = (i: number) => new Date(now - (i + 1) * 86400_000).toISOString();
const configs = {
  nba: ["player_points", "PTS", 20, 15.5, "Points"],
  wnba: ["player_points", "PTS", 20, 15.5, "Points"],
  ncaab: ["player_points", "PTS", 20, 15.5, "Points"],
  nfl: ["player_reception_yds", "receivingYards", 70, 50.5, "Receiving Yards"],
  ncaaf: ["player_reception_yds", "receivingYards", 70, 50.5, "Receiving Yards"],
  nhl: ["player_shots_on_goal", "SOG", 4, 2.5, "Shots on Goal"],
  mlb: ["batter_hits", "H", 3, 1.5, "Hits"],
  soccer: ["player_shots", "SH", 4, 2.5, "Shots"],
} as const;
type Sport = keyof typeof configs;

function fixture(sports: Sport[], target: number, playersPerGame = 8, realTeams?: [string, string, string, string]): ResearchInput {
  const games: EspnGame[] = [], oddsGames: OddsGame[] = [], props: PropPoolEntry[] = [];
  const history: ResearchInput["history"] = {}, defense: ResearchInput["defense"] = {};
  for (const [i, sport] of sports.entries()) {
    const [market, stat, value, line, label] = configs[sport];
    const suffix = String.fromCharCode(65 + i);
    const [home, away, homeAbbr, awayAbbr] = realTeams ?? ["Fixture HX" + suffix, "Opponent AX" + suffix, "HX" + suffix, "AX" + suffix];
    const id = "provider-" + i, homeTeamId = String(i * 2 + 100), awayTeamId = String(i * 2 + 101);
    const game = away + " @ " + home;
    games.push({ id: String(401000000 + i), sport, homeTeam: home, awayTeam: away, homeTeamId, awayTeamId, homeAbbr, awayAbbr,
      startsAt, state: "pre", status: "Scheduled", name: game, shortName: awayAbbr + " @ " + homeAbbr });
    oddsGames.push({ id, sport, homeTeam: home, awayTeam: away, commenceTime: startsAt, markets: [] });
    defense[sport + "#" + awayTeamId] = { opponentMarkets: [{
      market, sampleSize: 5, perGame: value, firstGame: date(4), lastGame: date(0), scope: "team_allowed", source: "ESPN",
    }] };
    for (let j = 0; j < playersPerGame; j++) {
      const athleteId = String(100000 + i * playersPerGame + j), player = "Fixture Player " + athleteId;
      history[player + "#" + athleteId] = { recent: Array.from({ length: 5 }, (_, k) => ({ date: date(k), stats: { [stat]: value, MIN: "33:30" } })) };
      for (const [rung, alt] of [[line, false], [line + 0.5, true]] as const) for (const side of ["Over", "Under"] as const) {
        props.push({ sport, game, marketLabel: label, marketKey: market, player, athleteId, playerTeamId: homeTeamId,
          startsAt, eventId: id, sportsbook: "FixtureBook", sourceUpdatedAt: new Date(now - 60_000).toISOString(),
          teamAbbr: homeAbbr, position: "G", line: rung, side, odds: -110, alt });
      }
    }
  }
  return { now, target, games, oddsGames, props, history, defense, injuries: {}, matchups: {}, moneylines: false, gameCap: null, requireMix: false };
}

// Synthetic slate for deterministic A/B tests. The mock research describes
// fixture facts, not real games, player reports, source pages or outcomes.
function mixedFixture(){
  const input=fixture(["nba","nfl","nhl","nba","nfl","nhl"],10,5);
  input.moneylines=true;input.requireMix=true;
  input.oddsGames=input.oddsGames.map(g=>({...g,markets:[{key:"h2h",outcomes:[
    {name:g.homeTeam,price:-125,sourceUpdatedAt:new Date(now-60_000).toISOString(),books:[{book:"FixtureBook",price:-125}]},
    {name:g.awayTeam,price:105,sourceUpdatedAt:new Date(now-60_000).toISOString(),books:[{book:"FixtureBook",price:105}]}
  ]}]}));
  for(const g of input.games) input.matchups[g.name]={home:null,away:null,homePace:null,awayPace:null,homeStreak:null,awayStreak:null,homeSeason:null,awaySeason:null,homeRest:null,awayRest:null,h2h:null,lastMeeting:null,mlLean:null,homeVenueForm:{games:8,record:"6-2"},awayVenueForm:{games:8,record:"2-6"}};
  const reports:unknown[]=[];
  const risk=new Set<string>();
  // First candidate in each of three events has a real fixture usage decline.
  // Their market-specific hit histories remain identical to other candidates.
  for(let i=0;i<3;i++){
    const row=input.props.find(p=>p.eventId==="provider-"+i)!;
    risk.add(row.athleteId!);
    const g=input.games[i]!;
    const event=aiResearchEventForGame({...g,homeTeam:g.homeTeam!,awayTeam:g.awayTeam!,homeTeamId:g.homeTeamId!,awayTeamId:g.awayTeamId!})!;
    const hist=input.history[row.player+"#"+row.athleteId]!;
    hist.recent=hist.recent!.map((r,k)=>({...r,stats:{...r.stats,
       ...(row.sport==="nba"?{MIN:k<2?"18:00":"33:30"}:row.sport==="nfl"?{receivingTargets:k<2?4:9}:{TOI:k<2?"12:00":"20:00"})
    }}));
    const domain=row.sport==="nba"?"nba.com":row.sport==="nfl"?"nfl.com":"nhl.com";
    reports.push({status:"available",context:{schema:1,event,model:"gpt-6.3-astra",researchedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*60_000).toISOString(),
      notes:[{category:"role",text:"Fixture usage declined.",signal:{kind:"declining_usage",team:g.homeTeam,player:row.player},sources:[{url:"https://"+domain+"/mock-fixture",title:"Mock official source"}]}]}});
  }
  return {input,reports,risk};
}
const selection=(r:ReturnType<typeof selectResearchTicket>)=>r.picks.map(p=>JSON.stringify([p.eventId,p.athleteId,p.market,p.pick,p.odds]));
test("10-leg A/B: corroborated usage risk changes rankings without changing eligibility or fill",()=>{
  const {input,reports,risk}=mixedFixture();
  const before=selectResearchTicket(input);
  const after=selectResearchTicket({...input,aiResearchContexts:reports});
  const beforeRisk=before.picks.filter(p=>risk.has(p.athleteId!)).length;
  const afterRisk=after.picks.filter(p=>risk.has(p.athleteId!)).length;
  const changed=selection(before).filter(p=>!selection(after).includes(p)).length;
  assert.equal(before.picks.length,10);assert.equal(after.picks.length,10);
  assert.ok(beforeRisk>0);assert.ok(afterRisk<beforeRisk);
  assert.ok(changed>0);assert.ok(after.aiResearchRanking.adjustedCandidates>0);
  assert.equal(after.aiResearchRanking.matchingReports,3);
  assert.equal(after.aiResearchRanking.riskPlayers,3);
  assert.equal(new Set(after.picks.filter(p=>p.isProp).map(p=>p.athleteId)).size,after.picks.filter(p=>p.isProp).length);
  assert.ok(after.picks.every(p=>p.finalAiScore===undefined));
  console.log("TEN_LEG_AB",JSON.stringify({candidateRows:input.props.length+input.oddsGames.length*2,slateGames:input.games.length,requested:10,before:before.picks.length,after:after.picks.length,propsBefore:before.picks.filter(p=>p.isProp).length,propsAfter:after.picks.filter(p=>p.isProp).length,moneylinesBefore:before.picks.filter(p=>!p.isProp).length,moneylinesAfter:after.picks.filter(p=>!p.isProp).length,changed,beforeRisk,afterRisk,summary:after.aiResearchRanking}));
});
test("wrong-event, stale, uncited, ESPN-only, contradictory and uncorroborated reports leave exact selection unchanged",()=>{
  const {input,reports}=mixedFixture();
  const baseline=selection(selectResearchTicket(input));
  const report=structuredClone(reports[0]) as any;
  for(const mutate of [
    (r:any)=>{r.context.event.eventId="999";},
    (r:any)=>{r.context.expiresAt=new Date(now-1).toISOString();},
    (r:any)=>{r.context.notes[0].sources=[];},
    (r:any)=>{r.context.notes[0].sources=[{url:"https://espn.com/fixture",title:"Fixture"}];},
    (r:any)=>{r.context.notes[0].signal.player="Wrong Person";},
    (r:any)=>{r.context.notes[0].signal.kind="increasing_usage";},
    (r:any)=>{r.context.notes.push({...r.context.notes[0],signal:{...r.context.notes[0].signal,kind:"increasing_usage"}});},
    (r:any)=>{r.context.notes[0].signal=undefined;},
  ]){
    const r=structuredClone(report);mutate(r);
    const result=selectResearchTicket({...input,aiResearchContexts:[r]});
    assert.deepEqual(selection(result),baseline);assert.equal(result.aiResearchRanking.adjustedCandidates,0);
  }
  assert.deepEqual(selection(selectResearchTicket({...input,aiResearchContexts:[report,report]})),baseline);
});
test("fresh exact-ID questionable designation corroborates caution; stale/missing status never does",()=>{
  const {input,reports}=mixedFixture();
  const report=structuredClone(reports[0]) as any;
  const row=input.props[0]!;
  report.context.notes[0].category="availability";
  report.context.notes[0].signal.kind="questionable";
  const bindings=researchEventBindings(input.oddsGames,input.games,now);
  const bound=verifiedResearchPropBinding(row,bindings)!;
  const ranker=createAiResearchRanker({rawContexts:[report],bindings,props:input.props,now});
  const injury={player:row.player,athleteId:row.athleteId,reportedAt:new Date(now-60_000).toISOString(),position:"G",status:"Questionable",description:"Fixture"};
  assert.equal(ranker.adjust(row,bound,[],injury,row.marketKey!,new Set()).penalty,4);
  for(const bad of [null,{...injury,athleteId:"999"},{...injury,reportedAt:new Date(now-2*86400_000).toISOString()},{...injury,status:"Available"}])
    assert.equal(ranker.adjust(row,bound,[],bad,row.marketKey!,new Set()).penalty,0);
});
test("usage and availability signals do not stack beyond fixed risk cap; no fabricated missing usage",()=>{
  const {input,reports}=mixedFixture();
  const row=input.props[0]!,report=structuredClone(reports[0]) as any;
  report.context.notes.push({...report.context.notes[0],category:"availability",signal:{...report.context.notes[0].signal,kind:"questionable"}});
  const bindings=researchEventBindings(input.oddsGames,input.games,now),bound=verifiedResearchPropBinding(row,bindings)!;
  const form=input.history[row.player+"#"+row.athleteId]!.recent!.map((r,i)=>({at:Date.parse(r.date!),minutes:i<2?18:33.5,stats:r.stats!}));
  const injury={player:row.player,athleteId:row.athleteId,reportedAt:new Date(now-60_000).toISOString(),position:"G",status:"Questionable",description:"Fixture"};
  const ranker=createAiResearchRanker({rawContexts:[report],bindings,props:input.props,now});
  assert.equal(ranker.adjust(row,bound,form,injury,row.marketKey!,new Set()).penalty,MAX_AI_RESEARCH_RANK_PENALTY);
  assert.equal(ranker.adjust(row,bound,form.slice(0,4),null,row.marketKey!,new Set()).penalty,0);
  assert.equal(ranker.adjust(row,bound,form,null,row.marketKey!,new Set(["MIN"])).penalty,0);
});
test("AI research cannot seat candidates missing five-game evidence or confirmed out; thin slate stays short",()=>{
  const {input,reports}=mixedFixture();
  const row=input.props[0]!;
  const thin={...input,props:[row],history:{},moneylines:false,requireMix:false,aiResearchContexts:reports};
  assert.equal(selectResearchTicket(thin).picks.length,0);
  const result=selectResearchTicket({...thin,history:input.history,injuries:{nba:[{team:input.games[0]!.homeTeam!,teamAbbr:input.games[0]!.homeAbbr!,entries:[{player:row.player,athleteId:row.athleteId,status:"Out",description:"Fixture",position:"G"}]}]}});
  assert.equal(result.picks.length,0);
  assert.equal(selectResearchTicket({...fixture(["nba"],10,2),aiResearchContexts:reports}).picks.length,2);
});
test("duplicate exact names are ambiguous; cache read event list is capped at 24",()=>{
  const {input,reports}=mixedFixture();
  const row=input.props[0]!,bindings=researchEventBindings(input.oddsGames,input.games,now);
  const bound=verifiedResearchPropBinding(row,bindings)!;
  const ranker=createAiResearchRanker({rawContexts:reports,bindings,props:[...input.props,{...row,athleteId:"999999"}],now});
  const form=input.history[row.player+"#"+row.athleteId]!.recent!.map((r,i)=>({at:Date.parse(r.date!),minutes:i<2?18:33.5,stats:r.stats!}));
  assert.equal(ranker.adjust(row,bound,form,null,row.marketKey!,new Set()).penalty,0);
  const big=fixture(Array(30).fill("nba"),10,1);
  assert.equal(aiResearchRankingEvents(researchEventBindings(big.oddsGames,big.games,now),big.props).length,24);
});

test("increasing observed usage cautions unders only; stale usage cannot rank",()=>{
  const {input,reports}=mixedFixture();
  const row=input.props.find(p=>p.eventId==="provider-0"&&p.side==="Under")!;
  const report=structuredClone(reports[0]) as any;
  report.context.notes[0].signal.kind="increasing_usage";
  const bindings=researchEventBindings(input.oddsGames,input.games,now),bound=verifiedResearchPropBinding(row,bindings)!;
  const form=input.history[row.player+"#"+row.athleteId]!.recent!.map((r,i)=>({at:Date.parse(r.date!),minutes:i<2?35:20,stats:r.stats!}));
  const ranker=createAiResearchRanker({rawContexts:[report],bindings,props:input.props,now});
  assert.equal(ranker.adjust(row,bound,form,null,row.marketKey!,new Set()).penalty,6);
  assert.equal(ranker.adjust({...row,side:"Over"},bound,form,null,row.marketKey!,new Set()).penalty,0);
  assert.equal(ranker.adjust(row,bound,form.map(r=>({...r,at:r.at-40*86400_000})),null,row.marketKey!,new Set()).penalty,0);
});
