import assert from "node:assert/strict";
import test from "node:test";

import { gameValueForMarket, isDiscreteCountMarket } from "../src/lib/propStatValue.ts";

const NONE = new Set<string>();

// Shape returned by the history route for an ESPN soccer game log.
const ESPN_SOCCER_ROW = {
  G: "1",
  totalGoals: "1",
  A: "0",
  goalAssists: "0",
  SHOT: "4",
  totalShots: "4",
  SOG: "2",
  shotsOnTarget: "2",
};

test("soccer shots and shots on target read ESPN soccer log fields", () => {
  assert.equal(gameValueForMarket("player_shots", ESPN_SOCCER_ROW, NONE), 4);
  assert.equal(gameValueForMarket("player_shots_on_target", ESPN_SOCCER_ROW, NONE), 2);
  assert.equal(gameValueForMarket("player_shots_alternate", ESPN_SOCCER_ROW, NONE), 4);
});

test("soccer shots still read StatMuse SH / SOT columns", () => {
  assert.equal(gameValueForMarket("player_shots", { SH: "3", SOT: "1" }, NONE), 3);
  assert.equal(gameValueForMarket("player_shots_on_target", { SH: "3", SOT: "1" }, NONE), 1);
});

test("soccer shots stay missing, never zero, when the log has no shot column", () => {
  assert.equal(gameValueForMarket("player_shots", { G: "0", A: "1" }, NONE), null);
  assert.equal(gameValueForMarket("player_shots_on_target", { G: "0" }, NONE), null);
  assert.equal(gameValueForMarket("player_shots", { SHOT: "" }, NONE), null);
});

test("soccer shots do not change the NHL shots-on-goal mapping", () => {
  assert.equal(gameValueForMarket("player_shots_on_goal", { S: "3", SOG: "9" }, NONE), 3);
  assert.equal(gameValueForMarket("player_shots_on_goal", { SOG: "2" }, NONE), 2);
});

test("soccer shots markets remain discrete count markets", () => {
  assert.equal(isDiscreteCountMarket("player_shots"), true);
  assert.equal(isDiscreteCountMarket("player_shots_on_target"), true);
});

test("sacks: defender SACK column maps, quarterback count-yards value stays missing", () => {
  assert.equal(gameValueForMarket("player_sacks", { SACK: "1.5", sacks: "1.5" }, NONE), 1.5);
  assert.equal(gameValueForMarket("player_sacks", { SACK: "0" }, NONE), 0);
  // A passing box score "2-15" means sacks taken and yards lost: not a defensive sack.
  assert.equal(gameValueForMarket("player_sacks", { SACK: "2-15" }, NONE), null);
  // A non-defender log with no SACK column is missing, not zero.
  assert.equal(gameValueForMarket("player_sacks", { REC: "5" }, NONE), null);
});
