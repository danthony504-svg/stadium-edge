import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(new URL("../../../.github/workflows/coach-slate-cron.yml", import.meta.url), "utf8");
const python = workflow.match(/python3 - "\$BODY" <<'PY'\n([\s\S]*?)\n          PY/)?.[1]
  ?.split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
assert.ok(python, "workflow verifier script must be found");

function verify(data: object) {
  const directory = mkdtempSync(join(tmpdir(), "coach-slate-verify-"));
  try {
    const file = join(directory, "response.json");
    writeFileSync(file, JSON.stringify(data));
    const result = spawnSync("python3", ["-c", python!, file], { encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test("a missing published slate remains a failure and is not blamed on on-demand Coach", () => {
  const result = verify({ fresh: false, deepSimComplete: false, refreshing: true, computedAt: null,
    activeSports: [], snapshot: null });
  assert.equal(result.code, 1);
  assert.match(result.output, /verify that the Render slate publisher exists/);
  assert.match(result.output, /does not measure evidence-only on-demand Coach readiness/);
  assert.doesNotMatch(result.output, /PASS:/);
});
test("published slate verifier continues rejecting incomplete and stale snapshots", () => {
  const base = { fresh: true, deepSimComplete: true, activeSports: ["nba"], snapshot: {}, computedAt: Date.now() };
  assert.equal(verify({ ...base, deepSimComplete: false }).code, 1);
  assert.equal(verify({ ...base, computedAt: Date.now() - 31 * 60_000 }).code, 1);
  assert.equal(verify({ ...base, activeSports: [] }).code, 1);
  const result = verify(base);
  assert.equal(result.code, 0);
  assert.match(result.output, /PASS: published slate snapshot/);
});

const evidencePython = workflow.match(/python3 - "\$EVIDENCE_BODY" <<'PY'\n([\s\S]*?)\n          PY/)?.[1]
  ?.split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
assert.ok(evidencePython, "evidence workflow verifier must be found");
function verifyEvidence(data: object) {
  const directory = mkdtempSync(join(tmpdir(), "coach-evidence-verify-"));
  try {
    const file = join(directory,"response.json");
    writeFileSync(file,JSON.stringify(data));
    const result=spawnSync("python3",["-c",evidencePython!,file],{encoding:"utf8"});
    if(result.error) throw result.error;
    return {code:result.status,output:result.stdout+result.stderr};
  } finally {rmSync(directory,{recursive:true,force:true});}
}
function healthyEvidence() {
  return {schema:"coach-evidence-warmer-v1",scope:"opponent_packs_only",state:"sample_ready",fullCoverageState:"complete",
    completedAt:Date.now()-1000,missingSports:[],bySport:["nfl","ncaaf","nba","wnba","ncaab","nhl","soccer","mlb"].map(sport=>({
      sport,boardIncomplete:false,upcomingGames:1,unmappedGames:0,invalidGameTimes:0,teams:2,attempted:2,
      settled:2,unavailable:0,cachedUnattempted:0,cachedPositionUnattempted:0,positionExpected:sport!=="mlb",positionSettled:sport==="mlb"?0:2
    }))};
}
test("scheduled workflow verifies evidence-only state, legacy is manual",()=>{
  assert.match(workflow,/github.event_name != 'workflow_dispatch' \|\| inputs.verification_mode != 'legacy'/);
  assert.match(workflow,/github.event_name == 'workflow_dispatch' && inputs.verification_mode == 'legacy'/);
  assert.match(workflow,/api\/coach\/evidence-readiness/);
  const r=verifyEvidence(healthyEvidence());
  assert.equal(r.code,0,r.output);
  assert.match(r.output,/not a full ticket/);
});
test("real missing evidence remains red even with HTTP 200 and a claimed healthy state",()=>{
  const base=healthyEvidence();
  assert.equal(verifyEvidence({...base,completedAt:Date.now()-46*60_000}).code,1);
  assert.equal(verifyEvidence({...base,bySport:base.bySport.slice(1)}).code,1);
  for(const patch of [{boardIncomplete:true},{unmappedGames:1},{settled:1,unavailable:1},{positionSettled:0},{attempted:0}]){
    const rows=[...base.bySport];rows[0]={...rows[0]!,...patch};
    assert.equal(verifyEvidence({...base,bySport:rows}).code,1,JSON.stringify(patch));
  }
  assert.equal(verifyEvidence({...base,state:"failed"}).code,1);
});
test("rotating and idle cycles are distinguished from complete coverage",()=>{
  const base=healthyEvidence();
  const rotating=[...base.bySport];rotating[0]={...rotating[0]!,teams:40};
  const r=verifyEvidence({...base,state:"rotating_sample_ready",bySport:rotating});
  assert.equal(r.code,1,r.output);assert.match(r.output,/Full-board evidence pack coverage incomplete/);
  rotating[0]={...rotating[0]!,cachedUnattempted:38,cachedPositionUnattempted:38};
  const complete=verifyEvidence({...base,state:"rotating_sample_ready",bySport:rotating});
  assert.equal(complete.code,0,complete.output);assert.match(complete.output,/full-board evidence pack coverage checked/);
  assert.equal(verifyEvidence({...base,state:"rotating_sample_ready",fullCoverageState:"unverified",bySport:rotating}).code,1);
  rotating[0]={...rotating[0]!,cachedPositionUnattempted:37};
  assert.equal(verifyEvidence({...base,state:"rotating_sample_ready",bySport:rotating}).code,1);
  const idle=base.bySport.map(row=>({...row,upcomingGames:0,teams:0,attempted:0,settled:0,positionSettled:0}));
  assert.equal(verifyEvidence({...base,state:"no_upcoming_games",bySport:idle}).code,0);
  assert.equal(verifyEvidence({...base,state:"no_upcoming_games",bySport:idle.slice(0,7)}).code,1);
});

test("NCAAB source-limited coverage explains the historical failure without turning the full-board gate green",()=>{
  const base=healthyEvidence();
  const row=base.bySport.find(r=>r.sport==="ncaab")!;
  Object.assign(row,{upcomingGames:36,teams:72,attempted:40,settled:25,unavailable:15,
    positionSettled:24,cachedUnattempted:23,cachedPositionUnattempted:23,teamGaps:[
    ...Array.from({length:15},(_,i)=>({teamId:String(i),reason:"schedule_sample_below_minimum"})),
    ...Array.from({length:9},(_,i)=>({teamId:String(i+15),reason:"cache_not_ready"})),
    {teamId:"2855",reason:"schedule_sample_below_position_minimum"}]});
  const result=verifyEvidence({...base,state:"incomplete",fullCoverageState:"incomplete"});
  assert.equal(result.code,1,result.output);
  assert.match(result.output,/ncaab: opponent packs 48\/72; position evidence 47\/72/);
  assert.match(result.output,/ncaab schedule_sample_below_minimum: 15 team/);
  assert.match(result.output,/ncaab cache_not_ready: 9 team/);
  assert.doesNotMatch(result.output,/PASS:/);
});
