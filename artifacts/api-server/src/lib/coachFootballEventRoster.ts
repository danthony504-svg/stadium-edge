import type { AllowanceBox, HistoricalPosition } from "./positionAllowance.js";

type Read = (url:string, cacheKey:string, ttl:number)=>Promise<unknown>;
type Entry = {playerId?:number; period?:number; valid?:boolean; didNotPlay?:boolean; position?:{$ref?:string}};
const BASE="https://sports.core.api.espn.com/v2/sports/football/leagues/";
const idOk=(id:unknown):id is string=>typeof id==="string" && /^\d{1,20}$/.test(id);
/** Same-event, same-team roster only. Never query names/current player positions.
 * Resolve only position definitions actually needed by the existing stat groups. */
export async function enrichFootballEventRoster(sport:string,teamId:string,box:AllowanceBox,read:Read):Promise<AllowanceBox> {
  const league=sport==="nfl"?"nfl":sport==="ncaaf"?"college-football":null;
  const id=box.header?.id,c=box.header?.competitions?.[0],ids=c?.competitors?.map(t=>t.team?.id)??[];
  if(!league||!idOk(id)||!c?.status?.type?.completed||ids.length!==2||!ids.every(idOk)||ids[0]===ids[1]||!ids.includes(teamId))return box;
  const opp=ids.find(t=>t!==teamId)!;
  const groups=box.boxscore?.players?.filter(t=>t.team?.id===opp)??[];
  if(groups.length!==1)return box;
  const needed=new Set((groups[0]!.statistics??[]).filter(g=>["passing","rushing","receiving"].includes(g.name??""))
    .flatMap(g=>g.athletes??[]).filter(a=>!a.didNotPlay && !a.athlete?.position?.abbreviation).map(a=>a.athlete?.id).filter(idOk));
  if(!needed.size)return box;
  const base=BASE+league;
  const url=base+"/events/"+id+"/competitions/"+id+"/competitors/"+opp+"/roster";
  const payload=await read(url,"coach-event-roster:"+sport+":"+id+":"+opp+":v1",6*60*60_000) as {$ref?:string; entries?:Entry[]};
  // Validate the provider's self-ref without following arbitrary URLs.
  if (!payload?.$ref || payload.$ref.replace(/^http:/,"https:").split("?")[0]!==url || !Array.isArray(payload.entries))return box;
  const candidates=new Map<string,Set<string>>();
  const prefix=base+"/positions/";
  for (const e of payload.entries) {
    const athlete=String(e.playerId??"");
    const ref=e.position?.$ref?.replace(/^http:/,"https:").split("?")[0];
    if (!needed.has(athlete)||e.period!==0||e.valid!==true||e.didNotPlay===true||!ref?.startsWith(prefix))continue;
    const position=ref.slice(prefix.length);
    if(!idOk(position))continue;
    const set=candidates.get(athlete)??new Set<string>();set.add(position);candidates.set(athlete,set);
  }
  const positionIds=[...new Set([...candidates.values()].filter(s=>s.size===1).flatMap(s=>[...s]))];
  if(positionIds.length>16)return box; // bounded, fail closed
  const definitions=new Map<string,HistoricalPosition>();
  for(let i=0;i<positionIds.length;i+=4)await Promise.all(positionIds.slice(i,i+4).map(async pid=>{
    try{
      const p=await read(prefix+pid,"coach-position-definition:"+sport+":"+pid+":v1",7*24*60*60_000) as {id?:string;abbreviation?:string};
      if(p?.id===pid&&typeof p.abbreviation==="string"&&/^[A-Za-z]{1,5}$/.test(p.abbreviation))definitions.set(pid,{abbreviation:p.abbreviation});
    }catch{/* partial source stays missing */}
  }));
  const roster=[...candidates].flatMap(([athlete,positions])=>{
    const position=positions.size===1?definitions.get([...positions][0]!):undefined;
    return position?[{athlete:{id:athlete,position}}]:[];
  });
  if(!roster.length)return box;
  const existing=box.rosters?.filter(t=>t.team?.id===opp)??[];
  if(existing.length>1)return box;
  return {...box,rosters:[...(box.rosters??[]).filter(t=>t.team?.id!==opp),{team:{id:opp},roster:[...(existing[0]?.roster??[]),...roster]}]};
}
