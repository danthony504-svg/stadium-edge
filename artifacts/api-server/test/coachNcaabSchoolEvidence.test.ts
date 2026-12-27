import test from 'node:test';
import assert from 'node:assert/strict';
import {schoolSchedule,schoolRoster,schoolBox,loadSchoolEvidence,SCHOOL_EVIDENCE_LABEL} from '../src/lib/coachNcaabSchoolEvidence.js';
import {mergeSchoolEvidence,readSchoolPage} from '../src/lib/coachNcaabSchoolCache.js';
import {SCHOOL_SOURCES} from '../src/lib/coachNcaabSchoolSources.js';
import {coachWarmPackStatus} from '../src/lib/loadOpponentMarketAllowance.js';
import {runCoachEvidenceWarmCycle} from '../src/lib/coachEvidenceWarmCycle.js';
const source=SCHOOL_SOURCES['110031']!, now=Date.parse('2026-12-27T12:00:00Z');
const opp=Object.keys(source.opponents)[0]!,host=source.opponents[opp]!;
const day=(i:number)=>December(i);
function December(i:number){return 'December '+i+', 2026';}
const boxPath=(i:number)=>source.sportPath+'/stats/'+source.seasonPath+'/rival/boxscore/'+i;
const row=(i:number,path=boxPath(i),extra='',result='W, 80-60')=>`<li class="sidearm-schedule-game sidearm-schedule-game-completed"><span class="sidearm-schedule-game-opponent-name"><a href="https://${host}">${opp}</a></span><div class="sidearm-schedule-game-result">${result}</div><a href="${path}" aria-label="Box score of Men's Basketball vs ${opp} on ${day(i)} at 7:00 PM">Box Score</a>${extra}</li>`;
const schedule=(rows:string)=>`<title>${source.title}</title><ul>${rows}</ul>`;
const roster=(position='Guard',year='2026-27')=>`<title>${year} Men's Basketball Roster - Rival</title><ul>${Array.from({length:5},(_,i)=>`<li class="sidearm-roster-player"><div class="sidearm-roster-player-name"><h3><a>First${i} Last${i}</a></h3></div><span class="sidearm-roster-player-jersey-number">${i+1}</span><span class="sidearm-roster-player-position-long-short">${position}</span></li>`).join('')}</ul>`;
const fields=['MIN','FG','3PT','FT','REB','A','TO','BLK','STL','PTS'];
const cells=(values:string[])=>values.map((v,i)=>`<td data-label="${fields[i]}">${v}</td>`).join('');
const person=(i:number)=>`<tr><td>0${i+1}</td><td><span class="mobile-jersey-number">0${i+1}</span>Last${i}, First${i}</td>${cells(['40','5-10','1-2','1-1','4','2','1','0','1','12'])}</tr>`;
const table=(score:number,players:string)=>`<table class="overall-stats full"><caption>Rival ${score}</caption><thead><tr><th>Player</th></tr></thead><tbody>${players}<tr><td></td><td>Totals</td>${cells(['200','25-50','5-10','5-5','20','10','5','0','5','60'])}</tr></tbody></table>`;
const box=(i:number,players=Array.from({length:5},(_,i)=>person(i)).join(''))=>`<title>Men's Basketball vs Rival on 12/${i}/2026 - Box Score - Benedictine University Mesa</title><section id="box-score">${table(80,'')}${table(60,players)}</section><section id="1-box">${table(30,'')}</section>`;

test('official schedule requires audited school, past completed unique dates and same-origin season box links',()=>{
 const games=schoolSchedule(schedule(row(5)+row(5)+row(6)+row(7,'https://attacker.example'+boxPath(7))+row(8,boxPath(8),'<span> Exhibition </span>')+row(28)+row(9,boxPath(9),'','L, 80-60')),source,now);
 assert.deepEqual(games.map(g=>g.date.slice(0,10)),['2026-12-06','2026-12-05']);
 assert.equal(games[0]?.host,host);
 assert.equal(schoolSchedule(schedule(row(5)).replace(source.title,'Wrong school'),source,now).length,0);
 assert.equal(schoolSchedule(schedule(row(5)).replace('https://'+host,'https://unverified.example'),source,now)[0]?.host,undefined);
});
test('full-game totals and roster matching keep broad roles broad and verify complete player boxes',()=>{
 const game=schoolSchedule(schedule(row(5)),source,now)[0]!;
 const r=schoolRoster(roster());assert.equal(r.length,5);
 const parsed=schoolBox(box(5),game,'110031',r,'https://'+host+'/sports/mens-basketball/roster')!;
 assert.ok(parsed.positionVerified);assert.equal(parsed.box.boxscore?.players?.[0]?.statistics?.[0]?.athletes?.[0]?.athlete?.position?.abbreviation,'G');
 assert.equal(schoolBox(box(5),game,'110031',r.slice(1),'https://'+host+'/roster')?.positionVerified,false);
 assert.equal(schoolBox(box(5).replace('12/5/2026','12/4/2026'),game,'110031'),null);
 assert.equal(schoolBox(box(5).replace('Benedictine University Mesa','Wrong school'),game,'110031'),null);
 assert.equal(schoolBox(box(5).replace('Rival 60','Rival 61'),game,'110031'),null);
 assert.equal(schoolBox(box(5,person(0).repeat(5)),game,'110031',r,'https://'+host+'/roster')?.positionVerified,false);
 assert.equal(schoolRoster(roster('Guard','2025-26')).length,0);
 assert.equal(schoolRoster(roster('G/F'))[0]?.position,null);
 const zeroRoster=schoolRoster(roster().replace('>1</span>','>0</span>'));
 assert.equal(schoolBox(box(5).replaceAll('01','00'),game,'110031',zeroRoster,'https://'+host+'/roster')?.positionVerified,true);
 assert.equal(schoolBox(box(5).replaceAll('01','00'),game,'110031',[...zeroRoster,{name:'Different Player',jersey:'0',position:'G'}],'https://'+host+'/roster')?.positionVerified,false);
});
test('five distinct verified official games recover the existing five-game requirement; no fake exact PG',async()=>{
 const read=async(url:string)=>url===source.scheduleUrl?schedule([5,6,7,8,9].map(i=>row(i)).join('')):url.includes('boxscore/')?box(Number(url.split('/').at(-1))):roster();
 const p=await loadSchoolEvidence('110031',now,read);assert.ok(p);assert.equal(p.officialBoxGames,5);assert.equal(p.officialPositionGames,5);
 assert.equal(p.positionAllowances?.source,SCHOOL_EVIDENCE_LABEL);assert.equal(p.rows.find(r=>r.market==='player_points')?.sampleSize,5);
 assert.ok(!p.positionAllowances?.thresholds?.some(r=>r.position==='PG'&&r.games.some(g=>g.values.length)));
 assert.equal(coachWarmPackStatus(mergeSchoolEvidence({rows:[],positionAllowances:null},p)).positionState,'settled');
 const short=await loadSchoolEvidence('110031',now,async url=>url===source.scheduleUrl?schedule([5,6,7,8].map(i=>row(i)).join('')):read(url));
 assert.equal(short?.officialPositionGames,4);
 assert.equal(coachWarmPackStatus(mergeSchoolEvidence({rows:[],positionAllowances:null},short)).positionState,'unavailable');
 // Unknown team, season and unapproved domain never trigger a source request.
 assert.equal(await loadSchoolEvidence('98',now,async()=>{throw Error('unexpected')}),null);
 assert.equal(await loadSchoolEvidence('110031',Date.parse('2027-12-27'),async()=>{throw Error('unexpected')}),null);
});
test('school and ESPN samples are never combined to fabricate five games',async()=>{
 const p=await loadSchoolEvidence('110031',now,async url=>url===source.scheduleUrl?schedule([5,6,7,8].map(i=>row(i)).join('')):url.includes('boxscore/')?box(Number(url.split('/').at(-1))):roster());
 const base={rows:[],positionAllowances:{source:'ESPN',receivedAt:new Date(now).toISOString(),rows:[],thresholds:[{position:'G',market:'player_points',games:[{eventId:'other-provider',date:'2026-12-05',values:[12]}]}]}};
 assert.equal(mergeSchoolEvidence(base,p).positionAllowances,base.positionAllowances);
});
test('network refuses cross-domain redirects and oversized pages',async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(null,{status:302,headers:{location:'https://other.example/roster'}});});
 await assert.rejects(readSchoolPage('https://'+host+'/roster'),/Unapproved school redirect/);assert.equal(calls,1);
 t.mock.restoreAll();t.mock.method(globalThis,'fetch',async()=>new Response('test',{headers:{'content-type':'text/html','content-length':'3000000'}}));
 await assert.rejects(readSchoolPage('https://'+host+'/roster'),/exceeds limit/);
});
test('warmer identifies alternate position gaps without marking full readiness',async()=>{
 const r=await runCoachEvidenceWarmCycle({games:async()=>[{startsAt:new Date(now+3600000).toISOString(),homeTeamId:'1',awayTeamId:'2'}],warm:async()=>({state:'settled',positionState:'unavailable',maxPositionGames:0,completedScheduleGames:0,scheduleSources:2,officialBoxGames:7,officialPositionGames:2})},now,['ncaab']);
 assert.ok(!('boardUnavailable' in r[0]!));
 const v=r[0] as Exclude<typeof r[number],{boardUnavailable:true}>;
 assert.equal(v.positionSettled,0);assert.equal(v.teamGaps?.[0]?.reason,'official_position_sample_below_minimum');
 assert.equal(v.teamGaps?.[0]?.officialPositionGames,2);
});

test('verified school cache is served on the real Coach path without new official reads',async t=>{
 const {cacheSet}=await import('../src/lib/store.js');
 const {peekCoachOpponentMarketAllowance,opponentMarketAllowanceWithState}=await import('../src/lib/loadOpponentMarketAllowance.js');
 const year=new Date().getUTCFullYear()+(new Date().getUTCMonth()>=6?1:0);if(year!==2027)return;
 const p=await loadSchoolEvidence('110031',now,async url=>url===source.scheduleUrl?schedule([5,6,7,8,9].map(i=>row(i)).join('')):url.includes('boxscore/')?box(Number(url.split('/').at(-1))):roster());
 assert.ok(p);
 await cacheSet('coach-ncaab-school-evidence:2027:110031:v1',p,60000);
 await cacheSet('opponent-markets:ncaab:110031:v13',{rows:[],positionAllowances:null,completedScheduleGames:0,scheduleSources:2,scheduleSeason:2027},60000);
 t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected provider request');});
 const status=await peekCoachOpponentMarketAllowance('ncaab','110031');assert.equal(status.positionState,'settled');assert.equal(status.officialPositionGames,5);
 const got=await opponentMarketAllowanceWithState('ncaab','110031',false);
 assert.equal(got.positionState,'settled');assert.equal(got.state,'settled');assert.equal(got.positionAllowances?.source,SCHOOL_EVIDENCE_LABEL);
});
