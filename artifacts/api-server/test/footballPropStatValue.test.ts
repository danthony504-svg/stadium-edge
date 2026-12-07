import assert from "node:assert/strict";
import test from "node:test";

import { gameValueForMarket, isDiscreteCountMarket } from "../src/lib/propStatValue.ts";

const NONE = new Set<string>();

const FOOTBALL_SEVEN = [
  "player_pass_attempts",
  "player_pass_completions",
  "player_pass_interceptions",
  "player_pass_longest_completion",
  "player_rush_attempts",
  "player_rush_longest",
  "player_reception_longest",
] as const;

test("football simulation reads ESPN's unique field names, not colliding labels", () => {
  const stats = {
    passingYards: "278",
    passingAttempts: "35",
    completions: "24",
    passingTouchdowns: "2",
    interceptions: "1",
    longPassing: "47",
    rushingYards: "18",
    rushingAttempts: "4",
    longRushing: "11",
    receivingYards: "96",
    receptions: "7",
    longReception: "31",
  };
  const expected: Array<[string, number]> = [
    ["player_pass_yds", 278],
    ["player_pass_attempts", 35],
    ["player_pass_completions", 24],
    ["player_pass_tds", 2],
    ["player_pass_interceptions", 1],
    ["player_pass_longest_completion", 47],
    ["player_rush_yds", 18],
    ["player_rush_attempts", 4],
    ["player_rush_longest", 11],
    ["player_reception_yds", 96],
    ["player_receptions", 7],
    ["player_reception_longest", 31],
  ];
  for (const [market, value] of expected) {
    assert.equal(gameValueForMarket(market, stats, NONE), value, market);
  }
});

test("seven football mains are discrete count markets", () => {
  for (const market of FOOTBALL_SEVEN) {
    assert.equal(isDiscreteCountMarket(market), true, market);
  }
  // Basketball points are counts; volume yardage remains continuous.
  assert.equal(isDiscreteCountMarket("player_receptions"), true);
  assert.equal(isDiscreteCountMarket("player_pass_tds"), true);
  assert.equal(isDiscreteCountMarket("player_points"), true);
  assert.equal(isDiscreteCountMarket("player_pass_yds"), false);
});

test("NHL player_points uses P alias; blank/missing fail closed", () => {
  assert.equal(gameValueForMarket("player_points", { P: "2" }, NONE), 2);
  assert.equal(gameValueForMarket("player_points", { P: "0" }, NONE), 0);
  assert.equal(gameValueForMarket("player_points", { G: "1", A: "1" }, NONE), null);
  assert.equal(gameValueForMarket("player_points", { P: "" }, NONE), null);
  assert.equal(gameValueForMarket("player_points", { PTS: "21", P: "2" }, NONE), 21);
});

test("D/ST props map to ESPN defensive / kicking fields", () => {
  assert.equal(gameValueForMarket("player_tackles_assists", { totalTackles: "8" }, NONE), 8);
  assert.equal(gameValueForMarket("player_solo_tackles", { soloTackles: "5" }, NONE), 5);
  assert.equal(
    gameValueForMarket("player_defensive_interceptions", { interceptions: "2" }, NONE),
    2,
  );
  assert.equal(gameValueForMarket("player_kicking_points", { kickingPoints: "10" }, NONE), 10);
  assert.equal(
    gameValueForMarket(
      "player_kicking_points",
      { fieldGoalsMade: "3", extraPointsMade: "1" },
      NONE,
    ),
    10,
  );
  assert.equal(isDiscreteCountMarket("player_tackles_assists"), true);
  assert.equal(isDiscreteCountMarket("player_kicking_points"), true);
});

test("NFL kicker made-attempted pairs supply makes, kicking points and alternate lines", () => {
  const stats = {
    "fieldGoalsMade-fieldGoalAttempts": "2-3",
    "extraPointsMade-extraPointAttempts": "1-2",
    FG: "2-3",
    XP: "1-2",
  };
  assert.equal(gameValueForMarket("player_field_goals", stats, NONE), 2);
  assert.equal(gameValueForMarket("player_field_goals_alternate", stats, NONE), 2);
  assert.equal(gameValueForMarket("player_kicking_points", stats, NONE), 7);
  assert.equal(gameValueForMarket("player_kicking_points", { FG: "0-0", XP: "0-0" }, NONE), 0);
  assert.equal(gameValueForMarket("player_kicking_points", { FG: "2-3" }, NONE), null);
  assert.equal(gameValueForMarket("player_field_goals", { FG: "2-3" }, new Set(["FG"])), null);
});
