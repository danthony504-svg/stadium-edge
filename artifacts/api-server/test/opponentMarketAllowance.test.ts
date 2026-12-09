import test from 'node:test';import assert from 'node:assert/strict';
import {aggregateOpponentMarkets,opponentMarketRules,type MarketAllowanceBox} from '../src/lib/opponentMarketAllowance.ts';
const box=(id:string):MarketAllowanceBox=>({header:{id,competitions:[{date:`2026-10-${20+Number(id)}T00:00Z`,status:{type:{completed:true}},competitors:[{team:{id:'D'},score:'100'},{team:{id:'O'},score:'110'}]}]},boxscore:{teams:[{team:{id:'D'},statistics:[{name:'strikeouts',value:8},{name:'hits',value:4},{name:'sacks',value:3},{name:'interceptions',value:1}]},{team:{id:'O'},statistics:[{name:'totalRebounds',value:40},{name:'assists',value:25},{name:'rushingYards',value:100},{name:'rushingAttempts',value:20},{name:'passingYards',value:250},{name:'passingAttempts',value:30},{name:'completions',value:20},{name:'receptions',value:20},{name:'receivingYards',value:250},{name:'hits',value:12},{name:'shotsTotal',value:24},{name:'totalShots',value:10},{name:'shotsOnTarget',value:4}]}]}});
test('basketball stats and composites use opponent production; dated final score is explicit points',()=>{for(const sport of ['nba','wnba','ncaab']){const r=aggregateOpponentMarkets(sport,'D',['1','2','3'].map(box));assert.equal(r.find(v=>v.market==='player_points')?.perGame,110);assert.equal(r.find(v=>v.market==='player_points_rebounds_assists')?.perGame,175);}});
test('football, hockey, baseball and soccer use exact fields and offense/defense direction',()=>{const boxes=['1','2','3'].map(box);for(const b of boxes)b.boxscore!.players=[{team:{id:'D'},statistics:[{labels:['AB','H','K','BB'],totals:['30','4','8','2']}]},{team:{id:'O'},statistics:[{labels:['AB','H','K','BB'],totals:['30','12','5','3']}]}];for(const sport of ['nfl','ncaaf']){const r=aggregateOpponentMarkets(sport,'D',boxes);assert.equal(r.find(v=>v.market==='player_rush_yds')?.perGame,100);assert.equal(r.find(v=>v.market==='player_sacks')?.perGame,3);}assert.equal(aggregateOpponentMarkets('nhl','D',boxes).find(v=>v.market==='player_shots_on_goal')?.perGame,24);const mlb=aggregateOpponentMarkets('mlb','D',boxes);assert.equal(mlb.find(v=>v.market==='pitcher_strikeouts')?.perGame,8);assert.equal(mlb.find(v=>v.market==='pitcher_strikeouts')?.scope,'team_offensive_exposure');assert.equal(mlb.find(v=>v.market==='batter_hits')?.perGame,12);assert.equal(aggregateOpponentMarkets('soccer','D',boxes).find(v=>v.market==='player_shots_on_target')?.perGame,4);});
test('thin, missing, duplicate, future, wrong-team and ambiguous fields withhold; unknown sports invent no rule',()=>{const b=['1','2','3'].map(box);assert.deepEqual(aggregateOpponentMarkets('nba','X',b),[]);assert.deepEqual(aggregateOpponentMarkets('nba','D',[b[0]!,b[0]!,b[1]!]),[]);assert.deepEqual(aggregateOpponentMarkets('nba','D',b,Date.parse('2026-10-22')),[]);for(const x of b)x.boxscore!.teams![1]!.statistics!.push({name:'netPassingYards',value:200});assert.ok(!aggregateOpponentMarkets('nfl','D',b).some(v=>v.market==='player_pass_yds'));for(const sport of ['tennis','ufc','unknown'])assert.deepEqual(opponentMarketRules(sport),[]);});

test('provider made/attempted pairs retain exact units',()=>{const b=['1','2','3'].map(box);for(const x of b)x.boxscore!.teams![1]!.statistics!.push({name:'threePointFieldGoalsMade-threePointFieldGoalsAttempted',displayValue:'10-30'},{name:'completionAttempts',displayValue:'20/30'});assert.equal(aggregateOpponentMarkets('nba','D',b).find(r=>r.market==='player_threes')?.perGame,10);assert.equal(aggregateOpponentMarkets('nfl','D',b).find(r=>r.market==='player_pass_completions')?.perGame,20);for(const x of b)x.boxscore!.teams![1]!.statistics!.find(s=>s.name==='threePointFieldGoalsMade-threePointFieldGoalsAttempted')!.displayValue='10-invalid';assert.ok(!aggregateOpponentMarkets('nba','D',b).some(r=>r.market==='player_threes'));});

test('threshold histories retain exactly one dated value per observed event',()=>{const r=aggregateOpponentMarkets('nfl','D',['1','2','3','3'].map(box)).find(x=>x.market==='player_pass_yds')!;assert.equal(r.games?.length,3);assert.deepEqual(r.games?.map(g=>g.eventId),['1','2','3']);assert.ok(r.games?.every(g=>g.value===250&&Number.isFinite(Date.parse(g.date))));});

test('football receiving evidence uses unique named group team totals, never passing-yard proxies',()=>{
 const boxes=[1,2,3].map(i=>({header:{id:String(i),competitions:[{date:`2026-10-0${i}T12:00:00Z`,status:{type:{completed:true}},competitors:[{team:{id:'a'}},{team:{id:'b'}}]}]},boxscore:{teams:[{team:{id:'b'},statistics:[{name:'netPassingYards',value:180}]}],players:[{team:{id:'b'},statistics:[{name:'receiving',labels:['REC','YDS'],totals:['20','240']}]}]}}));
 const rows=aggregateOpponentMarkets('nfl','a',boxes,Date.parse('2026-10-20'));
 assert.equal(rows.find(r=>r.market==='player_receptions')?.perGame,20);
 assert.equal(rows.find(r=>r.market==='player_reception_yds')?.perGame,240);
 const ambiguous=boxes.map(b=>({...b,boxscore:{...b.boxscore,players:[...b.boxscore.players,...b.boxscore.players]}}));
 assert.equal(aggregateOpponentMarkets('nfl','a',ambiguous,Date.parse('2026-10-20')).some(r=>r.market==='player_receptions'),false);
});

test('nhl assists and points come from complete skater rows only', () => {
  const skater = (team: string, g: string[], a: string[]) => ({ team: { id: team }, statistics: [
    { name: 'forwards', labels: ['G', 'A'], athletes: g.slice(0, 2).map((x, i) => ({ stats: [x, a[i]!] })) },
    { name: 'defenses', labels: ['G', 'A'], athletes: g.slice(2).map((x, i) => ({ stats: [x, a[i + 2]!] })) },
  ] });
  const mk = (i: number, oppGoals: string, rowGoals: string[]) => ({
    header: { id: String(i), competitions: [{ date: `2026-10-0${i}T00:00Z`, status: { type: { completed: true } },
      competitors: [{ team: { id: 'D' }, score: '1' }, { team: { id: 'O' }, score: oppGoals }] }] },
    boxscore: { teams: [{ team: { id: 'O' }, statistics: [{ name: 'shotsTotal', value: 30 }] }],
      players: [skater('O', rowGoals, ['1', '1', '1', '0'])] },
  });
  const ok = [1, 2, 3].map(i => mk(i, '3', ['1', '1', '1', '0']));
  const rows = aggregateOpponentMarkets('nhl', 'D', ok, Date.parse('2026-10-20'));
  assert.equal(rows.find(r => r.market === 'player_assists')?.perGame, 3);
  assert.equal(rows.find(r => r.market === 'player_points')?.perGame, 6);
  // Goals in the rows do not match the final score: roster rows are incomplete, so withhold.
  const bad = [1, 2, 3].map(i => mk(i, '5', ['1', '1', '1', '0']));
  assert.ok(!aggregateOpponentMarkets('nhl', 'D', bad, Date.parse('2026-10-20')).some(r => r.market === 'player_assists' || r.market === 'player_points'));
});
