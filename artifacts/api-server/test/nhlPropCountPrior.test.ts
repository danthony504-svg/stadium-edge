import assert from "node:assert/strict";
import { test } from "node:test";
import { nhlCountPriorMarket, nhlPriorsFromCareerStats, nhlRoleChange } from "../src/lib/nhlPropCountPrior.ts";

test("NHL prior excludes the current season and uses an aggregate for a traded player", () => {
  const row = (year: number, games: number, goals: number, teamId?: string) => ({
    season: { year }, teamId, position: "LW", stats: [String(games), String(goals)],
  });
  const regular = {
    displayName: "Regular Season ",
    names: ["games", "goals"],
    statistics: [
      row(2027, 29, 20, "17"), row(2026, 70, 21, "17"),
      row(2022, 50, 10, "10"), row(2022, 20, 8, "17"), row(2022, 70, 18),
      row(2021, 520, 126, "10"),
    ],
  };
  const source = { filters: [{ name: "seasontype", value: "2" }], categories: [regular] };
  const prior = nhlPriorsFromCareerStats(source, 2027).player_goals;
  assert.ok(prior);
  assert.equal(prior.rate, 45.98575);
  assert.ok(Math.abs(prior.shape / prior.rate - 0.2721640678085503) < 1e-9);
  const changedCurrent = { ...source, categories: [{ ...regular, statistics: [
    row(2027, 29, 100, "17"), ...regular.statistics.slice(1),
  ] }]};
  assert.deepEqual(nhlPriorsFromCareerStats(changedCurrent, 2027).player_goals, prior);
  assert.deepEqual(nhlPriorsFromCareerStats({ ...source, filters: [{ name: "seasontype", value: "3" }] }, 2027), {});
  assert.equal(nhlCountPriorMarket("player_goals_alternate"), "player_goals");
  assert.equal(nhlCountPriorMarket("player_shots_on_goal"), undefined);
});

test("role warning compares verified five-game ice time with prior season", () => {
  const games = Array.from({ length: 5 }, () => ({ stats: { "TOI/G": "21:00" } }));
  assert.deepEqual(nhlRoleChange(games, 16), { recentMinutes: 21, priorSeasonMinutes: 16 });
  assert.equal(nhlRoleChange(games, 20), undefined);
  assert.equal(nhlRoleChange(games.slice(0, 4), 16), undefined);
});
