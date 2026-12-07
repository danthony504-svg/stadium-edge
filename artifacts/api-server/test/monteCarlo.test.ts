import assert from "node:assert/strict";
import { test } from "node:test";
import { isDiscreteCountMarket } from "../src/lib/propStatValue.ts";

import {
  buildProjectionMean,
  weightedRecentPropMean,
  runMonteCarloSimulation,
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

test("NHL goal draws match the Gamma–Poisson predictive probability", () => {
  const context: PropSimulationContext = {
    sport: "nhl", market: "player_goals", line: 0.5, side: "Over",
    recentValues: [1, 1, 0, 1, 1, 1, 0, 0, 1, 1], discrete: true,
    countPosterior: { shape: 32.51566878122704, rate: 74.98575 },
  };
  const { shape, rate } = context.countPosterior!;
  assert.equal(buildProjectionMean(context), shape / rate);
  const predictiveHit = 1 - (rate / (rate + 1)) ** shape;
  const result = runMonteCarloSimulation(context, 100_000, { seed: 46672 });
  assert.ok(Math.abs(result.hitProbability! - predictiveHit) < 0.01);
});
