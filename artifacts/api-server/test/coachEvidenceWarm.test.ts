import test from "node:test";
import assert from "node:assert/strict";
import { warmCoachEvidence } from "../src/lib/coachEvidenceWarm.js";
import { rotatingPropGames } from "../src/lib/prebuildJobs.js";

test("ESPN-only warmer rotates a crowded slate, isolates board failures and bounds concurrency", async () => {
  const now = Date.now();
  const seen = new Set<string>();
  let active = 0, peak = 0;
  const games = Array.from({ length: 20 }, (_, i) => ({ startsAt: new Date(now + (i+1)*60_000).toISOString(),
    homeTeamId: String(i*2+1), awayTeamId: String(i*2+2) }));
  const deps = {
    games: async (sport: string) => { if (sport === "nfl") throw Error("fixture unavailable"); return games; },
    warm: async (_sport: string, id: string) => {
      seen.add(id); peak = Math.max(peak, ++active);
      await new Promise(r => setImmediate(r)); active--;
      return {state:"settled",positionState:"unavailable"};
    },
  };
  const first = await warmCoachEvidence(deps, now, ["nfl","nba"]);
  assert.deepEqual(first[0], {sport:"nfl",boardUnavailable:true});
  assert.deepEqual(first[1], {sport:"nba",teams:40,attempted:24,settled:24,unavailable:0,positionSettled:0});
  await warmCoachEvidence(deps, now, ["nba"]);
  assert.equal(seen.size, 40);
  assert.equal(peak, 4);
});
test("props rotation retains eight-event budget and coverage without an extra odds request", () => {
  const events = Array.from({length: 23}, (_,i)=>i);
  const seen = new Set<number>();
  for (let i=0;i<5;i++) {
    const selected = rotatingPropGames("fixture",events);
    assert.equal(selected.length, 8);
    assert.equal(new Set(selected).size,8);
    assert.deepEqual(selected.slice(0,4),[0,1,2,3]);
    selected.forEach(id=>seen.add(id));
  }
  assert.equal(seen.size,23);
});
