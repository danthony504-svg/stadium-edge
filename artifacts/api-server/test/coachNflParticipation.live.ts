// Explicit public-data release check. Never included in the offline test suite.
import assert from "node:assert/strict";
import { loadNflParticipationIndex } from "../src/lib/coachNflParticipation.js";

async function main() {
  const today = new Date();
  // Through early September, verify the most recent completed season instead.
  const season = today.getUTCFullYear() - (today.getUTCMonth() < 8 || (today.getUTCMonth() === 8 && today.getUTCDate() < 15) ? 1 : 0);
  const index = await loadNflParticipationIndex(season);
  const positions = new Map<string, { games: Set<string>; rows: number }>();
  for (const [key, row] of index) {
    if (!row.offenseSnaps) continue;
    const p = positions.get(row.position) ?? { games: new Set(), rows: 0 };
    p.games.add(key.split("#")[0]!);
    p.rows++;
    positions.set(row.position, p);
  }
  console.log(JSON.stringify({season, mappedRows: index.size, positions: Object.fromEntries([...positions].map(([pos,x])=>[pos,{games:x.games.size,rows:x.rows}]))}));
  for (const pos of ["QB","RB","WR","TE"]) {
    assert.ok((positions.get(pos)?.games.size ?? 0) >= 5, "Insufficient verified " + pos + " historical game coverage");
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
