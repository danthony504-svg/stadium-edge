/** Gated, conservative ranking-only pilot. All existing admission rules run
 * before this helper. A model note may only identify a risk worth checking;
 * observed injury designations and actual player game logs corroborate it.
 * No model-generated value, win probability, line, score or eligibility. */
import type { InjuryEntry, PropPoolEntry } from "../api.ts";
import { aiResearchEventForGame, parseAiResearchContext, type AiResearchContext, type AiResearchEvent } from "./aiResearchContext.ts";
import { verifiedResearchPropBinding, type ResearchEventBinding } from "./researchBindings.ts";

type Form = { at: number; minutes: number | null; stats: Record<string, unknown> };
type Adjustment = { penalty: number; used: string[] };
const NONE: Adjustment = { penalty: 0, used: [] };
const day = 86_400_000;
const name = (v: string) => v.normalize("NFC").trim().toLocaleLowerCase("en-US").replace(/\s+/g," ");
const eventKey = (event: AiResearchEvent) => JSON.stringify([event.sport,event.eventId,event.startsAt]);
const playerKey = (event: AiResearchEvent, row: PropPoolEntry) => JSON.stringify([eventKey(event),row.playerTeamId,name(row.player)]);
export const MAX_AI_RESEARCH_RANK_PENALTY = 6;

export function aiResearchRankingEvents(bindings: ReadonlyMap<string,ResearchEventBinding>, props: readonly PropPoolEntry[]): AiResearchEvent[] {
  // Only events relevant to actual posted props, never a name-based search.
  const events=new Map<string,AiResearchEvent>();
  for(const row of props){
    const bound=verifiedResearchPropBinding(row,bindings);
    const event=bound && aiResearchEventForGame(bound.game);
    if(event)events.set(eventKey(event),event);
  }
  return [...events.values()].sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt)).slice(0,24);
}
function officialSource(note: AiResearchContext["notes"][number]) {
  // The underlying app evidence is ESPN; require a distinct allowed official
  // league-domain citation, not a second rendition of the same ESPN report.
  return note.sources.some(s=>{
    const host=new URL(s.url).hostname;
    return host!=="espn.com"&&!host.endsWith(".espn.com");
  });
}
function count(v: unknown): number | undefined {
  if(typeof v!=="number"&&(typeof v!=="string"||!/^\d+$/.test(v.trim())))return;
  const n=Number(v);if(Number.isSafeInteger(n)&&n>=0)return n;
}
function observedUsage(sport:string,market:string,rows:readonly Form[],ambiguous:ReadonlySet<string>):
  {label:string;values:number[];minChange:number}|undefined {
  let keys:string[]=[],label="",minChange=1;
  if(["nba","wnba","ncaab","soccer"].includes(sport)){
    if(ambiguous.has("MIN"))return;
    const values=rows.map(r=>r.minutes);
    if(values.some(v=>v==null||!Number.isFinite(v)||v<=0))return;
    return {label:"minutes",values:values as number[],minChange:4};
  }
  if(sport==="nhl"){
    if(ambiguous.has("TOI"))return;
    const values=rows.map(r=>{
      const m=typeof r.stats.TOI==="string"&&/^(\d+):([0-5]\d)$/.exec(r.stats.TOI);
      return m?Number(m[1])+Number(m[2])/60:NaN;
    });
    if(values.some(v=>!Number.isFinite(v)||v<=0))return;
    return {label:"time on ice (minutes)",values,minChange:3};
  }
  if(sport==="nfl"||sport==="ncaaf"){
    if(market.startsWith("player_reception")){keys=["receivingTargets","TGTS"];label="receiving targets";}
    else if(market.startsWith("player_rush")){keys=["rushingAttempts","CAR"];label="rushing attempts";}
    else if(market.startsWith("player_pass")){keys=["passingAttempts"];label="passing attempts";}
    else return;
  }else if(sport==="mlb"){
    if(market.startsWith("pitcher_")){keys=["battersFaced","BF"];label="batters faced";}
    else if(market.startsWith("batter_")){keys=["plateAppearances","PA"];label="plate appearances";}
    else return;
  }else return;
  // Pick one consistent official stat column across all five games; no
  // cross-column splicing, inferred snaps or missing values treated as zero.
  for(const key of keys){
    if(ambiguous.has(key))continue;
    const values=rows.map(r=>count(r.stats[key]));
    if(values.every(v=>v!==undefined))return{label,values:values as number[],minChange};
  }
}
export function createAiResearchRanker(params:{
  rawContexts?: readonly unknown[]; bindings:ReadonlyMap<string,ResearchEventBinding>;
  props:readonly PropPoolEntry[]; now:number;
}){
  const contexts=new Map<string,AiResearchContext>();
  const candidates=new Map<string,Set<string>>();
  const conflicting=new Set<string>();
  const events=params.rawContexts?.length ? aiResearchRankingEvents(params.bindings,params.props) : [];
  if(params.rawContexts?.length){
    // Only requested exact events and one matching report per event. A
    // duplicate response cannot stack penalties or arbitrarily choose one.
    for(const event of events){
      const matched=params.rawContexts.slice(0,24).flatMap(raw=>{
        const c=parseAiResearchContext(raw,event,params.now);return c?[c]:[];
      });
      if(matched.length===1)contexts.set(eventKey(event),matched[0]!);
      else if(matched.length>1)conflicting.add(eventKey(event));
    }
    if(contexts.size)for(const row of params.props){
      const bound=verifiedResearchPropBinding(row,params.bindings);
      const event=bound&&aiResearchEventForGame(bound.game);
      if(!event||!contexts.has(eventKey(event))||!row.athleteId)continue;
      const key=playerKey(event,row),ids=candidates.get(key)??new Set<string>();
      ids.add(row.athleteId);candidates.set(key,ids);
    }
  }
  return {
    contextCount: contexts.size,
    adjust(row:PropPoolEntry,bound:ResearchEventBinding,form:readonly Form[],injury:InjuryEntry|null,market:string,ambiguous:ReadonlySet<string>):Adjustment {
      if(!contexts.size)return NONE;
      const event=aiResearchEventForGame(bound.game);
      if(!event||conflicting.has(eventKey(event)))return NONE;
      const context=contexts.get(eventKey(event));
      if(!context||Date.parse(context.expiresAt)<=params.now||Date.parse(event.startsAt)<=params.now||
        candidates.get(playerKey(event,row))?.size!==1||!row.athleteId) return NONE;
      const team=row.playerTeamId===event.homeTeamId?event.homeTeam:event.awayTeam;
      const signals=new Set(context.notes.filter(n=>n.signal&&n.signal.team===team&&
        name(n.signal.player)===name(row.player)&&officialSource(n)).map(n=>n.signal!.kind));
      let penalty=0;
      const used:string[]=[];
      const reported=Date.parse(injury?.reportedAt??"");
      // Existing hard-out gate always wins. A fresh exact ID designation is
      // required for extra caution; inferred, stale or ambiguous status never changes rank.
      if(signals.has("questionable")&&injury?.athleteId===row.athleteId&&
        name(injury.player)===name(row.player)&&/^questionable$/i.test(injury.status.trim())&&
        Number.isFinite(reported)&&reported<=params.now&&reported>=params.now-day){
        penalty=Math.max(penalty,4);
        used.push("AI research risk cross-check: official source and fresh ESPN questionable designation agree");
      }
      // Contradictory signal directions are not used. Compare the latest two
      // distinct completed games with the preceding three; recent dates and
      // all five observed opportunity values must be present.
      if(signals.has("declining_usage")!==signals.has("increasing_usage")){
        const recent=[...form].sort((a,b)=>b.at-a.at).slice(0,5);
        if(recent.length===5&&recent[0]!.at>=params.now-10*day&&recent[4]!.at>=params.now-35*day){
          const usage=observedUsage(bound.game.sport,market,recent,ambiguous);
          if(usage){
            const latest=(usage.values[0]!+usage.values[1]!)/2;
            const prior=(usage.values[2]!+usage.values[3]!+usage.values[4]!)/3;
            const down=signals.has("declining_usage")&&row.side==="Over"&&prior>0&&prior-latest>=usage.minChange&&latest<=prior*0.75;
            const up=signals.has("increasing_usage")&&row.side==="Under"&&prior>0&&latest-prior>=usage.minChange&&latest>=prior*1.25;
            if(down||up){
              penalty=Math.max(penalty,MAX_AI_RESEARCH_RANK_PENALTY);
              used.push(`AI research risk cross-check: official source and observed ${usage.label} agree (${latest.toFixed(1)} last 2 vs ${prior.toFixed(1)} previous 3)`);
            }
          }
        }
      }
      // Non-stacking, negative-only heuristic, never eligibility or EV.
      return {penalty,used};
    },
  };
}
