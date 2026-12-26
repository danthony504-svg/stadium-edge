import assert from "node:assert/strict";
import test from "node:test";
import { selectResearchTicket, researchPropCap } from "../lib/coach/researchOnly.ts";
import { createCoachPropAudit } from "../lib/coachPropAudit.ts";
import { createCandidateTracking, trackCandidateAudit } from "../lib/coachCandidateTracking.ts";
import { researchEventBindings, verifiedResearchPropBinding } from "../lib/coach/researchBindings.ts";
import type { EspnGame, OddsGame, PropPoolEntry } from "../lib/api.ts";
import { resolveCoachRequestMarketPolicy, RESEARCH_COLLEGE_HELD_NOTE } from "../lib/coach/researchCollegeRequest.ts";
import { propBoardGamesForScope } from "../lib/coach/propPoolPolicy.ts";
import { resolveImmutableAskSportScope, filterPoolByAllowedSports } from "../lib/coachAskSportScope.ts";
import { filterPropPoolByAskMarkets } from "../lib/coachAskMarketFilter.ts";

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

function scopedResearchRequest(input: ResearchInput, ask: string): ResearchInput {
  const policy = resolveCoachRequestMarketPolicy(ask, [], true);
  assert.equal(policy.legacyCollegeBlock, false);
  assert.equal(policy.researchHeldOnly, false);
  const scope = { allowedSports: resolveImmutableAskSportScope({ askText: ask, boardSports: input.oddsGames.map(g => g.sport) }) };
  const oddsGames = filterPoolByAllowedSports(input.oddsGames, scope);
  const propGames = new Set(propBoardGamesForScope(oddsGames, policy).map(game => game.id));
  const props = filterPropPoolByAskMarkets(input.props.filter(row => propGames.has(row.eventId!)),
    policy.constraint.allowedMarketKeys, policy.constraint);
  return { ...input, oddsGames, props, moneylines: policy.moneylines, includeProps: !policy.gameLinesOnly, requireMix: policy.requireMix };
}

for (const target of [5, 8, 10, 15]) {
  test(`bare ${target}-leg college research loads verified props and never invokes the legacy hold (synthetic)`, () => {
    const ask = `${target} leg college football`;
    const policy = resolveCoachRequestMarketPolicy(ask, [], true);
    assert.equal(policy.gameLinesOnly, false);
    assert.equal(policy.allowNcaafPlayerProps, true);
    assert.equal(policy.moneylines, true);
    // NFL decoy: the actual immutable league policy must keep it out.
    const input = scopedResearchRequest(fixture(["ncaaf", "ncaaf", "ncaaf", "ncaaf", "nfl"], target), ask);
    assert.equal(input.oddsGames.length, 4);
    assert.ok(input.props.every(row => row.sport === "ncaaf"));
    check(input, target, Math.ceil(target / 4));
  });
}
test("legacy college simulation guard remains; research respects aliases, no-prop and named-market scopes", () => {
  for (const ask of ["8 leg CFB", "8 leg NCAAF", "8 leg college", "8 leg collage football"]) {
    assert.equal(resolveCoachRequestMarketPolicy(ask, [], false).legacyCollegeBlock, true);
    const research = resolveCoachRequestMarketPolicy(ask, [], true);
    assert.equal(research.legacyCollegeBlock, false);
    assert.equal(research.allowNcaafPlayerProps, true);
    assert.equal(research.moneylines, true);
  }
  for (const ask of ["8 leg college football moneylines only", "8 leg CFB no player props", "8 leg NCAAF game lines only", "8 leg NCAAF no totals"]) {
    const policy = resolveCoachRequestMarketPolicy(ask, [], true);
    assert.equal(policy.gameLinesOnly, true, ask);
    assert.equal(policy.allowNcaafPlayerProps, false, ask);
    assert.equal(policy.moneylines, true, ask);
    assert.equal(policy.researchCollegeHeldOnly, false, ask);
  }
  const props = resolveCoachRequestMarketPolicy("8 leg college football receiving yards", [], true);
  assert.equal(props.constraint.propsOnly, true);
  assert.equal(props.moneylines, false);
  assert.deepEqual(props.constraint.allowedMarketKeys, ["player_reception_yds"]);
  assert.equal(props.allowNcaafPlayerProps, true);
  assert.equal(resolveCoachRequestMarketPolicy("8 leg NFL", [], true).allowNcaafPlayerProps, false);
});
test("explicit held college markets do not fall through to other markets", () => {
  for (const ask of ["8 leg college football spreads", "8 leg CFB totals", "8 leg NCAAF team props",
    "8 leg CFB first half moneylines", "8 leg college football Q1", "8 leg college football over/under"]) {
    const policy = resolveCoachRequestMarketPolicy(ask, [], true);
    assert.equal(policy.researchCollegeHeldOnly, true, ask);
    assert.equal(policy.moneylines, false, ask);
    assert.equal(policy.allowNcaafPlayerProps, false, ask);
  }
  assert.match(RESEARCH_COLLEGE_HELD_NOTE, /held in research mode/);
});
function moneylineFixture(target: number, games: number, players = 0, sport: Sport = "ncaaf") {
  const input = fixture(Array(games).fill(sport), target, players);
  for (const odds of input.oddsGames) {
    const sourceUpdatedAt = new Date(now - 60_000).toISOString();
    odds.markets = ["h2h", "spreads", "totals", "h2h_h1"].map(key => ({ key, outcomes: [
      { name: odds.homeTeam, price: -110, sourceUpdatedAt, books: [{ book: "FixtureBook", price: -110 }] },
      { name: odds.awayTeam, price: 100, sourceUpdatedAt, books: [{ book: "FixtureBook", price: 100 }] },
    ] }));
    input.matchups[odds.awayTeam + " @ " + odds.homeTeam] = {
      home: null, away: null, homePace: null, awayPace: null, homeStreak: null, awayStreak: null,
      homeSeason: null, awaySeason: null, homeRest: null, awayRest: null, h2h: null, lastMeeting: null,
      mlLean: null, homeVenueForm: { games: 5, record: "5-0" }, awayVenueForm: { games: 5, record: "0-5" },
    };
  }
  return input;
}
test("college full-game moneylines use five-game venue evidence; posted spreads, totals and periods remain held", () => {
  const input = scopedResearchRequest(moneylineFixture(8, 8, 2), "8 leg CFB moneylines only");
  assert.equal(input.props.length, 0);
  const result = selectResearchTicket(input);
  assert.equal(result.picks.length, 8);
  assert.ok(result.picks.every(p => p.market === "Moneyline" && p.sport === "ncaaf"));
  const thin = scopedResearchRequest(moneylineFixture(1, 1), "1 leg CFB moneylines only");
  Object.values(thin.matchups)[0]!.homeVenueForm = { games: 4, record: "4-0" };
  assert.equal(selectResearchTicket(thin).picks.length, 0);
  const stale = scopedResearchRequest(moneylineFixture(1, 1), "1 leg CFB moneylines only");
  stale.oddsGames[0]!.markets[0]!.outcomes.forEach(outcome => { outcome.sourceUpdatedAt = date(10); });
  assert.equal(selectResearchTicket(stale).picks.length, 0);
});
test("college evidence-only mix works without filler when posted rows are insufficient", () => {
  const input = scopedResearchRequest(moneylineFixture(8, 4, 1), "8 leg college football");
  const result = selectResearchTicket(input);
  assert.equal(result.picks.length, 8);
  assert.equal(result.picks.filter(p => p.market === "Moneyline").length, 4);
  assert.equal(result.picks.filter(p => p.isProp).length, 4);
  const thin = scopedResearchRequest(fixture(["ncaaf"], 15), "15 leg college football");
  assert.equal(check(thin, 6, 6).picks.length, 6);
  const unavailable = scopedResearchRequest(fixture(["ncaaf"], 8), "8 leg college football");
  unavailable.history = {};
  assert.equal(selectResearchTicket(unavailable).picks.length, 0);
});


// Every sport shares one request policy. Explicit exclusions are not positive
// market requests, and a held market isn't permission to substitute a different
// supported market. These fixtures contain NO live odds or simulation.
const supportedSports = [...Object.keys(configs), "ufc", "tennis"];
const cases = [
  ["", true, true, false],
  ["no over/under", true, false, false],
  ["excluding totals", true, false, false],
  ["no spreads or totals", true, false, false],
  ["no spreads or ML", false, true, false],
  ["no ML", false, true, false],
  ["excluding ML", false, true, false],
  ["without spreads, totals and ML", false, true, false],
  ["spreads with props", false, true, false],
  ["totals with props", false, true, false],
  ["team props with player props", false, true, false],
  ["moneylines and player props", true, true, true],
  ["mix ML with player props", true, true, true],
  ["ML only", true, false, false],
  ["game lines only", true, false, false],
  ["player props only", false, true, false],
  ["player props no totals", false, true, false],
  ["no player props", true, false, false],
  ["no team props", true, true, false],
  ["no ML or player props", false, false, false],
  ["spreads only", false, false, false],
  ["totals only", false, false, false],
  ["team props only", false, false, false],
  ["first half moneylines", false, false, false],
  ["moneylines and spreads", true, false, false],
  ["puck lines", false, false, false],
  ["run lines", false, false, false],
  ["double chance", false, false, false],
  ["BTTS", false, false, false],
] as const;
for (const sport of supportedSports) {
  test(`${sport}: ${cases.length} positive, negative, mixed and held market intents`, () => {
    for (const [suffix, moneylines, includeProps, requireMix] of cases) {
      const ask = `8 leg ${sport} ${suffix}`.trim();
      const p = resolveCoachRequestMarketPolicy(ask, [], true);
      assert.equal(p.moneylines, moneylines, ask);
      assert.equal(!p.gameLinesOnly, includeProps, ask);
      assert.equal(p.requireMix, requireMix, ask);
      assert.equal(p.researchHeldOnly, !moneylines && !includeProps, ask);
      assert.equal(p.legacyCollegeBlock, false, ask);
      assert.deepEqual(resolveImmutableAskSportScope({ askText: ask, boardSports: supportedSports }), [sport], ask);
    }
  });
}

for (const sport of Object.keys(configs) as Sport[]) {
  for (const target of [5, 8, 10, 15]) {
    test(`${sport}: ${target}-leg scoped evidence-only delivery, decoy sport excluded`, () => {
      const decoy = sport === "nba" ? "nfl" : "nba";
      const input = scopedResearchRequest(fixture([sport, sport, sport, sport, decoy], target), `${target} leg ${sport}`);
      assert.ok(input.props.every(row => row.sport === sport));
      assert.equal(input.oddsGames.length, 4);
      check(input, target, Math.ceil(target / 4));
    });
  }
  test(`${sport}: actual selector respects no ML, held market plus props, ML plus named props`, () => {
    for (const suffix of ["no ML", "without spreads, totals and ML", "team props with player props", "spreads with props", "totals with props"]) {
      const input = scopedResearchRequest(moneylineFixture(5, 5, 2, sport), `5 leg ${sport} ${suffix}`);
      const result = selectResearchTicket(input);
      assert.equal(result.picks.length, 5, suffix);
      assert.ok(result.picks.every(p => p.isProp && p.sport === sport), suffix);
    }
    const input = scopedResearchRequest(moneylineFixture(5, 5, 2, sport), `5 leg ${sport} ML and ${configs[sport][4]}`);
    const picks = selectResearchTicket(input).picks;
    assert.equal(picks.length, 5);
    assert.ok(picks.some(p => p.isProp));
    assert.ok(picks.some(p => p.market === "Moneyline"));
    assert.ok(picks.every(p => p.sport === sport && (!p.isProp || p.propMarketKey === configs[sport][0])));
  });
  test(`${sport}: moneyline-only uses verified venue form and no alternate market substitutions`, () => {
    const input = scopedResearchRequest(moneylineFixture(5, 5, 2, sport), `5 leg ${sport} ML only`);
    assert.equal(input.props.length, 0);
    assert.equal(selectResearchTicket(input).picks.length, 5);
    assert.ok(selectResearchTicket(input).picks.every(p => p.market === "Moneyline"));
    input.matchups = {};
    assert.equal(selectResearchTicket(input).picks.length, 0);
  });
  test(`${sport}: thin, stale and absent evidence stays blocked`, () => {
    const input = scopedResearchRequest(fixture([sport], 5), `5 leg ${sport} player props`);
    for (const h of Object.values(input.history)) h.recent = (h.recent ?? []).slice(0, 4);
    assert.equal(selectResearchTicket(input).picks.length, 0);
    const stale = scopedResearchRequest(fixture([sport], 5), `5 leg ${sport} player props`);
    for (const row of stale.props) row.sourceUpdatedAt = date(10);
    assert.equal(selectResearchTicket(stale).picks.length, 0);
    const noOpponent = scopedResearchRequest(fixture([sport], 5), `5 leg ${sport} player props`);
    noOpponent.defense = {};
    assert.equal(selectResearchTicket(noOpponent).picks.length, 0);
  });
}

for (const sport of ["ufc", "tennis"]) {
  test(`${sport}: no unverified picks when the individual-sport fixture has no venue evidence`, () => {
    const input = moneylineFixture(5, 5);
    // Individual-sport events are not assumed to have team venue histories.
    // Exercise the real binding/selector with missing data, not fabricated
    // positive venue form or a pretend live provider response.
    input.games = input.games.map(g => ({ ...g, sport }));
    input.oddsGames = input.oddsGames.map(g => ({ ...g, sport }));
    input.matchups = {};
    const scoped = scopedResearchRequest(input, `5 leg ${sport}`);
    assert.equal(scoped.oddsGames.length, 5);
    assert.equal(selectResearchTicket(scoped).picks.length, 0);
  });
}

test("individual sport period and method requests cannot be silently replaced with match moneylines", () => {
  for (const ask of ["5 leg tennis first set moneylines", "5 leg tennis set winner", "5 leg UFC method of victory", "5 leg UFC first round moneylines"]) {
    const p = resolveCoachRequestMarketPolicy(ask, [], true);
    assert.equal(p.researchHeldOnly, true, ask);
    assert.equal(p.moneylines, false, ask);
  }
});

test("MLB total bases stays a named player market, not a held game total", () => {
  const single = resolveCoachRequestMarketPolicy("5 leg MLB total bases", [], true);
  assert.equal(single.moneylines, false);
  assert.equal(single.gameLinesOnly, false);
  assert.equal(single.heldMarketRequested, false);
  assert.deepEqual(single.constraint.allowedMarketKeys, ["batter_total_bases"]);
  const mixed = resolveCoachRequestMarketPolicy("5 leg MLB ML and total bases", [], true);
  assert.equal(mixed.moneylines, true);
  assert.equal(mixed.requireMix, true);
  assert.deepEqual(mixed.constraint.allowedMarketKeys, ["batter_total_bases"]);
  const held = resolveCoachRequestMarketPolicy("5 leg MLB totals and total bases", [], true);
  assert.equal(held.moneylines, false);
  assert.equal(held.heldMarketRequested, true);
  assert.deepEqual(held.constraint.allowedMarketKeys, ["batter_total_bases"]);
});
