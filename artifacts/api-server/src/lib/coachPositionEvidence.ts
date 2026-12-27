import { aggregatePositionAllowances, type AllowanceBox, type PositionAllowance, type HistoricalPosition } from "./positionAllowance.js";
import { positionThresholdHistory, type PositionThresholdRow } from "./positionThresholdHistory.js";

import { peekNflParticipation, NFL_PARTICIPATION_SOURCE, type NflParticipation } from "./coachNflParticipation.js";

const basketball = new Set(["nba", "wnba", "ncaab"]);
const football = new Set(["nfl", "ncaaf"]);
export const supportsCoachPositionEvidence = (sport: string) =>
  basketball.has(sport) || football.has(sport) || sport === "nhl" || sport === "soccer";

type Rule = { market: string; group: string; fields: string[][]; signed?: boolean };
// Category-scoped, exact-stat fields only. These are the existing team-evidence
// markets, not new Coach markets. Sacks/interceptions as offensive exposure
// are deliberately excluded: they are not opposing defensive-position totals.
const footballRules: Rule[] = [
  { market: "player_pass_yds", group: "passing", fields: [["YDS"]], signed: true },
  { market: "player_pass_attempts", group: "passing", fields: [["C/ATT"]] },
  { market: "player_pass_completions", group: "passing", fields: [["C/ATT"]] },
  { market: "player_rush_yds", group: "rushing", fields: [["YDS"]], signed: true },
  { market: "player_rush_attempts", group: "rushing", fields: [["CAR"]] },
  { market: "player_reception_yds", group: "receiving", fields: [["YDS"]], signed: true },
  { market: "player_receptions", group: "receiving", fields: [["REC"]] },
];
const hockeyRules: Rule[] = [
  { market: "player_shots_on_goal", group: "skaters", fields: [["S", "SOG", "SHOTS"]] },
  { market: "player_goals", group: "skaters", fields: [["G"]] },
  { market: "player_assists", group: "skaters", fields: [["A"]] },
  { market: "player_points", group: "skaters", fields: [["G"], ["A"]] },
  { market: "player_blocked_shots", group: "skaters", fields: [["BS", "BLK"]] },
];
const soccerRules: Rule[] = [
  { market: "player_shots", group: "soccer", fields: [["SHOT", "SH", "totalShots"]] },
  { market: "player_shots_on_target", group: "soccer", fields: [["SOG", "SOT", "shotsOnTarget"]] },
  { market: "player_assists", group: "soccer", fields: [["A", "AST", "goalAssists", "assists"]] },
];
function role(sport: string, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.trim().toUpperCase();
  if (football.has(sport)) {
    const aliases: Record<string,string> = {"QUARTERBACK":"QB","RUNNING BACK":"RB","HALFBACK":"RB","FULLBACK":"FB","WIDE RECEIVER":"WR","TIGHT END":"TE","HB":"RB","OFFENSIVE TACKLE":"OT","OFFENSIVE GUARD":"OG","CENTER":"C","KICKER":"K","PUNTER":"P","LINEBACKER":"LB","CORNERBACK":"CB","SAFETY":"S","DEFENSIVE END":"DE","DEFENSIVE TACKLE":"DT"};
    return aliases[p] ?? (/^(QB|RB|FB|WR|TE|OL|OT|OG|C|G|T|K|P|LS|LB|ILB|OLB|MLB|CB|DB|S|FS|SS|DE|DT|DL|NT|EDGE)$/.test(p) ? p : null);
  }
  if (sport === "nhl") return /^(C|LW|RW|W|F|D)$/.test(p) ? p : null;
  if (sport === "soccer") {
    const aliases: Record<string,string> = {"DF":"D","MF":"M","FW":"F","GOALKEEPER":"GK","DEFENDER":"D","MIDFIELDER":"M","FORWARD":"F","CENTRE BACK":"CB","CENTER BACK":"CB","LEFT BACK":"LB","RIGHT BACK":"RB","STRIKER":"ST","CENTRE FORWARD":"CF","CENTER FORWARD":"CF","LEFT WING":"LW","RIGHT WING":"RW"};
    return aliases[p] ?? (/^(GK|D|DF|CB|LB|RB|WB|M|MF|CM|DM|AM|LM|RM|F|FW|ST|CF|LW|RW)$/.test(p) ? p : null);
  }
  return null;
}
function cell(labels: string[], stats: string[], aliases: string[]): string | null {
  const matches = labels.flatMap((label, index) => aliases.includes(label) ? [index] : []);
  return matches.length === 1 ? stats[matches[0]!] ?? null : null;
}
function valueFor(rule: Rule, labels: string[], stats: string[]): number | null {
  if (rule.fields[0]?.[0] === "C/ATT") {
    const m = cell(labels, stats, ["C/ATT"])?.match(/^(\d+)\/(\d+)$/);
    if (!m || Number(m[1]) > Number(m[2])) return null;
    return Number(m[rule.market === "player_pass_attempts" ? 2 : 1]);
  }
  const values = rule.fields.map(aliases => cell(labels, stats, aliases));
  if (values.some(v => v == null || !(rule.signed ? /^-?\d+$/ : /^\d+$/).test(v))) return null;
  const result = values.reduce((sum, v) => sum + Number(v), 0);
  return Number.isSafeInteger(result) ? result : null;
}
/** ESPN's completed soccer summaries carry lineup stats in rosters, not
 * boxscore.players. SUB has no verified role: use a distinct starter cohort,
 * never assign a substitute the position of the player they replace. */
export const SOCCER_STARTER_SOURCE = "ESPN completed opposing starting lineups; starters only (substitutes excluded)";
function soccerStartingRole(position?: HistoricalPosition): string | null {
  const p = position?.abbreviation?.trim().toUpperCase() ?? "";
  if (p === "G" || p === "GK") return "GK";
  if (/^(D|DF|CD(?:-[LR])?|CB|LB|RB|WB|LWB|RWB)$/.test(p)) return "D";
  if (/^(M|MF|CM(?:-[LR])?|DM(?:-[LR])?|AM(?:-[LR])?|LM|RM)$/.test(p)) return "M";
  if (/^(F|FW|CF(?:-[LR])?|ST|LW|RW|LF|RF|RCF)$/.test(p)) return "F";
  return null;
}
function soccerStartingHistory(teamId: string, boxes: AllowanceBox[], cutoff: number): PositionThresholdRow[] {
  const bins = new Map<string, PositionThresholdRow>(), seen = new Set<string>();
  const fields = [["player_shots","totalShots"],["player_shots_on_target","shotsOnTarget"],["player_assists","goalAssists"]] as const;
  for (const box of boxes) {
    const id=box.header?.id,c=box.header?.competitions?.[0],date=c?.date,ids=c?.competitors?.map(t=>t.team?.id)??[];
    if (!id || seen.has(id) || !date || !(Date.parse(date)<cutoff) || !c?.status?.type?.completed ||
        ids.length!==2 || ids.some(x=>!x) || ids[0]===ids[1] || !ids.includes(teamId)) continue;
    const opponent=box.rosters?.filter(t=>t.team?.id===ids.find(x=>x!==teamId))??[];
    if (opponent.length!==1) continue;
    const starters=opponent[0]!.roster?.filter(r=>r.starter===true)??[];
    if (starters.length!==11 || new Set(starters.map(r=>r.athlete?.id)).size!==11) continue;
    const stat=(r:typeof starters[number],name:string) => {
      const cells=r.stats?.filter(x=>x.name===name)??[];
      const v=cells[0]?.value;
      return cells.length===1 && typeof v==="number" && Number.isSafeInteger(v) && v>=0 ? v:null;
    };
    const verified=starters.map(r=>({r,role:soccerStartingRole(r.position)}));
    if (verified.some(({r,role})=>!r.athlete?.id || !role || stat(r,"appearances")!==1)) continue;
    seen.add(id);
    for (const [market,field] of fields) {
      const values=verified.map(({r,role})=>({role,value:stat(r,field)}));
      if (values.some(v=>v.value===null)) continue;
      for (const position of ["GK","D","M","F"]) {
        const entries=values.filter(v=>v.role===position).map(v=>v.value!);
        if (!entries.length) continue;
        const key=position+":"+market,row=bins.get(key)??{position,market,games:[]};
        row.games.push({eventId:id,date,values:entries});bins.set(key,row);
      }
    }
  }
  return [...bins.values()].filter(r=>r.games.length>=3);
}
/** Observed player appearances only, never missing players treated as zero.
 * Football participation is category-specific; no inferred snaps or target share.
 * All records must belong to the verified opposing team in a completed game.
 */
export function aggregateCoachRoleHistory(sport: string, teamId: string, boxes: AllowanceBox[], cutoff: number, participation: (eventId: string, athleteId: string) => NflParticipation | undefined = peekNflParticipation): PositionThresholdRow[] {
  const rules = football.has(sport) ? footballRules : sport === "nhl" ? hockeyRules : sport === "soccer" ? soccerRules : [];
  const bins = new Map<string, PositionThresholdRow>();
  const seen = new Set<string>();
  for (const box of boxes) {
    const c = box.header?.competitions?.[0], id = box.header?.id, date = c?.date;
    const ids = c?.competitors?.map(x => x.team?.id) ?? [];
    if (!id || seen.has(id) || !date || !(Date.parse(date) < cutoff) ||
      !c?.status?.type?.completed || ids.length !== 2 || ids.some(x => !x) || ids[0] === ids[1] || !ids.includes(teamId)) continue;
    const opponents = box.boxscore?.players?.filter(x => x.team?.id === ids.find(t => t !== teamId)) ?? [];
    if (opponents.length !== 1) continue;
    seen.add(id);
    // Position is sometimes absent in an individual stat group. Only recover
    // it from the same completed event and same verified opposing team/athlete.
    const positions = new Map<string, Set<string>>();
    const addPosition = (athlete?: {id?: string; position?: HistoricalPosition}) => {
      if (!athlete?.id) return;
      const set = positions.get(athlete.id) ?? new Set<string>();
      for (const value of [athlete.position?.abbreviation, athlete.position?.name, athlete.position?.displayName]) {
        const pos = role(sport, value);
        if (pos) set.add(pos);
      }
      positions.set(athlete.id, set);
    };
    for (const group of opponents[0]!.statistics ?? []) for (const a of group.athletes ?? []) addPosition(a.athlete);
    const roster = box.rosters?.filter(r => r.team?.id === opponents[0]!.team?.id) ?? [];
    if (roster.length === 1) for (const row of roster[0]!.roster ?? []) {
      addPosition(row.athlete);
      // Some completed-event rosters attach the role to the roster entry,
      // not the nested athlete. Conflicting roles still invalidate the sample.
      if (row.athlete?.id && row.position) addPosition({ id: row.athlete.id, position: row.position });
    }
    // ESPN leaders supply an explicit role for an exact same-event athlete.
    // Never substitute a leader's statistics for the complete category.
    if (football.has(sport)) {
      const leaders=box.leaders?.filter(t=>t.team?.id===opponents[0]!.team?.id)??[];
      if (leaders.length===1) for(const group of leaders[0]!.leaders??[]) for(const entry of group.leaders??[]) addPosition(entry.athlete);
    }
    for (const rule of rules) {
      const groups = (opponents[0]!.statistics ?? []).filter(g =>
        rule.group === "skaters" ? ["forwards", "defenses"].includes(g.name ?? "") :
        rule.group === "soccer" ? rule.fields.every(aliases => aliases.some(a => g.labels?.includes(a))) : g.name === rule.group);
      if (rule.group === "skaters" ? groups.length !== 2 || new Set(groups.map(g => g.name)).size !== 2 : groups.length !== 1) continue;
      const values = new Map<string, number[]>();
      const athleteIds = new Set<string>();
      let valid = true;
      for (const group of groups) {
        for (const a of group.athletes ?? []) {
          if (a.didNotPlay) continue;
          // ESPN football player groups also include administrative " Team"
          // rows (negative synthetic ID, no athlete position). They are not
          // player appearances. An unknown real athlete still invalidates
          // that market/game; never drop a positive-ID or named player.
          if (football.has(sport) && /^-\d+$/.test(a.athlete?.id??"") &&
              a.athlete?.displayName?.trim()==="Team" &&
              !a.athlete?.position && !positions.get(a.athlete.id!)?.size) continue;
          if (sport === "nhl" || sport === "soccer") {
            const time = cell(group.labels ?? [], a.stats ?? [], sport === "nhl" ? ["TOI"] : ["MIN", "minutes"]);
            if (time == null || !/^\d+(?::[0-5]\d|\.\d+)?$/.test(time)) { valid = false; break; }
            const [minutes, seconds] = time.split(":");
            if (Number(minutes) + Number(seconds ?? 0) / 60 === 0) continue;
          }
          const aid = a.athlete?.id;
          // Unmapped players and ambiguous stats make this market's sample
          // incomplete; never use the rest of that game's partial denominator.
          const known = aid ? new Set(positions.get(aid) ?? []) : undefined;
          // Only repair absent historical roles from an independently verified
          // completed-event athlete mapping. Never overwrite ESPN evidence.
          if (sport === "nfl" && aid && known?.size === 0) {
            const observed = role(sport, participation(id, aid)?.position);
            if (observed) known.add(observed);
          }
          const pos = known?.size === 1 ? [...known][0] : null;
          const stat = valueFor(rule, group.labels ?? [], a.stats ?? []);
          if (!aid || athleteIds.has(aid) || !pos || stat == null) { valid = false; break; }
          athleteIds.add(aid);
          const list = values.get(pos) ?? [];
          list.push(stat);
          values.set(pos, list);
        }
        if (!valid) break;
      }
      if (!valid) continue;
      for (const [position, appearances] of values) {
        const key = position + ":" + rule.market;
        const row = bins.get(key) ?? { position, market: rule.market, games: [] };
        row.games.push({ eventId: id, date, values: appearances });
        bins.set(key, row);
      }
    }
  }
  return [...bins.values()].filter(r => r.games.length >= 3);
}

export function buildCoachPositionEvidence(sport: string, teamId: string, boxes: AllowanceBox[], cutoff: number): PositionAllowance | null {
  if (!supportsCoachPositionEvidence(sport)) return null;
  let crosswalkUsed = false;
  const lineup = sport === "soccer" && boxes.some(b=>b.rosters?.some(t=>t.roster?.some(r=>r.starter===true)));
  const thresholds = lineup ? soccerStartingHistory(teamId,boxes,cutoff) : basketball.has(sport) ? positionThresholdHistory(boxes, teamId, cutoff) : aggregateCoachRoleHistory(sport, teamId, boxes, cutoff, (eventId, athleteId) => {
    const row = peekNflParticipation(eventId, athleteId);
    if (row && role(sport,row.position)) crosswalkUsed = true;
    return row;
  });
  return {
    source: lineup ? SOCCER_STARTER_SOURCE : crosswalkUsed ? "ESPN completed opposing player box scores; historical position crosswalk: " + NFL_PARTICIPATION_SOURCE : "ESPN completed opposing player box scores",
    receivedAt: new Date(cutoff).toISOString(),
    rows: basketball.has(sport) ? aggregatePositionAllowances(boxes, teamId, cutoff) : [],
    thresholds,
  };
}


/**
 * Recover a thin college-football position pack from at most four additional
 * completed games of the same verified season. Never extend team-wide rows,
 * change a ready pack, or treat an unverified historical position as a sample.
 */
type SeasonBox = AllowanceBox & { header?: { season?: { year?: number } } };
export async function recoverThinNcaafPositionEvidence(
  pack: PositionAllowance, teamId: string, recent: SeasonBox[], seasonYear: number | undefined,
  cutoff: number, loadOlder: () => Promise<SeasonBox[]>,
): Promise<PositionAllowance> {
  if (!Number.isSafeInteger(seasonYear) ||
      (pack.thresholds ?? []).some(row => row.games.filter(game => game.values.length > 0).length >= 5)) return pack;
  // Only the caller's first eight scheduled events and next four are eligible.
  // An unknown season is not sufficient proof for the extended sample.
  const older = (await loadOlder()).slice(0, 4);
  const verified = [...recent.slice(0, 8), ...older].filter(box => box.header?.season?.year === seasonYear);
  const extended = buildCoachPositionEvidence("ncaaf", teamId, verified, cutoff);
  const recovered = (extended?.thresholds ?? []).filter(row => row.games.length >= 5);
  if (!recovered.length) return pack;
  const rows = new Map((pack.thresholds ?? []).map(row => [row.position + ":" + row.market, row]));
  for (const row of recovered) rows.set(row.position + ":" + row.market, {
    ...row, games: [...row.games].sort((a,b) => Date.parse(b.date) - Date.parse(a.date)).slice(0,8),
  });
  return { ...pack, thresholds: [...rows.values()],
    source: pack.source + "; thin position samples may use up to 12 same-season completed games (at most 8 verified games per position and market)" };
}

/** Recover thin NCAAB cohorts with at most four more verified same-season boxes.
 * Recompute exact per-market thresholds only; do not alter the eight-game team
 * totals, borrow from a prior year, or infer a player's position. */
export async function recoverThinNcaabPositionEvidence(
  pack: PositionAllowance, teamId: string, recent: SeasonBox[], seasonYear: number | undefined,
  cutoff: number, loadOlder: () => Promise<SeasonBox[]>,
): Promise<PositionAllowance> {
  const count=(r:PositionThresholdRow)=>new Set(r.games.filter(g=>g.values.length>0).map(g=>g.eventId)).size;
  if (!Number.isSafeInteger(seasonYear) ||
      (pack.thresholds??[]).some(r=>count(r)>=5) || pack.rows.some(r=>r.games>=5)) return pack;
  const older=(await loadOlder()).slice(0,4);
  const verified=[...recent.slice(0,8),...older].filter(b=>b.header?.season?.year===seasonYear);
  const extended=buildCoachPositionEvidence("ncaab",teamId,verified,cutoff);
  const rows=new Map((pack.thresholds??[]).map(row=>[row.position+":"+row.market,row]));
  let recovered=false;
  for(const row of extended?.thresholds??[]){
    const key=row.position+":"+row.market;
    if (count(row)<5 || (rows.has(key)&&count(rows.get(key)!)>=5)) continue;
    const games=[...row.games].filter(g=>g.values.length>0).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,8);
    if (games.length<5) continue;
    rows.set(key,{...row,games}); recovered=true;
  }
  return recovered ? {...pack,thresholds:[...rows.values()],
    source:pack.source+"; thin NCAAB position samples may use up to 12 same-season games (at most 8 verified games per position and market)"} : pack;
}
