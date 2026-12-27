import test from "node:test";
import assert from "node:assert/strict";
import { buildCoachPositionEvidence, aggregateCoachRoleHistory, recoverThinNcaafPositionEvidence } from "../src/lib/coachPositionEvidence.js";
import type { AllowanceBox } from "../src/lib/positionAllowance.js";
const cutoff = Date.parse("2026-12-15");
type Group = NonNullable<NonNullable<NonNullable<AllowanceBox["boxscore"]>["players"]>[number]["statistics"]>[number];
const athlete = (id: string, position: string, stats: string[]) => ({ athlete: { id, position: { abbreviation: position } }, stats });
const box = (i: number, statistics: Group[]): AllowanceBox => ({
  header: { id: String(i), competitions: [{ date: `2026-12-0${i}`, status: { type: { completed: true } }, competitors: [{ team: { id: "DEF" } }, { team: { id: "OPP" } }] }] },
  boxscore: { players: [{ team: { id: "OPP" }, statistics }] },
});
const five = (statistics: Group[]) => [1,2,3,4,5].map(i => box(i, statistics));
test("basketball produces real broad guard and exact primary position rows, plus combo markets", () => {
  const boxes = five([{ labels: ["MIN","PTS","REB","AST","3PT","TO"], athletes: [
    athlete("1","G",["30","15","3","5","1-2","2"]), athlete("2","SG",["28","10","4","2","0-1","1"]), athlete("3","C",["26","8","10","2","0-0","0"])
  ] }]);
  for (const sport of ["nba","wnba","ncaab"]) {
    const pack = buildCoachPositionEvidence(sport,"DEF",boxes,cutoff)!;
    const guard = pack.thresholds?.find(r => r.position === "G" && r.market === "player_points")!;
    assert.equal(guard.games.length, 5);
    assert.deepEqual(guard.games[0]!.values,[15,10]);
    assert.equal(pack.thresholds?.some(r=>r.position==="SG"),false);
    assert.deepEqual(pack.thresholds?.find(r=>r.position==="C"&&r.market==="player_points_rebounds_assists")?.games[0]?.values,[20]);
  }
});
test("NFL and college football retain category-specific yards, attempts, and role", () => {
  const boxes = five([
    {name:"passing",labels:["C/ATT","YDS"],athletes:[athlete("q","QB",["20/30","210"])]},
    {name:"rushing",labels:["CAR","YDS"],athletes:[athlete("b","HB",["10","52"]),athlete("q","QB",["2","-3"])]},
    {name:"receiving",labels:["REC","YDS"],athletes:[athlete("w","WR",["4","45"]),athlete("t","TE",["3","22"])]},
  ]);
  for(const sport of ["nfl","ncaaf"]){
    const rows=buildCoachPositionEvidence(sport,"DEF",boxes,cutoff)!.thresholds!;
    const get=(p:string,m:string)=>rows.find(r=>r.position===p&&r.market===m)?.games[0]?.values;
    assert.deepEqual(get("QB","player_pass_attempts"),[30]);
    assert.deepEqual(get("QB","player_pass_completions"),[20]);
    assert.deepEqual(get("RB","player_rush_yds"),[52]);
    assert.deepEqual(get("QB","player_rush_yds"),[-3]);
    assert.deepEqual(get("WR","player_reception_yds"),[45]);
    assert.deepEqual(get("TE","player_receptions"),[3]);
    assert.equal(get("WR","player_rush_yds"),undefined);
  }
});
test("hockey and soccer use separate verified positions and shot fields, never ambiguous group labels",()=>{
  const hockey=five([
    {name:"forwards",labels:["TOI","S","G","A"],athletes:[athlete("f","LW",["20:00","4","1","2"])]},
    {name:"defenses",labels:["TOI","S","G","A"],athletes:[athlete("d","D",["20:00","1","0","1"])]},
  ]);
  const h=buildCoachPositionEvidence("nhl","DEF",hockey,cutoff)!.thresholds!;
  assert.deepEqual(h.find(r=>r.position==="LW"&&r.market==="player_shots_on_goal")?.games[0]?.values,[4]);
  assert.deepEqual(h.find(r=>r.position==="D"&&r.market==="player_points")?.games[0]?.values,[1]);
  const soccer=five([{labels:["MIN","SHOT","SOG"],athletes:[athlete("s","F",["90","5","2"])]}]);
  const s=buildCoachPositionEvidence("soccer","DEF",soccer,cutoff)!.thresholds!;
  assert.deepEqual(s.find(r=>r.position==="F"&&r.market==="player_shots")?.games[0]?.values,[5]);
  assert.deepEqual(s.find(r=>r.position==="F"&&r.market==="player_shots_on_target")?.games[0]?.values,[2]);
});
test("missing, duplicated and wrong-team rows do not become valid position samples",()=>{
  const invalid=five([{name:"receiving",labels:["REC","YDS"],athletes:[athlete("w","WR",["4","45"]),athlete("w","WR",["3","20"])]}]);
  assert.deepEqual(buildCoachPositionEvidence("nfl","DEF",invalid,cutoff)?.thresholds,[]);
  const good=five([{name:"receiving",labels:["REC","YDS"],athletes:[athlete("w","WR",["4","45"])]}]);
  assert.deepEqual(buildCoachPositionEvidence("nfl","FOREIGN",good,cutoff)?.thresholds,[]);
  assert.deepEqual(buildCoachPositionEvidence("nfl","DEF",[good[0]!,good[0]!,good[1]!],cutoff)?.thresholds,[]);
  assert.equal(buildCoachPositionEvidence("mlb","DEF",good,cutoff),null);
});

test("verified same-event roster repairs missing roles but contradictory or foreign roster cannot", () => {
  const boxes = five([{name:"receiving",labels:["REC","YDS"],athletes:[{athlete:{id:"w"},stats:["4","45"]}]}]);
  for (const b of boxes) b.rosters = [{team:{id:"OPP"},roster:[{athlete:{id:"w",position:{abbreviation:"WR"}}}]}];
  const rows = buildCoachPositionEvidence("nfl","DEF",boxes,cutoff)!.thresholds!;
  assert.equal(rows.find(r => r.position === "WR" && r.market === "player_receptions")?.games.length,5);
  const foreign = boxes.map(b => ({...b, rosters:[{...b.rosters![0]!,team:{id:"DEF"}}]}));
  assert.deepEqual(buildCoachPositionEvidence("nfl","DEF",foreign,cutoff)?.thresholds,[]);
  const conflict = five([{name:"receiving",labels:["REC","YDS"],athletes:[athlete("w","TE",["4","45"])]}]);
  for (const b of conflict) b.rosters = boxes[0]!.rosters;
  assert.deepEqual(buildCoachPositionEvidence("nfl","DEF",conflict,cutoff)?.thresholds,[]);
});

test("same-event roster-entry positions are accepted, but conflicting role or foreign team is not", () => {
  const boxes = five([{name:"receiving",labels:["REC","YDS"],athletes:[{athlete:{id:"w"},stats:["4","45"]}]}]);
  for (const b of boxes) {
    const group = b.boxscore!.players![0]!.statistics!.find(g => g.name === "receiving")!;
    for (const a of group.athletes!) a.athlete!.position = undefined;
    b.rosters = [{team:{id:"OPP"},roster:group.athletes!.map(a=>({athlete:{id:a.athlete!.id},position:{abbreviation:"WR"}}))}];
  }
  assert.equal(buildCoachPositionEvidence("nfl","DEF",boxes,cutoff)?.thresholds?.find(r=>r.position==="WR"&&r.market==="player_receptions")?.games.length,5);
  for (const b of boxes) for (const r of b.rosters![0]!.roster!) r.athlete!.position = {abbreviation:"TE"};
  assert.equal(buildCoachPositionEvidence("nfl","DEF",boxes,cutoff)?.thresholds?.some(r=>r.market==="player_receptions"),false);
});

test("explicit named roles and verified non-target positions no longer erase valid football or soccer data", () => {
 const football = five([{name:"receiving",labels:["REC","YDS"],athletes:[
  {athlete:{id:"receiver",position:{displayName:"Wide Receiver"}},stats:["4","45"]},
  {athlete:{id:"tackle",position:{name:"Offensive Tackle"}},stats:["1","2"]},
 ]}]);
 assert.deepEqual(buildCoachPositionEvidence("nfl","DEF",football,cutoff)?.thresholds?.find(r=>r.position==="WR"&&r.market==="player_reception_yds")?.games[0]?.values,[45]);
 const soccer=five([{labels:["MIN","SHOT","SOG"],athletes:[{athlete:{id:"s",position:{name:"Forward"}},stats:["90","5","2"]}]}]);
 assert.deepEqual(buildCoachPositionEvidence("soccer","DEF",soccer,cutoff)?.thresholds?.find(r=>r.position==="F"&&r.market==="player_shots")?.games[0]?.values,[5]);
});

test("soccer role aliases agree with named roles instead of producing a false conflict", () => {
  const boxes = five([{labels:["MIN","SHOT","SOG"],athletes:[{athlete:{id:"s",position:{abbreviation:"DF",name:"Defender"}},stats:["90","2","1"]}]}]);
  assert.deepEqual(buildCoachPositionEvidence("soccer","DEF",boxes,cutoff)?.thresholds?.find(r=>r.position==="D"&&r.market==="player_shots")?.games[0]?.values,[2]);
});

test("NFL crosswalk repairs absent positions only for exact historical event and athlete", () => {
  const boxes = five([{name:"receiving",labels:["REC","YDS"],athletes:[{athlete:{id:"w"},stats:["4","45"]}]}]);
  const rows = aggregateCoachRoleHistory("nfl","DEF",boxes,cutoff,(event,athlete) =>
    event !== "5" && athlete === "w" ? {position:"WR",offenseSnaps:36} : undefined);
  assert.equal(rows.find(r=>r.position==="WR"&&r.market==="player_receptions")?.games.length,4);
  for (const b of boxes) b.boxscore!.players![0]!.statistics![0]!.athletes![0]!.athlete!.position = { abbreviation:"TE" };
  const explicit = aggregateCoachRoleHistory("nfl","DEF",boxes,cutoff,()=>({position:"WR",offenseSnaps:36}));
  assert.equal(explicit.find(r=>r.position==="TE"&&r.market==="player_receptions")?.games.length,5);
  assert.equal(explicit.some(r=>r.position==="WR"),false);
});

test("real soccer lineup schema uses complete starters, not missing substitute roles",()=>{
  const boxes=five([]);
  for(const b of boxes) {
    b.boxscore={};
    b.rosters=[{team:{id:"OPP"},roster:[
      ...["G","CD-L","CD-R","LB","RB","CM-L","CM-R","AM","LM","RM","F"].map((position,i)=>({
        starter:true,athlete:{id:String(i)},position:{abbreviation:position},
        stats:[{name:"appearances",value:1},{name:"totalShots",value:i},{name:"shotsOnTarget",value:0},{name:"goalAssists",value:0}]
      })),
      {starter:false,athlete:{id:"sub"},position:{abbreviation:"SUB"},stats:[{name:"appearances",value:1},{name:"totalShots",value:99}]}
    ]}];
  }
  const pack=buildCoachPositionEvidence("soccer","DEF",boxes,cutoff)!;
  assert.match(pack.source,/starters only/);
  assert.deepEqual(pack.thresholds?.find(r=>r.position==="D"&&r.market==="player_shots")?.games[0]?.values,[1,2,3,4]);
  assert.deepEqual(pack.thresholds?.find(r=>r.position==="F"&&r.market==="player_shots")?.games[0]?.values,[10]);
  for(const b of boxes)b.rosters![0]!.roster![1]!.position={abbreviation:"UNKNOWN"};
  assert.deepEqual(buildCoachPositionEvidence("soccer","DEF",boxes,cutoff)?.thresholds,[]);
});

test("same-event football leaders repair a role only when all category participants remain verified",()=>{
  const boxes=five([{name:"passing",labels:["C/ATT","YDS"],athletes:[{athlete:{id:"q"},stats:["10/20","120"]}]}]);
  for (const b of boxes)b.leaders=[{team:{id:"OPP"},leaders:[{leaders:[{athlete:{id:"q",position:{abbreviation:"QB"}}}]}]}];
  assert.equal(buildCoachPositionEvidence("ncaaf","DEF",boxes,cutoff)?.thresholds?.find(r=>r.position==="QB"&&r.market==="player_pass_yds")?.games.length,5);
  for (const b of boxes)b.boxscore!.players![0]!.statistics![0]!.athletes!.push({athlete:{id:"unknown"},stats:["1/1","3"]});
  assert.deepEqual(buildCoachPositionEvidence("ncaaf","DEF",boxes,cutoff)?.thresholds,[]);
});

test("ESPN football synthetic Team rows are not athlete appearances; unknown real players still invalidate a game",()=>{
 const rows=five([{name:"passing",labels:["C/ATT","YDS"],athletes:[
  athlete("42","QB",["20/30","210"]),{athlete:{id:"-7741",displayName:" Team"},stats:["0/1","0"]}
 ]},{name:"rushing",labels:["CAR","YDS"],athletes:[
  athlete("42","QB",["2","3"]),{athlete:{id:"-7741",displayName:" Team"},stats:["2","-2"]}
 ]}]);
 const pack=buildCoachPositionEvidence("ncaaf","DEF",rows,cutoff)!;
 assert.deepEqual(pack.thresholds?.find(r=>r.position==="QB"&&r.market==="player_pass_attempts")?.games[0]?.values,[30]);
 assert.equal(pack.thresholds?.find(r=>r.position==="QB"&&r.market==="player_pass_yds")?.games.length,5);
 assert.deepEqual(pack.thresholds?.find(r=>r.position==="QB"&&r.market==="player_rush_yds")?.games[0]?.values,[3]);
 for(const b of rows)b.boxscore!.players![0]!.statistics![0]!.athletes![1]!.athlete!.id="7741";
 assert.equal(buildCoachPositionEvidence("ncaaf","DEF",rows,cutoff)?.thresholds?.some(r=>r.market==="player_pass_yds"),false);
 for(const b of rows){const a=b.boxscore!.players![0]!.statistics![0]!.athletes![1]!.athlete!;a.id="-7741";a.displayName="Unknown athlete";}
 assert.equal(buildCoachPositionEvidence("ncaaf","DEF",rows,cutoff)?.thresholds?.some(r=>r.market==="player_pass_yds"),false);
});


test("ESPN Serie B rear center, left and right forwards belong to the broad starter forward cohort", () => {
  const boxes=five([]);
  for (const b of boxes) b.rosters=[{team:{id:"OPP"},roster:
    ["G","CD-L","CD-R","LB","RB","CM","LM","RM","RCF","LF","RF"].map((p,i)=>({
      starter:true,athlete:{id:String(i)},position:{abbreviation:p},
      stats:[{name:"appearances",value:1},{name:"totalShots",value:i},{name:"shotsOnTarget",value:0},{name:"goalAssists",value:0}],
    }))
  }];
  const p=buildCoachPositionEvidence("soccer","DEF",boxes,cutoff)!;
  const f=p.thresholds?.find(r=>r.position==="F"&&r.market==="player_shots");
  assert.equal(f?.games.length,5);
  assert.deepEqual(f?.games[0]?.values,[8,9,10]);
  for (const b of boxes) b.rosters![0]!.roster![8]!.position={abbreviation:"NOT_A_ROLE"};
  assert.deepEqual(buildCoachPositionEvidence("soccer","DEF",boxes,cutoff)?.thresholds,[]);
});

test("thin NCAAF position history can recover using only four older same-season games, not a different season",async()=>{
  const complete=(i:number,year=2026)=>{const b=box(i,[{name:"passing",labels:["C/ATT","YDS"],athletes:[athlete("q","QB",["10/20","120"])]}]);
    return {...b,header:{...b.header!,season:{year}}};};
  const recent=[1,2,3,4].map(i=>complete(i));
  const thin=buildCoachPositionEvidence("ncaaf","DEF",recent,cutoff)!;
  assert.equal(thin.thresholds?.[0]?.games.length,4);
  const older=[complete(5,2025),complete(6,2025),complete(7,2025),complete(8,2025),complete(9)];
  // A fifth extra result is outside the cap, even if valid.
  assert.equal(await recoverThinNcaafPositionEvidence(thin,"DEF",recent,2026,cutoff,async()=>older),thin);
  assert.equal(await recoverThinNcaafPositionEvidence(thin,"DEF",recent,2026,cutoff,async()=>[complete(1),complete(3),complete(4),complete(5,2025)]),thin);
  const recovered=await recoverThinNcaafPositionEvidence(thin,"DEF",recent,2026,cutoff,async()=>[complete(5),complete(6),complete(7),complete(8),complete(9)]);
  assert.equal(recovered.thresholds?.find(r=>r.market==="player_pass_yds")?.games.length,8);
  assert.match(recovered.source,/up to 12 same-season completed games/);
  let reads=0;
  assert.equal(await recoverThinNcaafPositionEvidence(recovered,"DEF",recent,2026,cutoff,async()=>{reads++;return older;}),recovered);
  assert.equal(await recoverThinNcaafPositionEvidence(thin,"DEF",recent,undefined,cutoff,async()=>{reads++;return older;}),thin);
  assert.equal(reads,0);
});

test("basketball exact roles use same-event same-team explicit evidence only", () => {
  const boxes=five([{labels:["MIN","PTS"],athletes:[athlete("g","G",["30","15"]),athlete("s","SG",["28","11"])]}]);
  for(const b of boxes) b.rosters=[{team:{id:"OPP"},roster:[{athlete:{id:"g",position:{name:"Point Guard"}}}]}];
  const pack=buildCoachPositionEvidence("nba","DEF",boxes,cutoff)!;
  assert.deepEqual(pack.thresholds?.find(row=>row.position==="PG"&&row.market==="player_points")?.games[0]?.values,[15]);
  assert.deepEqual(pack.thresholds?.find(row=>row.position==="SG"&&row.market==="player_points")?.games[0]?.values,[11]);
  for(const b of boxes) b.rosters=[{team:{id:"DEF"},roster:[{athlete:{id:"g",position:{name:"Point Guard"}}}]}];
  const foreign=buildCoachPositionEvidence("nba","DEF",boxes,cutoff)!;
  assert.equal(foreign.thresholds?.some(row=>row.position==="PG"||row.position==="SG"),false);
  assert.equal(foreign.rows.some(row=>row.position==="PG"||row.position==="SG"),false);
});

test("NCAAB recovers only verified same-season exact cohorts with five appearances, not 3 or duplicate events",async()=>{
  const {recoverThinNcaabPositionEvidence}=await import("../src/lib/coachPositionEvidence.js");
  const complete=(i:number,year=2027)=>{const b=box(i,[{labels:["MIN","PTS","REB","AST"],athletes:[athlete("g","PG",["30","15","4","5"])]}]);
    return {...b,header:{...b.header!,season:{year}}};};
  const recent=[1,2,3].map(i=>complete(i));
  const thin=buildCoachPositionEvidence("ncaab","DEF",recent,cutoff)!;
  assert.equal(thin.thresholds?.find(r=>r.position==="PG"&&r.market==="player_points")?.games.length,3);
  const recovered=await recoverThinNcaabPositionEvidence(thin,"DEF",recent,2027,cutoff,async()=>[complete(4),complete(5),complete(6)]);
  const pg=recovered.thresholds?.find(r=>r.position==="PG"&&r.market==="player_points");
  assert.equal(pg?.games.length,6);assert.ok(pg?.games.every(g=>g.values.length===1));
  assert.deepEqual(recovered.rows,thin.rows,"team/per36 rows not overwritten by expanded position sample");
  assert.equal(await recoverThinNcaabPositionEvidence(thin,"DEF",recent,2027,cutoff,async()=>[complete(3),complete(4),complete(5,2026)]),thin);
  let reads=0;
  assert.equal(await recoverThinNcaabPositionEvidence(recovered,"DEF",recent,2027,cutoff,async()=>{reads++;return []}),recovered);
  assert.equal(reads,0);
});
