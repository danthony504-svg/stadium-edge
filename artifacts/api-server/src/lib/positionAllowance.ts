/** Observed basketball production allowed, grouped by verified primary box-score position.
 * Per-36 is pooled stat / pooled minutes, not a league ranking or matchup probability.
 */
export type PositionAllowanceRow = { position: string; market: string; per36: number; games: number; appearances: number; minutes: number; firstGame: string; lastGame: string };
export type PositionAllowance = { thresholds?:import("./positionThresholdHistory.js").PositionThresholdRow[]; source: string; receivedAt: string; rows: PositionAllowanceRow[] };
export const basketballPosition = (p: unknown): string | null =>
  typeof p === "string" && /^(PG|SG|SF|PF|C)$/.test(p.toUpperCase()) ? p.toUpperCase() : null;
export type HistoricalPosition = { abbreviation?: string; name?: string; displayName?: string };
export type AllowanceBox = { rosters?: Array<{team?:{id?:string};roster?:Array<{starter?:boolean;stats?:Array<{name?:string;value?:number}>;position?:HistoricalPosition;athlete?:{id?:string;position?:HistoricalPosition}}>}>; leaders?: Array<{team?:{id?:string};leaders?:Array<{leaders?:Array<{athlete?:{id?:string;position?:HistoricalPosition}}>}>}>; header?: { id?: string; competitions?: Array<{date?:string;status?:{type?:{completed?:boolean}};competitors?:Array<{team?:{id?:string}}>}> }; boxscore?: { players?: Array<{team?:{id?:string};statistics?:Array<{name?:string;labels?:string[];athletes?:Array<{didNotPlay?:boolean;athlete?:{id?:string;displayName?:string;position?:HistoricalPosition};stats?:string[]}>}>}> } };
const positionAliases: Record<string,string> = {
  "POINT GUARD":"PG","SHOOTING GUARD":"SG","SMALL FORWARD":"SF","POWER FORWARD":"PF",
  "CENTER":"C","CENTRE":"C","GUARD":"G","FORWARD":"F",
};
function positionCode(value?: string): string | null {
  const text = value?.trim().toUpperCase() ?? "";
  return positionAliases[text] ?? (/^(PG|SG|SF|PF|C|G|F)$/.test(text) ? text : null);
}
/** Refine only from explicit, compatible fields. Conflicting precise claims
 * remain at a verified broad family; never guess a historical position. */
export function resolveBasketballPosition(...positions: Array<HistoricalPosition | undefined>): string | null {
  const codes = [...new Set(positions.flatMap(p => [p?.abbreviation,p?.name,p?.displayName].map(positionCode)).filter((p): p is string => !!p))];
  const family = (code:string) => /^(PG|SG|G)$/.test(code) ? "G" : /^(SF|PF|F)$/.test(code) ? "F" : "C";
  if (!codes.length || new Set(codes.map(family)).size !== 1) return null;
  const exact = codes.filter(code => code !== "G" && code !== "F");
  return exact.length === 1 ? exact[0]! : family(codes[0]!);
}
export function historicalBasketballPosition(box: AllowanceBox, teamId: string, athleteId: string, position?: HistoricalPosition): string | null {
  const roster = (box.rosters ?? []).filter(t => t.team?.id === teamId).flatMap(t => t.roster ?? []).filter(r => r.athlete?.id === athleteId);
  const leaders = (box.leaders ?? []).filter(t => t.team?.id === teamId).flatMap(t => t.leaders ?? []).flatMap(g => g.leaders ?? []).filter(r => r.athlete?.id === athleteId);
  return resolveBasketballPosition(position, ...roster.flatMap(r => [r.position,r.athlete?.position]), ...leaders.map(r => r.athlete?.position));
}
const fields: Record<string,string> = {PTS:'player_points',REB:'player_rebounds',AST:'player_assists',BLK:'player_blocks',STL:'player_steals'};
export function aggregatePositionAllowances(boxes: AllowanceBox[], teamId: string, nowMs=Date.now()): PositionAllowanceRow[] {
 const bins=new Map<string,{position:string;market:string;total:number;minutes:number;games:Map<string,string>;appearances:number}>();
 const seenEvents=new Set<string>();
 for(const box of boxes){
  const c=box.header?.competitions?.[0], id=box.header?.id, date=c?.date;
  if(!id||seenEvents.has(id)||!c?.status?.type?.completed||!date||!Number.isFinite(Date.parse(date))||Date.parse(date)>=nowMs)continue;
  const ids=c.competitors?.map(t=>t.team?.id).filter(Boolean)??[];
  if(ids.length!==2||!ids.includes(teamId)||ids[0]===ids[1])continue;
  const opponentId=ids.find(t=>t!==teamId);
  const teams=box.boxscore?.players?.filter(t=>t.team?.id===opponentId)??[];
  if(teams.length!==1)continue;
  seenEvents.add(id);
  const seen=new Set<string>();
  const groups=[...new Map((teams[0]!.statistics??[]).filter(g=>g.labels?.includes("MIN")).map(g=>[JSON.stringify(g),g])).values()];
  if(groups.length!==1 || !opponentId)continue;
  const group=groups[0]!, mi=group.labels!.indexOf("MIN");
  const active=(group.athletes??[]).filter(a=>!a.didNotPlay && !/^0(?:\.0+|:00)?$/.test(a.stats?.[mi]??""));
  const positions=active.map(a=>a.athlete?.id ? historicalBasketballPosition(box,opponentId,a.athlete.id,a.athlete.position) : null);
  if(active.some(a=>!/^\d+(?::[0-5]\d|\.\d+)?$/.test(a.stats?.[mi]??"")) || positions.some(p=>!p) || new Set(active.map(a=>a.athlete?.id)).size!==active.length)continue;
  for(const group of groups){
   const labels=group.labels??[], minIdx=labels.indexOf('MIN');
   if(minIdx<0||labels.lastIndexOf('MIN')!==minIdx)continue;
   for(const a of group.athletes??[]){
    const aid=a.athlete?.id, pos=aid ? basketballPosition(historicalBasketballPosition(box,opponentId,aid,a.athlete?.position)) : null, raw=a.stats?.[minIdx];
    if(a.didNotPlay||!aid||seen.has(aid)||!pos||(['PG','SG'].includes(pos)&&positions.includes('G'))||(['SF','PF'].includes(pos)&&positions.includes('F'))||!raw||!/^\d+(?::[0-5]\d|\.\d+)?$/.test(raw))continue;
    const [m,sec]=raw.split(':'), minutes=Number(m)+(sec?Number(sec)/60:0);
    if(!(minutes>0&&minutes<=80))continue;
    seen.add(aid);
    for(const [label,market] of Object.entries(fields)){
     const idx=labels.indexOf(label), value=idx>=0?a.stats?.[idx]:undefined;
     if(idx<0||labels.lastIndexOf(label)!==idx||value==null||!/^\d+(?:\.\d+)?$/.test(value))continue;
     const key=pos+':'+market, b=bins.get(key)??{position:pos,market,total:0,minutes:0,games:new Map<string,string>(),appearances:0};
     b.total+=Number(value);b.minutes+=minutes;b.games.set(id,date);b.appearances++;bins.set(key,b);
    }
   }
  }
 }
 return [...bins.values()].filter(b=>b.games.size>=3).map(b=>{
  const dates=[...b.games.values()].sort();
  return {position:b.position,market:b.market,per36:Math.round(b.total/b.minutes*360)/10,games:b.games.size,appearances:b.appearances,minutes:Math.round(b.minutes*10)/10,firstGame:dates[0]!,lastGame:dates.at(-1)!};
 });
}
