import { cachedJson } from './sports.js';
import { cacheGet } from './store.js';
import { loadSchoolEvidence, type SchoolEvidence } from './coachNcaabSchoolEvidence.js';
import { SCHOOL_SOURCES, SCHOOL_SEASON_YEAR } from './coachNcaabSchoolSources.js';
import type { MarketAllowanceRow } from './opponentMarketAllowance.js';
import type { PositionAllowance } from './positionAllowance.js';

const key=(teamId:string)=>`coach-ncaab-school-evidence:${SCHOOL_SEASON_YEAR}:${teamId}:v1`;
const active=(teamId:string,now=Date.now())=>Object.hasOwn(SCHOOL_SOURCES,teamId)&&new Date(now).getUTCFullYear()+(new Date(now).getUTCMonth()>=6?1:0)===SCHOOL_SEASON_YEAR;
const positionGames=(p:PositionAllowance|null)=>Math.max(0,...(p?.thresholds??[]).map(r=>new Set(r.games.filter(g=>g.values.length>0).map(g=>g.eventId)).size),...(p?.rows??[]).map(r=>r.games));
export type SchoolMergePack = {rows:MarketAllowanceRow[];positionAllowances:PositionAllowance|null;officialBoxGames?:number;officialPositionGames?:number};
export function mergeSchoolEvidence<T extends SchoolMergePack>(base:T,school:SchoolEvidence|null|undefined):T{
 if(school===null)return {...base,officialBoxGames:0,officialPositionGames:0};
 if(!school||school.seasonYear!==SCHOOL_SEASON_YEAR)return base;
 // Never join games across providers: a school ID and an ESPN event ID could be
 // the same contest. Retain ESPN position rows if already ready. Otherwise only
 // promote a complete, independently verified five-game school cohort.
 const useRows=school.rows.length>0&&(base.rows.length===0||Math.max(...base.rows.map(r=>r.sampleSize))<Math.max(...school.rows.map(r=>r.sampleSize)));
 const usePosition=positionGames(base.positionAllowances)<5&&positionGames(school.positionAllowances)>=5;
 return {...base,rows:useRows?school.rows:base.rows,positionAllowances:usePosition?school.positionAllowances:base.positionAllowances,
  officialBoxGames:school.officialBoxGames,officialPositionGames:school.officialPositionGames};
}
export async function peekSchoolEvidence(teamId:string):Promise<SchoolEvidence|null|undefined>{
 return active(teamId)?cacheGet<SchoolEvidence|null>(key(teamId)).catch(()=>undefined):undefined;
}
/** Only the scheduled warmer calls this export. User requests are cache-only.
 * Hardened network reader: no redirects, no arbitrary caller URLs, maximum body
 * and timeout, and only parsed small evidence packs written to shared storage. */
const APPROVED_HOSTS=new Set(Object.values(SCHOOL_SOURCES).flatMap(s=>[new URL(s.scheduleUrl).hostname,...Object.values(s.opponents)]).map(h=>h.replace(/^www\./,'')));
let activeReads=0;
const queuedReads:Array<()=>void>=[];
async function boundedSchoolRead(url:string,deadline:number):Promise<string>{
 if(activeReads>=4)await new Promise<void>(resolve=>queuedReads.push(resolve));
 else activeReads++;
 try{if(Date.now()>=deadline)throw Error('School evidence deadline reached');return await readSchoolPage(url);}
 finally{const next=queuedReads.shift();if(next)next();else activeReads--;}
}
export async function readSchoolPage(url:string):Promise<string>{
 const u=new URL(url);if(!APPROVED_HOSTS.has(u.hostname.replace(/^www\./,""))||u.protocol!=='https:'||u.username||u.password||u.port)throw Error('Unapproved school URL');
 const opts:RequestInit={signal:AbortSignal.timeout(7000),redirect:'manual',headers:{'user-agent':'StadiumEdge evidence research/1.0'}};
 let response=await fetch(u.href,opts);
 if([301,302,303,307,308].includes(response.status)){
   const target=new URL(response.headers.get('location')??'',u);
   const same=(x:URL)=>x.hostname.replace(/^www\./,'');
   if(target.protocol!=='https:'||target.username||target.password||target.port||same(target)!==same(u)||target.search||target.hash||
       !(target.pathname.replace(/\/$/,'')===u.pathname.replace(/\/$/,'') ||
        /^\/sports\/(?:mens-basketball|mbball)\/roster(?:\/2026-(?:27|2027))?\/?$/.test(u.pathname)&&/^\/sports\/(?:mens-basketball|mbball)\/roster(?:\/2026-(?:27|2027))?\/?$/.test(target.pathname)))throw Error('Unapproved school redirect');
   await response.body?.cancel(); response=await fetch(target.href,opts);
 }
 if(!response.ok||!response.headers.get('content-type')?.includes('text/html')||!response.body)throw Error('School page unavailable');
 const limit=2_500_000;if(Number(response.headers.get('content-length'))>limit)throw Error('School page exceeds limit');
 const reader=response.body.getReader();let total=0;const decoder=new TextDecoder();let body='';
 try{for(;;){const result=await reader.read();if(result.done)break;total+=result.value.byteLength;if(total>limit){await reader.cancel();throw Error('School page exceeds limit');}body+=decoder.decode(result.value,{stream:true});}return body+decoder.decode();}finally{reader.releaseLock();}
}
export async function warmSchoolEvidence(teamId:string,now=Date.now()):Promise<SchoolEvidence|null|undefined>{
 if(!active(teamId,now))return undefined;
 return cachedJson<SchoolEvidence|null>(key(teamId),pack=>pack&&positionGames(pack.positionAllowances)>=5?6*3600_000:60*60_000,
  ()=>{const deadline=Date.now()+120_000;return loadSchoolEvidence(teamId,now,url=>boundedSchoolRead(url,deadline)).catch(()=>null);}).catch(()=>undefined);
}
