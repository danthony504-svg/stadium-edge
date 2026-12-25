import assert from "node:assert/strict";
import test from "node:test";
import { selectResearchTicket, researchPropCap } from "../lib/coach/researchOnly.ts";
import { createCoachPropAudit } from "../lib/coachPropAudit.ts";
import { createCandidateTracking, trackCandidateAudit } from "../lib/coachCandidateTracking.ts";
import { researchEventBindings, verifiedResearchPropBinding } from "../lib/coach/researchBindings.ts";
import type { EspnGame, OddsGame, PropPoolEntry } from "../lib/api.ts";

type ResearchInput = Parameters<typeof selectResearchTicket>[0];
const now = Date.now();
const startsAt = new Date(now + 3 * 3600_000).toISOString();
const date = (i: number) => new Date(now - (i + 1) * 86400_000).toISOString();
const configs = {
  nba: ["player_points", "PTS", 20, 15.5, "Points"],
  wnba: ["player_points", "PTS", 20, 15.5, "Points"],
  ncaab: ["player_points", "PTS", 20, 15.5, "Points"],
  nfl: ["player_reception_yds", "receivingYards", 70, 50.5, "Receiving Yards"],
  ncaaf: ["player_reception_yds", "receivingYards", 70, 50.5, "Receiving Yards"],
  nhl: ["player_shots_on_goal", "SOG", 4, 2.5, "Shots on Goal"],
  mlb: ["batter_hits", "H", 3, 1.5, "Hits"],
  soccer: ["player_shots", "SH", 4, 2.5, "Shots"],
} as const;
type Sport = keyof typeof configs;

function fixture(sports: Sport[], target: number, playersPerGame = 8, realTeams?: [string, string, string, string]): ResearchInput {
  const games: EspnGame[] = [], oddsGames: OddsGame[] = [], props: PropPoolEntry[] = [];
  const history: ResearchInput["history"] = {}, defense: ResearchInput["defense"] = {};
  for (const [i, sport] of sports.entries()) {
    const [market, stat, value, line, label] = configs[sport];
    const suffix = String.fromCharCode(65 + i);
    const [home, away, homeAbbr, awayAbbr] = realTeams ?? ["Fixture HX" + suffix, "Opponent AX" + suffix, "HX" + suffix, "AX" + suffix];
    const id = "provider-" + i, homeTeamId = String(i * 2 + 100), awayTeamId = String(i * 2 + 101);
    const game = away + " @ " + home;
    games.push({ id: "espn-" + i, sport, homeTeam: home, awayTeam: away, homeTeamId, awayTeamId, homeAbbr, awayAbbr,
      startsAt, state: "pre", status: "Scheduled", name: game, shortName: awayAbbr + " @ " + homeAbbr });
    oddsGames.push({ id, sport, homeTeam: home, awayTeam: away, commenceTime: startsAt, markets: [] });
    defense[sport + "#" + awayTeamId] = { opponentMarkets: [{
      market, sampleSize: 5, perGame: value, firstGame: date(4), lastGame: date(0), scope: "team_allowed", source: "ESPN",
    }] };
    for (let j = 0; j < playersPerGame; j++) {
      const athleteId = String(100000 + i * playersPerGame + j), player = "Fixture Player " + athleteId;
      history[player + "#" + athleteId] = { recent: Array.from({ length: 5 }, (_, k) => ({ date: date(k), stats: { [stat]: value, MIN: "33:30" } })) };
      for (const [rung, alt] of [[line, false], [line + 0.5, true]] as const) for (const side of ["Over", "Under"] as const) {
        props.push({ sport, game, marketLabel: label, marketKey: market, player, athleteId, playerTeamId: homeTeamId,
          startsAt, eventId: id, sportsbook: "FixtureBook", sourceUpdatedAt: new Date(now - 60_000).toISOString(),
          teamAbbr: homeAbbr, position: "G", line: rung, side, odds: -110, alt });
      }
    }
  }
  return { now, target, games, oddsGames, props, history, defense, injuries: {}, matchups: {}, moneylines: false, gameCap: null, requireMix: false };
}
function check(input: ResearchInput, expected: number, cap: number) {
  const tracker = createCandidateTracking("offline-fill", input.target);
  const audit = trackCandidateAudit(createCoachPropAudit("offline-fill", work => work(), "research"), tracker);
  for (const row of input.props) {
    // A production audit observes the exact posted quote before qualification.
    // Selection issues are checked separately below.
    const pick = { game: row.game, market: row.marketLabel, pick: row.player + " " + row.side + " " + row.line + " " + row.marketLabel,
      odds: row.odds, isProp: true, sport: row.sport ?? "", athleteId: row.athleteId, player: row.player,
      propMarketKey: row.marketKey, propSide: row.side, propLine: row.line, eventId: row.eventId, sportsbook: row.sportsbook, teamAbbr: row.teamAbbr,
      startsAt: row.startsAt, sourceUpdatedAt: row.sourceUpdatedAt };
    audit.observe(pick, "posted", "posted");
  }
  const result = selectResearchTicket({ ...input, audit });
  assert.equal(result.picks.length, expected);
  assert.equal(new Set(result.picks.map(pick => pick.sport + "#" + pick.athleteId)).size, expected);
  const counts = new Map<string, number>();
  for (const pick of result.picks) {
    assert.deepEqual(audit.deliveryIssues(pick), []);
    const bound = input.oddsGames.find(o => o.id === pick.eventId);
    const game = input.games.find(g => g.sport === pick.sport && g.homeTeam === bound?.homeTeam && g.awayTeam === bound?.awayTeam);
    assert.ok(game);
    const key = game.sport + "#" + game.id;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.ok([...counts.values()].every(n => n <= cap));
  const tracked = tracker.finish(result.picks, "completed");
  assert.equal(tracked.rows.filter(r => r.disposition === "selected").length, expected);
  assert.equal(tracked.omittedObservations, 0);
  assert.ok(tracked.rows.every(r => r.observations.every(o => o.stage !== "simulation")));
  return result;
}
for (const sport of Object.keys(configs) as Sport[]) {
  test(sport + " honors dynamic ceiling on exact evidence", () => {
    const result = check(fixture([sport], 15), 6, 6);
    assert.match(result.note, /Per-game prop limit: 6/);
    assert.match(result.note, /Some legs share a game/);
  });
}
test("15 NFL legs across four games with distinct players", () => { check(fixture(["nfl", "nfl", "nfl", "nfl"], 15), 15, 4); });
test("15 legs across eight games", () => { check(fixture(Array(8).fill("nba"), 15, 6), 15, 2); });
test("30 selector seats across eight sports", () => {
  const sports = Object.keys(configs) as Sport[];
  check(fixture([...sports, ...sports], 30, 6), 30, 2);
});
test("verified Lakers roster seats full and abbreviated team labels without false audit mismatch", () => {
  const input = fixture(["nba"], 2, 2, ["Los Angeles Lakers", "Boston Celtics", "LAL", "BOS"]);
  check(input, 2, 2);
  check({ ...input, props: input.props.map(r => ({ ...r, game: "BOS @ LAL" })) }, 2, 2);
});
test("wrong team ID, wrong event label, wrong kickoff and contradictory official abbreviation fail closed", () => {
  const input = fixture(["nba"], 2, 2, ["Los Angeles Lakers", "Boston Celtics", "LAL", "BOS"]);
  const bindings = researchEventBindings(input.oddsGames, input.games, now);
  const row = input.props[0]!;
  for (const bad of [{ ...row, playerTeamId: "wrong" }, { ...row, game: "Houston Rockets @ Miami Heat" },
    { ...row, startsAt: new Date(now + 4 * 3600_000).toISOString() }, { ...row, teamAbbr: "BOS" }]) {
    assert.equal(verifiedResearchPropBinding(bad, bindings), undefined);
    const result = selectResearchTicket({ ...input, props: [bad] });
    assert.equal(result.picks.length, 0);
    assert.match(result.note, /unverified prop or event binding/);
  }
});
test("ambiguous binding, including duplicate candidate with missing IDs, fails closed", () => {
  const input = fixture(["nba"], 2, 2);
  for (const other of [{ ...input.games[0]!, id: "duplicate" }, { ...input.games[0]!, id: "duplicate", homeTeamId: null }]) {
    const result = selectResearchTicket({ ...input, games: [...input.games, other] });
    assert.equal(result.picks.length, 0);
  }
});
test("aliases and multiple provider IDs for one ESPN event do not expand the ceiling", () => {
  const input = fixture(["nba"], 15, 8, ["Los Angeles Lakers", "Boston Celtics", "LAL", "BOS"]);
  const alternateId = "provider-alias";
  const oddsGames = [...input.oddsGames, { ...input.oddsGames[0]!, id: alternateId }];
  const props = input.props.map((row, i) => i % 8 < 4 ? row : { ...row, eventId: alternateId, game: "BOS @ LAL" });
  const result = check({ ...input, props, oddsGames }, 6, 6);
  assert.match(result.note, /Per-game prop limit: 6/);
});
test("explicit lower cap and configurable ceiling are respected", () => {
  const name = "EXPO_PUBLIC_COACH_PER_GAME_PROP_CEILING";
  const previous = process.env[name];
  try {
    delete process.env[name];
    assert.equal(researchPropCap(15, 4), 4);
    assert.equal(researchPropCap(15, 1), 6);
    assert.equal(researchPropCap(15, 1, 15), 6);
    assert.equal(researchPropCap(15, 1, 3), 3);
    process.env[name] = "4";
    assert.equal(researchPropCap(15, 1), 4);
    check(fixture(["nba"], 15), 4, 4);
    process.env[name] = "-1";
    assert.equal(researchPropCap(15, 1), 6);
  } finally {
    if (previous === undefined) delete process.env[name]; else process.env[name] = previous;
  }
});

for (const target of [5, 10, 15, 30]) {
  test(`research ledger reconciles ${target} requested seats and every screened side (synthetic)`, () => {
    const input = fixture(Array.from({length:8},()=> "nba" as const),target,8);
    const tracker = createCandidateTracking("offline-accounting-"+target,target);
    const audit = trackCandidateAudit(createCoachPropAudit("offline-accounting-"+target, work=>work(),"research"),tracker);
    const result=selectResearchTicket({...input,audit});
    assert.equal(result.picks.length,target);
    const report=tracker.finish(result.picks,"completed");
    assert.equal(report.rows.length,input.props.length);
    assert.equal(report.rows.filter(r=>r.disposition==="selected").length,target);
    assert.equal(report.rows.filter(r=>r.qualified).length,input.props.length/2);
    assert.equal(report.rows.filter(r=>!r.qualified && r.disposition==="excluded").length + report.rows.filter(r=>r.qualified).length,input.props.length);
    assert.equal(report.omittedObservations,0);
  });
}
