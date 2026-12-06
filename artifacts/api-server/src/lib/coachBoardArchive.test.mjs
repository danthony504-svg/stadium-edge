import test from "node:test";
import assert from "node:assert/strict";
import { readCoachArchiveBoard } from "./coachBoardArchive.ts";

test("archive includes both same-team events and records missing cached market families", async () => {
  const at = Date.parse("2026-12-06T18:57:00Z");
  const event = id => ({ id, sport_key: "basketball_nba", home_team: "Home", away_team: "Away",
    commence_time: new Date(at + (id === "b" ? 2 : 1) * 3600_000).toISOString() });
  const altKey = "odds:basketball_nba:us:alt:a:v8";
  const propsKey = "props:production:basketball_nba:a";
  const rows = new Map([
    ["odds:basketball_nba:us:v4", [event("a"), event("b")]],
    [altKey, { bookmakers: [] }],
    [propsKey, { bookmakers: [] }],
  ]);
  const snapshot = await readCoachArchiveBoard(["nba", "nfl"], at, async key => rows.get(key));
  assert.equal(snapshot.eventCount, 2);
  assert.equal(snapshot.capturedAt, "2026-12-06T18:57:00.000Z");
  assert.deepEqual(snapshot.missingRequiredKeys, [
    "odds:americanfootball_nfl:us:v4", "props:production:basketball_nba:b",
  ]);
  assert.ok(snapshot.missingOptionalKeys.includes("odds:basketball_nba:us:alt:b:v8"));
  assert.deepEqual(snapshot.sources[altKey], rows.get(altKey));
  assert.deepEqual(snapshot.sources[propsKey], rows.get(propsKey));
});
