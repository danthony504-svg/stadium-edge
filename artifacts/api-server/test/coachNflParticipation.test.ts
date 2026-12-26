import test from "node:test";
import assert from "node:assert/strict";
import { buildNflParticipationIndex, withNflSnapStats } from "../src/lib/coachNflParticipation.js";

const players = "espn_id,pfr_id,display_name\n101,Player01,\"Test, One\"\n102,Player02,Two\n";
const games = "espn,game_id,season,home_team,away_team,home_score,away_score\n555,2026_01_NYJ_BUF,2026,BUF,NYJ,24,21\n556,2026_02_BUF_NYJ,2026,NYJ,BUF,,\n";
const header = "game_id,season,pfr_player_id,position,team,opponent,offense_snaps\n";
const snaps = header + "2026_01_NYJ_BUF,2026,Player01,WR,BUF,NYJ,47\n2026_01_NYJ_BUF,2026,Player02,TE,NYJ,BUF,0\n2026_02_BUF_NYJ,2026,Player01,WR,BUF,NYJ,30\n";
test("crosswalk joins completed games and exact athlete IDs, including explicit zero", () => {
 const index=buildNflParticipationIndex(players,games,snaps,2026);
 assert.deepEqual(index.get("555#101"),{position:"WR",offenseSnaps:47});
 assert.equal(index.get("555#102")?.offenseSnaps,0);
 assert.equal(index.has("556#101"),false);
 assert.equal(index.has("555#unknown"),false);
 const stats={receivingYards:"63"};
 assert.deepEqual(withNflSnapStats("nfl","555","101","2026-09-01",stats,Date.parse("2026-12-15"),(e,a)=>index.get(e+"#"+a)),{...stats,nflverseOffenseSnaps:"47"});
 assert.deepEqual(withNflSnapStats("ncaaf","555","101","2026-09-01",stats,Date.parse("2026-12-15"),(e,a)=>index.get(e+"#"+a)),stats);
 assert.deepEqual(withNflSnapStats("nfl","555","101","2027-01-01",stats,Date.parse("2026-12-15"),(e,a)=>index.get(e+"#"+a)),stats);
});
test("ambiguous player IDs, duplicate rows, wrong team and malformed snap counts fail closed", () => {
 assert.equal(buildNflParticipationIndex(players+"103,Player01,Other\n",games,snaps,2026).has("555#101"),false);
 assert.equal(buildNflParticipationIndex(players,games,snaps+"2026_01_NYJ_BUF,2026,Player01,WR,BUF,NYJ,49\n",2026).has("555#101"),false);
 assert.equal(buildNflParticipationIndex(players,games,header+"2026_01_NYJ_BUF,2026,Player01,WR,MIA,NYJ,47\n",2026).size,0);
 assert.equal(buildNflParticipationIndex(players,games,header+"2026_01_NYJ_BUF,2026,Player01,WR,BUF,NYJ,\n",2026).size,0);
 assert.throws(()=>buildNflParticipationIndex("id,name\n1,foo",games,snaps,2026),/schema/);
});
