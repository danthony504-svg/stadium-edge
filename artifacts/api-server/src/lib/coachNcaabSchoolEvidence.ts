import { load, type CheerioAPI } from 'cheerio';
import { SCHOOL_SEASON_YEAR, SCHOOL_SOURCES, type SchoolSource } from './coachNcaabSchoolSources.js';
import { aggregateOpponentMarkets, type MarketAllowanceBox, type MarketAllowanceRow } from './opponentMarketAllowance.js';
import { buildCoachPositionEvidence } from './coachPositionEvidence.js';
import { resolveBasketballPosition, type AllowanceBox, type PositionAllowance } from './positionAllowance.js';

type Box = MarketAllowanceBox & AllowanceBox;
type Game = { schoolTitle:string; boxUrl:string; opponent:string; host?:string; date:string; ownScore:number; otherScore:number };
type RosterPlayer = {name:string;jersey:string;position:string|null};
type SchoolBox = {box:Box; boxUrl:string; rosterUrl?:string; positionVerified:boolean};
export type SchoolEvidence = {rows:MarketAllowanceRow[];positionAllowances:PositionAllowance|null;officialBoxGames:number;officialPositionGames:number;sourceUrls:string[];seasonYear:number};
export const SCHOOL_EVIDENCE_LABEL = 'Official school athletics completed box scores; same-season opposing roster positions (exact name and jersey)';
const clean=(s:string)=>s.replace(/\s+/g,' ').trim();
const title=($:CheerioAPI)=>clean($('title').first().text());
const normName=(s:string)=>clean(s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/['’.-]/g,'').replace(/[^a-z0-9 ]/g,' '));
const nameKeys=(s:string)=>[normName(s),...(s.includes(',')?[normName(s.split(',').map(x=>x.trim()).reverse().join(' '))]:[])];
const jersey=(s:string)=>/^\d{1,2}$/.test(s.trim())?String(Number(s)):null;
const int=(s:string)=>/^\d+$/.test(s)&&Number.isSafeInteger(+s)?+s:null;
const isYear=(s:string)=>/\b2026\s*[-–]\s*(?:2027|27)\b|\b26-27 Season\b/i.test(s);
const safeHost=(u:URL)=>u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.hostname.includes('.')&&!/^\d+\./.test(u.hostname);
const pastDate=(value:string,now:number)=> {const m=value.match(/\b([A-Z][a-z]+) (\d{1,2}), (2026|2027)\b/); if(!m)return null;
  const n=Date.parse(m[0]+' 00:00:00 UTC');return Number.isFinite(n)&&new Date(n).getUTCDate()===Number(m[2])&&n>=Date.UTC(2026,6,1)&&n<Date.UTC(2027,6,1)&&n<Date.parse(new Date(now).toISOString().slice(0,10)) ?new Date(n).toISOString():null;};
export function schoolSchedule(html:string,source:SchoolSource,now:number):Game[]{
 const $=load(html);if(title($)!==source.title||!isYear(title($)))return [];
 const origin=new URL(source.scheduleUrl), byId=new Map<string,Game>(), conflicts=new Set<string>();
 $('.sidearm-schedule-game.sidearm-schedule-game-completed').each((_i,el)=>{
  const g=$(el), all=clean(g.text());if(/\b(exhibition|scrimmage|cancell?ed|forfeit|postponed)\b/i.test(all))return;
  const results=[...new Set(g.find('.sidearm-schedule-game-result').toArray().map(x=>clean($(x).text())))];if(results.length!==1)return;
  const result=results[0]!.match(/^([WL]),?\s+(\d+)-(\d+)(?:\s+\(.*\))?$/);
  if(!result||+result[2]===+result[3]||(result[1]==='W')!== (+result[2]>+result[3]))return;
  const links=g.find('a[href*="/boxscore/"]').toArray();if(!links.length)return;
  const names=g.find('.sidearm-schedule-game-opponent-name');const distinctNames=[...new Set(names.toArray().map(x=>clean($(x).text())))];if(distinctNames.length!==1)return;
  const opponent=distinctNames[0]!;const boxPaths=[...new Set(links.map(a=>$(a).attr('href')))];if(boxPaths.length!==1||!boxPaths[0])return;
  let boxUrl:URL;try{boxUrl=new URL(boxPaths[0],origin);decodeURIComponent(boxUrl.pathname);}catch{return;}const prefix=source.sportPath+'/stats/'+source.seasonPath+'/';
  if(!safeHost(boxUrl)||boxUrl.origin!==origin.origin||!decodeURIComponent(boxUrl.pathname).startsWith(prefix)||!/^\d+$/.test(boxUrl.pathname.split('/').at(-1)??'')||boxUrl.search||boxUrl.hash)return;
  const date=pastDate($(links[0]!).attr('aria-label')??'',now);if(!date)return;
  const raw=names.find('a').first().attr('href');let host:string|undefined;
  if(raw&&Object.hasOwn(source.opponents,opponent)){try{const u=new URL(raw);if(['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&!u.port&&u.hostname===source.opponents[opponent])host=u.hostname;}catch{}}
  const item={schoolTitle:source.title.split(" - ").at(-1)!,boxUrl:boxUrl.href,opponent,host,date,ownScore:+result[2],otherScore:+result[3]};
  const old=byId.get(boxUrl.href);if(old&&JSON.stringify(old)!==JSON.stringify(item))conflicts.add(boxUrl.href);else byId.set(boxUrl.href,item);
 });
 // Conflicting event IDs never contribute; same-day games on the same school board
 // are ambiguous without verified start times and are excluded (rather than counted twice).
 const games=[...byId.values()].filter(g=>!conflicts.has(g.boxUrl));const dates=new Map<string,number>();
 for(const g of games)dates.set(g.date,(dates.get(g.date)??0)+1);
 return games.filter(g=>dates.get(g.date)===1).sort((a,b)=>b.date.localeCompare(a.date));
}
export function schoolRoster(html:string):RosterPlayer[]{
 const $=load(html);if(!isYear(title($))||!/Men.s Basketball Roster/i.test(title($))||/Women.s/i.test(title($)))return [];
 const out:RosterPlayer[]=[];
 $('.sidearm-roster-player').each((_i,row)=>{
  const r=$(row), name=clean(r.find('.sidearm-roster-player-name h3 a').text());
  const j=jersey(clean(r.find('.sidearm-roster-player-jersey-number').text()));
  const roles=r.find('.sidearm-roster-player-position-long-short').toArray().map(p=>clean($(p).text())).filter(Boolean);
  if(!name||j===null)return;
  // Mixed-family/ambiguous roles never become a precise position. Only explicit
  // single roles accepted by the existing basketball resolver are admissible.
  const position=roles.some(p=>/[\/,&-]/.test(p))?null:resolveBasketballPosition(...roles.map(p=>({abbreviation:p})));
  out.push({name,jersey:j,position});
 });
 return out;
}
function matchesRoster(roster:RosterPlayer[],name:string,j:string):string|null{
 const keys=nameKeys(name);const matching=roster.filter(a=>a.jersey===j&&nameKeys(a.name).some(k=>keys.includes(k)));
 // A repeated jersey (even with a different name) is not a verified historical role.
 return matching.length===1&&roster.filter(a=>a.jersey===j).length===1?matching[0]!.position:null;
}
const fields=['MIN','FG','3PT','FT','REB','A','TO','BLK','STL','PTS'] as const;
const labels=['MIN','3PT','REB','AST','TO','BLK','STL','PTS'];
const pair=(s:string)=>{const m=s.match(/^(\d+)-(\d+)$/);return m&&+m[1]<=+m[2]?[+m[1],+m[2]]:null;};
export function schoolBox(html:string,game:Game,teamId:string,roster:RosterPlayer[]=[],rosterUrl?:string):SchoolBox|null{
 const $=load(html);
 const d=new Date(game.date);const expected=`${d.getUTCMonth()+1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
 const dateMatch=title($).match(/\bon (\d{1,2}\/\d{1,2}\/\d{4})\b/);
 const schoolTitle=title($).split(' - ').at(-1);
 if(!dateMatch||dateMatch[1]!==expected||!/Men.s Basketball.*Box Score/i.test(title($))||schoolTitle!==game.schoolTitle)return null;
 const tables=$('#box-score table.overall-stats.full').toArray().filter(t=>$(t).find('caption').length===1&&$(t).find('thead th').toArray().some(th=>clean($(th).text())==='Player'));
 if(tables.length!==2)return null;
 const scores=tables.map(t=>clean($(t).find('caption').text()).match(/\s(\d+)$/)?.[1]);
 if(new Set(scores).size!==2||!scores.includes(String(game.ownScore))||!scores.includes(String(game.otherScore)))return null;
 const other=$(tables[scores.indexOf(String(game.otherScore))]!);
 const totals=other.find('tr').toArray().filter(tr=>$(tr).children('td').toArray().some(td=>clean($(td).text())==='Totals'));
 if(totals.length!==1)return null;
 const value=(tr:typeof totals[number],key:string)=>{const cells=$(tr).children('td').filter((_i,td)=>$(td).attr('data-label')===key);return cells.length===1?clean(cells.text()):'';};
 const total=Object.fromEntries(fields.map(k=>[k,value(totals[0]!,k)]));
 const pts=int(total.PTS??''), mins=int(total.MIN??''), fg=pair(total.FG??''), threes=pair(total['3PT']??''),ft=pair(total.FT??'');
 if(pts!==game.otherScore||mins===null||mins<185||mins>350||!fg||!threes||!ft||threes[0]>fg[0]||2*fg[0]+threes[0]+ft[0]!==pts)return null;
 const statsMap={REB:'totalRebounds',A:'assists',TO:'turnovers',BLK:'blocks',STL:'steals'} as const;
 const statistics=[{name:'points',value:pts},{name:'threePointFieldGoalsMade',value:threes[0]}];
 for(const [k,name] of Object.entries(statsMap)){const n=int(total[k]??'');if(n===null)return null;statistics.push({name,value:n});}
 const opponentId='official-opponent:'+new URL(game.boxUrl).hostname+':'+game.boxUrl.split('/').at(-1);
 const eventId='official-ncaab:'+new URL(game.boxUrl).hostname+':'+game.boxUrl.split('/').at(-1);
 const athletes:NonNullable<NonNullable<NonNullable<AllowanceBox['boxscore']>['players']>[number]['statistics']>[number]['athletes']= [];
 let valid=true,points=0,minutes=0,threeMade=0,teamRows=0;const used=new Set<string>();
 const sums:Record<string,number>={REB:0,A:0,TO:0,BLK:0,STL:0};
 for(const tr of other.find('tbody tr').toArray()){
  const cells=$(tr).children('td');if(cells.length===0||tr===totals[0])continue;
  const player=cells.eq(1).clone();player.find('.mobile-jersey-number').remove();const name=clean(player.text());
  if(/^Totals$/i.test(name))continue;
  if(/^TEAM$/i.test(name)){
   if(++teamRows>1||clean(cells.eq(0).text())!=='TM'||['PTS','MIN','A','BLK','STL'].some(k=>int(value(tr,k))!==0)){valid=false;break;}
   for(const k of ['REB','TO']){const n=int(value(tr,k));if(n===null){valid=false;break;}sums[k]+=n;}continue;
  }
  const j=jersey(clean(cells.eq(0).text()));
  const m=int(value(tr,'MIN'));if(m===null||j===null||!name){valid=false;break;}
  const playerValues=Object.fromEntries(fields.map(k=>[k,value(tr,k)]));const score=int(playerValues.PTS??'');
  if(score===null){valid=false;break;}
  if(!m){if(score!==0||['REB','A','TO','BLK','STL'].some(k=>int(playerValues[k]??'')!==0))valid=false;continue;}
  const ownFg=pair(playerValues.FG??''),ownThree=pair(playerValues['3PT']??''),ownFt=pair(playerValues.FT??'');
  if(!ownFg||!ownThree||!ownFt||ownThree[0]>ownFg[0]||ownFg[0]*2+ownThree[0]+ownFt[0]!==score||['REB','A','TO','BLK','STL'].some(k=>int(playerValues[k]??'')===null)){valid=false;break;}
  const pos=matchesRoster(roster,name,j);
  if(!pos||used.has(j)){valid=false;break;}used.add(j);points+=score;minutes+=m;threeMade+=ownThree[0];for(const k of ['REB','A','TO','BLK','STL'])sums[k]+=Number(playerValues[k]);
  athletes.push({athlete:{id:opponentId+':'+j,displayName:name,position:{abbreviation:pos}},stats:[String(m),playerValues['3PT']!,playerValues.REB!,playerValues.A!,playerValues.TO!,playerValues.BLK!,playerValues.STL!,String(score)]});
 }
 // A complete team box can support team-level rows when even one active player's roster position is missing.
 const positionVerified=valid&&athletes.length>=5&&points===pts&&threeMade===threes[0]&&
   Object.keys(sums).every(k=>sums[k]===int(total[k]??''))&&Math.abs(minutes-mins)<=Math.max(1,athletes.length/2)&&!!rosterUrl;
 const box:Box={header:{id:eventId,competitions:[{date:game.date,status:{type:{completed:true}},competitors:[{team:{id:teamId},score:game.ownScore},{team:{id:opponentId},score:game.otherScore}]}]},
   boxscore:{teams:[{team:{id:opponentId},statistics}],players:positionVerified?[{team:{id:opponentId},statistics:[{labels,athletes}]}]:[]}};
 return {box,boxUrl:game.boxUrl,...(positionVerified?{rosterUrl}:{}),positionVerified};
}

export type SchoolRead = (url:string)=>Promise<string>;
/** Fixed host/path requests, at most four roster URL attempts per game. No URL supplied by app callers. */
export async function loadSchoolEvidence(teamId:string,now:number,read:SchoolRead):Promise<SchoolEvidence|null>{
 const source=Object.hasOwn(SCHOOL_SOURCES,teamId)?SCHOOL_SOURCES[teamId]:undefined;if(!source||new Date(now).getUTCFullYear()+(new Date(now).getUTCMonth()>=6?1:0)!==SCHOOL_SEASON_YEAR)return null;
 const games=schoolSchedule(await read(source.scheduleUrl),source,now).slice(0,12);
 const boxes:SchoolBox[]=[];
 const rosters=new Map<string,Promise<{players:RosterPlayer[];url?:string}>>();
 const rosterFor=(host:string)=>{let work=rosters.get(host);if(!work){work=(async()=>{
  for(const path of ['/sports/mens-basketball/roster','/sports/mens-basketball/roster/2026-27','/sports/mbball/roster','/sports/mbkb/2026-27/roster']){
   const url='https://'+host+path;try{const players=schoolRoster(await read(url));if(players.length>=5)return {players,url};}catch{}
  }return {players:[]};})();rosters.set(host,work);}return work;};
 for(let i=0;i<games.length;i+=2){
  const b=await Promise.all(games.slice(i,i+2).map(async g=>{try{
   const html=await read(g.boxUrl);const general=schoolBox(html,g,teamId);if(!general||!g.host)return general;
   const roster=await rosterFor(g.host);return schoolBox(html,g,teamId,roster.players,roster.url)??general;
  }catch{return null;}}));
  boxes.push(...b.filter((x):x is SchoolBox=>!!x));
  // Do not fetch older games once both the recent-eight team sample and an
  // independently verified five-game position cohort have been recovered.
  if(boxes.length>=8){
   const positions=boxes.filter(b=>b.positionVerified).slice(0,8);
   if(positions.length>=5&&buildCoachPositionEvidence('ncaab',teamId,positions.map(b=>b.box),now)?.thresholds?.some(r=>r.games.filter(g=>g.values.length>0).length>=5))break;
  }
 }
 const recent=boxes.slice(0,8), positionBoxes=boxes.filter(b=>b.positionVerified).slice(0,8);
 const rows=aggregateOpponentMarkets('ncaab',teamId,recent.map(b=>b.box),now).map(r=>({...r,source:'Official school athletics completed team box scores; full game'}));
 const p=buildCoachPositionEvidence('ncaab',teamId,positionBoxes.map(b=>b.box),now);
 const positionAllowances=p?{...p,source:SCHOOL_EVIDENCE_LABEL}:null;
 return {rows,positionAllowances,officialBoxGames:recent.length,officialPositionGames:positionBoxes.length,sourceUrls:[...new Set(boxes.flatMap(b=>[b.boxUrl,...(b.rosterUrl?[b.rosterUrl]:[])]))],seasonYear:SCHOOL_SEASON_YEAR};
}
