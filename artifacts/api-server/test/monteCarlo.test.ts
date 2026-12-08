import assert from "node:assert/strict";
import { test } from "node:test";
import { isDiscreteCountMarket } from "../src/lib/propStatValue.ts";

import {
  buildProjectionMean,
  weightedRecentPropMean,
  runMonteCarloSimulation,
  drawPropStatSamples,
  createPropSimRng,
  scoreLinesFromSharedSamples,
  simulationKey,
  type PropSimulationContext,
} from "../src/lib/monteCarlo.ts";

test("buildProjectionMean weights recent form and pace", () => {
  const ctx: PropSimulationContext = {
    sport: "nba",
    market: "player_points",
    line: 24.5,
    side: "Over",
    recentValues: [28, 26, 30, 22, 27, 25, 29, 24, 26, 28],
    oppPace: 104,
    leaguePace: 100,
    minutesL5: 36,
    minutesSeason: 32,
    discrete: false,
  };
  const mean = buildProjectionMean(ctx);
  assert.ok(mean != null && mean > 24);
});

test("runMonteCarloSimulation returns hit probability and mode line", () => {
  const ctx: PropSimulationContext = {
    sport: "nba",
    market: "player_points",
    line: 20.5,
    side: "Over",
    recentValues: [32, 30, 28, 31, 29, 27, 30, 28, 31, 29],
    discrete: false,
  };
  const result = runMonteCarloSimulation(ctx, 5000, { seed: 1 });
  assert.equal(result.simulations, 5000);
  assert.ok(result.hitProbability != null && result.hitProbability > 0.7);
  assert.ok(result.mostLikelyLine != null && result.mostLikelyLine >= 20);
  assert.ok(result.confidenceScore != null && result.confidenceScore >= 55);
  assert.ok(result.percentiles != null);
  assert.ok(result.lineHitRatesBySide?.Over);
});

test("runMonteCarloSimulation fails closed with thin sample", () => {
  const result = runMonteCarloSimulation({
    sport: "nba",
    market: "player_points",
    line: 10.5,
    side: "Over",
    recentValues: [12, 11],
  });
  assert.equal(result.hitProbability, null);
  assert.equal(result.simulations, 0);
});

test("simulationKey is stable", () => {
  assert.equal(
    simulationKey("LeBron James", "player_points", 24.5, "Over"),
    "LeBron James|player_points|24.5|Over",
  );
});

test("scoreLinesFromSharedSamples matches seeded primary", () => {
  const ctx: PropSimulationContext = {
    sport: "nba",
    market: "player_points",
    line: 24.5,
    side: "Over",
    recentValues: [28, 26, 30, 22, 27, 25, 29, 24, 26, 28],
    discrete: false,
  };
  const seed = 55;
  const primary = runMonteCarloSimulation(ctx, 3000, { seed });
  const shared = scoreLinesFromSharedSamples(
    ctx,
    [{ line: 24.5, side: "Over" }],
    3000,
    { seed },
  );
  assert.equal(shared[0]!.hitProbability, primary.hitProbability);
  assert.equal(shared[0]!.confidenceScore, primary.confidenceScore);
});

test("prop form weights the latest five and preceding five once each", () => {
  assert.equal(weightedRecentPropMean([10, 10, 10, 10, 10, 20, 20, 20, 20, 20]), 13);
  assert.equal(weightedRecentPropMean([10, 10, 10, 10, 10, 20]), 13);
  assert.equal(weightedRecentPropMean([10, 20, 30]), 20);
});

const auditedCountFixtures = [
  {
    name: "Lehkonen over 0.5 goals", sport: "nhl", market: "player_goals", line: 0.5,
    recentValues: [1, 1, 0, 1, 1, 1, 0, 0, 1, 1], expected: 0.524,
  },
  {
    name: "Necas over 2.5 shots", sport: "nhl", market: "player_shots_on_goal", line: 2.5,
    recentValues: [5, 5, 3, 2, 3, 1, 2, 2, 3, 2], expected: 0.600,
  },
  {
    name: "LeBron over 1.5 threes", sport: "nba", market: "player_threes", line: 1.5,
    recentValues: [5, 2, 3, 4, 4, 0, 1, 0, 1, 2], expected: 0.759,
  },
] as const;

for (const { name, expected, recentValues, ...fixture } of auditedCountFixtures) {
  test(name + " uses count draws at the posted threshold", () => {
    const discrete = isDiscreteCountMarket(fixture.market);
    assert.equal(discrete, true);
    assert.equal(isDiscreteCountMarket(fixture.market + "_alternate"), true);
    const result = runMonteCarloSimulation(
      { ...fixture, side: "Over", recentValues: [...recentValues], discrete },
      10_000,
      { seed: 46672 },
    );
    assert.equal(result.hitProbability, expected);
  });
}

test("other mapped counts use count draws and volume yardage remains continuous", () => {
  for (const market of [
    "player_assists", "player_rebounds", "player_saves", "player_goalie_saves", "player_points",
    "player_turnovers", "player_targets", "player_shots", "player_shots_on_target",
    "batter_hits", "batter_runs_scored", "pitcher_strikeouts", "pitcher_outs",
  ]) assert.equal(isDiscreteCountMarket(market), true, market);
  for (const market of ["player_pass_yds", "player_rush_yds", "player_rush_reception_yds", "player_first_goal_scorer"]) {
    assert.equal(isDiscreteCountMarket(market), false, market);
  }
});

test("sack simulation allows official half-sacks", () => {
  const result = runMonteCarloSimulation({
    sport: "nfl", market: "player_sacks", line: 0.5, side: "Over",
    recentValues: [0.5, 0, 0.5, 0, 0.5], discrete: true,
  }, 10_000, { seed: 46672 });
  assert.ok(result.lineHitRatesBySide!.Over["0.5"]! + result.lineHitRatesBySide!.Under["0.5"]! < 0.99);
});

test("low count form shrinks toward a verified non-overlapping sample", () => {
  const context: PropSimulationContext = {
    sport: "nhl", market: "player_goals", line: 0.5, side: "Over",
    recentValues: Array(10).fill(1), discrete: true,
  };
  assert.equal(buildProjectionMean({ ...context, olderSeasonValues: Array(9).fill(0) }), 1);
  assert.equal(buildProjectionMean({ ...context, olderSeasonValues: Array(20).fill(0) }), 10 / 22);
});

test("sack simulation keeps the player's mean and draws whole sacks, not independent half units", () => {
  const recentValues = [1, 0, 0, 1, 0, 0, 0, 1, 0, 0]; // 0.3 sacks per game
  const result = runMonteCarloSimulation({
    sport: "nfl", market: "player_sacks", line: 0.5, side: "Over",
    recentValues, discrete: true,
  }, 200_000, { seed: 12345 });
  const mean = result.meanProjection;
  const over = result.lineHitRatesBySide!.Over["0.5"]!;
  // Whole-sack Poisson at this mean gives 1 - exp(-mean); the old half-unit model gave
  // 1 - exp(-2 mean)(1 + 2 mean), about half as large.
  const wholePoisson = 1 - Math.exp(-mean);
  const oldHalfUnit = 1 - Math.exp(-2 * mean) * (1 + 2 * mean);
  assert.ok(over > oldHalfUnit + 0.05, `over ${over} should clear old half-unit ${oldHalfUnit}`);
  assert.ok(over <= wholePoisson + 0.01, `over ${over} should not exceed whole-sack Poisson ${wholePoisson}`);
});

test("sack draws are multiples of a half sack", () => {
  const out = drawPropStatSamples({
    sport: "nfl", market: "player_sacks", discrete: true,
    recentValues: [1, 0, 0.5, 0, 1, 0, 0, 1, 0, 0],
  }, 5_000, createPropSimRng(7));
  assert.ok(out);
  assert.ok(out.samples.every(v => Number.isInteger(v * 2) && v >= 0));
  assert.ok(out.samples.some(v => v % 1 === 0.5));
});
