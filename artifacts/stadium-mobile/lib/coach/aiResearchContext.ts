/** Exact ESPN event and source-linked research. Free text does not rank picks. */
export type AiResearchEvent = { sport: string; eventId: string; startsAt: string; homeTeam: string; awayTeam: string; homeTeamId: string; awayTeamId: string };
export type AiResearchRiskSignal = { kind: "questionable" | "declining_usage" | "increasing_usage"; team: string; player: string };
export type AiResearchContext = { event: AiResearchEvent; model: "gpt-6.3-astra"; researchedAt: string; expiresAt: string;
  notes: { category: string; text: string; signal?: AiResearchRiskSignal; sources: { title: string; url: string }[] }[] };
const hosts: Record<string,string[]> = {
  nfl:["nfl.com","espn.com"], ncaaf:["ncaa.com","espn.com","collegefootballplayoff.com"],
  nba:["nba.com","espn.com"], wnba:["wnba.com","espn.com"], ncaab:["ncaa.com","espn.com"],
  nhl:["nhl.com","espn.com"], mlb:["mlb.com","espn.com"],
  soccer:["fifa.com","uefa.com","espn.com","premierleague.com","laliga.com","bundesliga.com","legaseriea.it","ligue1.com"],
  ufc:["ufc.com","espn.com"], tennis:["atptour.com","wtatennis.com","itftennis.com","espn.com"],
};
export function aiResearchSourceUrl(raw: unknown, sport: string): string | undefined {
  try {
    if (typeof raw !== "string" || raw.length>2000) return;
    const u=new URL(raw);
    if(u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&hosts[sport]?.some(d=>u.hostname===d||u.hostname.endsWith("."+d)))return u.href;
  } catch { /* malformed */ }
}
export function aiResearchEnabled() { return process.env.EXPO_PUBLIC_COACH_AI_RESEARCH === "1"; }
export function aiResearchRankingEnabled() { return aiResearchEnabled() && process.env.EXPO_PUBLIC_COACH_AI_RANKING === "1"; }
export function aiResearchEventForGame(game: { sport: string; id: string; startsAt: string; homeTeam: string; awayTeam: string; homeTeamId: string; awayTeamId: string }): AiResearchEvent | undefined {
  if(!Object.hasOwn(hosts,game.sport)||![game.id,game.homeTeamId,game.awayTeamId].every(id=>/^\d{1,20}$/.test(id))||
    game.homeTeamId===game.awayTeamId||!game.homeTeam||!game.awayTeam||!Number.isFinite(Date.parse(game.startsAt)))return;
  return {sport:game.sport,eventId:game.id,startsAt:new Date(game.startsAt).toISOString(),homeTeam:game.homeTeam,awayTeam:game.awayTeam,homeTeamId:game.homeTeamId,awayTeamId:game.awayTeamId};
}
export function parseAiResearchContext(raw: unknown, expected: AiResearchEvent, now = Date.now()): AiResearchContext | undefined {
  const wrapper = raw as { status?: unknown; context?: Partial<AiResearchContext> & { schema?: number } } | null;
  const c=wrapper?.context;
  if(wrapper?.status!=="available"||c?.schema!==1||c.model!=="gpt-6.3-astra"||!c.event||
    (Object.keys(expected) as (keyof AiResearchEvent)[]).some(key=>c.event![key]!==expected[key]) ||
    typeof c.researchedAt!=="string"||typeof c.expiresAt!=="string"||
    !(Date.parse(c.researchedAt)<=now)||!(Date.parse(c.expiresAt)>now)||
    Date.parse(c.expiresAt)>Math.min(Date.parse(c.researchedAt)+30*60_000,Date.parse(expected.startsAt))||
    !Array.isArray(c.notes))return;
  const notes:AiResearchContext["notes"]=[];
  for(const note of c.notes.slice(0,4)){
    if(!note||!["availability","lineup","role","schedule","venue","tactics"].includes(note.category)||
      typeof note.text!=="string"||!note.text.trim()||note.text.length>320||!Array.isArray(note.sources))continue;
    const sources=note.sources.slice(0,3).flatMap(s=>{
      const url=aiResearchSourceUrl(s?.url,expected.sport);
      return url&&typeof s?.title==="string"&&s.title.length<=240&&s.title.trim()?[{url,title:s.title}]:[];
    });
    const candidate=note.signal;
    const signal=candidate && (candidate.team===expected.homeTeam||candidate.team===expected.awayTeam) &&
      typeof candidate.player==="string" && candidate.player.length<=120 && candidate.player.trim()===candidate.player &&
      /^[\p{L}\p{N} .,'’&()\-–]+$/u.test(candidate.player) &&
      ((note.category==="availability"&&candidate.kind==="questionable")||
       (note.category==="role"&&["declining_usage","increasing_usage"].includes(candidate.kind))) ?
      {kind:candidate.kind,team:candidate.team,player:candidate.player}:undefined;
    if(sources.length)notes.push({category:note.category,text:note.text,sources,...(signal?{signal}:{})});
  }
  if(!notes.length)return;
  return {event:expected,model:c.model,researchedAt:c.researchedAt,expiresAt:c.expiresAt,notes};
}
