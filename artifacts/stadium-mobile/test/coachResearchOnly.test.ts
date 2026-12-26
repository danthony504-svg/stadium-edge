import assert from "node:assert/strict";
import test from "node:test";
import type { EspnGame, OddsGame, PropPoolEntry } from "../lib/api.ts";
import { coachResearchOnlyEnabled, selectResearchTicket } from "../lib/coach/researchOnly.ts";
import { researchSummaryForCards, researchRoleEvidence } from "../lib/coach/researchEvidencePresentation.ts";
import { redactPremiumPickFields } from "../lib/coachPremiumGate.ts";

const now = Date.parse("2026-12-09T19:00:00Z");
const startsAt = "2026-12-10T01:00:00Z";
const date = "2026-12-05T00:00:00Z";
const game: EspnGame = {
  id: "espn1", sport: "nba", name: "Knicks at Celtics", shortName: "NYK @ BOS",
  homeTeam: "Boston Celtics", awayTeam: "New York Knicks", homeTeamId: "2", awayTeamId: "18",
  state: "pre", status: "Scheduled", startsAt,
};
const odds: OddsGame = {
  id: "provider1", sport: "nba", homeTeam: game.homeTeam!, awayTeam: game.awayTeam!,
  commenceTime: startsAt, markets: [],
};
const prop: PropPoolEntry = {
  sport: "nba", game: "New York Knicks @ Boston Celtics", marketLabel: "Points", marketKey: "player_points",
  player: "Fixture Player", athleteId: "1", playerTeamId: "2", startsAt, eventId: "provider1",
  sportsbook: "FixtureBook", sourceUpdatedAt: new Date(now - 60_000).toISOString(),
  teamAbbr: "BOS", position: "G", line: 15.5, side: "Over", odds: -110,
};
const propsInput: Parameters<typeof selectResearchTicket>[0] = {
  now, target: 2, oddsGames: [odds], games: [game], props: [prop],
  defense: { "nba#18": { opponentMarkets: [{
    market: "player_points", sampleSize: 5, perGame: 18, firstGame: "2026-11-25",
    lastGame: date, scope: "team_allowed", source: "ESPN",
  }] } },
  history: { "Fixture Player#1": {
    recent: [20, 23, 18, 10, 19].map((PTS, index) => ({
      date: `2026-12-0${index + 1}T00:00:00Z`, stats: { PTS, MIN: "33:30" },
    })),
  } },
  injuries: {}, matchups: {}, moneylines: false, gameCap: 2, requireMix: false,
};

test("Coach remains evidence-only even with the retired simulation flag", () => {
  const prior = process.env.EXPO_PUBLIC_COACH_SIMULATION;
  try {
    delete process.env.EXPO_PUBLIC_COACH_SIMULATION;
    assert.equal(coachResearchOnlyEnabled(), true);
    process.env.EXPO_PUBLIC_COACH_SIMULATION = "1";
    assert.equal(coachResearchOnlyEnabled(), true);
  } finally {
    if (prior === undefined) delete process.env.EXPO_PUBLIC_COACH_SIMULATION;
    else process.env.EXPO_PUBLIC_COACH_SIMULATION = prior;
  }
});

test("research ticket uses verified form and matchup and reports thin evidence without model fields", () => {
  const result = selectResearchTicket(propsInput);
  assert.equal(result.picks.length, 1);
  assert.equal(result.picks[0]?.finalAiScore, undefined);
  assert.match(result.note, /Research only\. This ranking does not measure value or price\./);
  assert.equal(result.picks[0]?.odds, -110);
  assert.match(result.note, /Returned 1 of 2/);
  assert.match(result.note, /recent form 4\/5/);
  assert.match(result.note, /opponent allowance 18\/game \(5 games, ESPN\)/);
  assert.match(result.note, /33\.5 minutes\/game/);
  assert.match(result.note, /team-wide, not position-specific/);
  assert.ok(result.picks[0]?.researchEvidence?.used.some(item => item.includes("recent form 4/5")));
  const summary = researchSummaryForCards(result.note, result.picks);
  assert.match(summary, /Returned 1 of 2/);
  assert.doesNotMatch(summary, /Evidence used:/);
  assert.equal((redactPremiumPickFields(result.picks[0] as never) as {researchEvidence?: unknown}).researchEvidence, undefined);
  assert.match(result.note, /Thin evidence: no verified individual injury designation/);
  assert.doesNotMatch(result.note, /combined win|model edge/i);
});

test("research rejects stale or unbound quotes and absent exact-market evidence", () => {
  const stale = { ...prop, sourceUpdatedAt: new Date(now - 61 * 60_000).toISOString() };
  const unbound = { ...prop, eventId: "different-event" };
  const result = selectResearchTicket({ ...propsInput, props: [stale, unbound, prop], defense: {} });
  assert.equal(result.picks.length, 0);
  assert.match(result.note, /stale quote \(1\)/);
  assert.match(result.note, /unverified prop or event binding \(1\)/);
  assert.match(result.note, /opponent data unavailable \(1\)/);
});

test("alternate rungs must be fresh and cannot duplicate a player's seat", () => {
  const nearStart = new Date(now + 34 * 60_000).toISOString();
  const main = { ...prop, startsAt: nearStart };
  const alternate = { ...main, alt: true, line: 16.5, sourceUpdatedAt: new Date(now - 150_000).toISOString() };
  const result = selectResearchTicket({
    ...propsInput, games: [{ ...game, startsAt: nearStart }], oddsGames: [{ ...odds, commenceTime: nearStart }],
    props: [main, alternate, { ...alternate, sourceUpdatedAt: main.sourceUpdatedAt }],
  });
  assert.equal(result.picks.length, 1);
  assert.match(result.note, /stale quote \(1\)/);
  assert.match(result.note, /duplicate market ladder|same player exposure/);
});

test("confirmed out player cannot seat", () => {
  const result = selectResearchTicket({ ...propsInput, injuries: { nba: [{
    team: "Boston Celtics", teamAbbr: "BOS",
    entries: [{ player: prop.player, position: "G", status: "Out", description: "" }],
  }] } });
  assert.equal(result.picks.length, 0);
  assert.match(result.note, /player unavailable \(1\)/);
});

test("research moneyline requires a real book, fresh price and venue samples", () => {
  const market = { key: "h2h", outcomes: [
    { name: odds.homeTeam, price: -110, sourceUpdatedAt: prop.sourceUpdatedAt!, books: [{ book: "FixtureBook", price: -110 }] },
    { name: odds.awayTeam, price: 100, sourceUpdatedAt: prop.sourceUpdatedAt! },
  ] };
  const result = selectResearchTicket({
    ...propsInput, props: [], moneylines: true, oddsGames: [{ ...odds, markets: [market] }],
    matchups: { [prop.game]: {
      home: null, away: null, homePace: null, awayPace: null, homeStreak: null, awayStreak: null,
      homeSeason: null, awaySeason: null, homeRest: null, awayRest: null, h2h: null, lastMeeting: null,
      mlLean: null, homeVenueForm: { games: 8, record: "6-2" }, awayVenueForm: { games: 8, record: "2-6" },
    } },
  });
  assert.equal(result.picks.length, 1);
  assert.equal(result.picks[0]?.market, "Moneyline");
  assert.match(result.note, /venue wins 6\/8 versus opponent 2\/8/);
  assert.match(result.note, /team injury coverage incomplete/);
  assert.match(result.note, /unverified moneyline side or book \(1\)/);
});

test("four recent games or four opponent games do not meet the evidence minimum", () => {
  const history = propsInput.history["Fixture Player#1"]!;
  const defense = propsInput.defense["nba#18"]!;
  const shortForm = selectResearchTicket({ ...propsInput,
    history: { "Fixture Player#1": { ...history, recent: history.recent?.slice(0, 4) } },
  });
  assert.equal(shortForm.picks.length, 0);
  assert.match(shortForm.note, /fewer than 5 verified recent stat rows/);
  const shortMatchup = selectResearchTicket({ ...propsInput, defense: {
    "nba#18": { ...defense, opponentMarkets: defense.opponentMarkets?.map(row => ({ ...row, sampleSize: 4 })) },
  } });
  assert.equal(shortMatchup.picks.length, 0);
  assert.match(shortMatchup.note, /opponent matchup sample under 5 games/);
});

test("the research selector records each evidence outcome without simulation", async () => {
  const { createCandidateTracking, trackCandidateAudit } = await import("../lib/coachCandidateTracking.ts");
  const { createCoachPropAudit } = await import("../lib/coachPropAudit.ts");
  const tracking = createCandidateTracking("offline-research-request", 2);
  const audit = trackCandidateAudit(createCoachPropAudit("offline-research-request", undefined, "research"), tracking);
  const good = selectResearchTicket({ ...propsInput, audit });
  assert.equal(good.picks.length, 1);
  const report = tracking.finish(good.picks, "completed");
  assert.equal(report.rows[0]?.qualified, true);
  assert.equal(report.rows[0]?.evidencePassed, true);
  assert.equal(report.rows[0]?.disposition, "selected");
  assert.equal(report.rows[0]?.opponentEvidence?.requiredMinimum, 5);
  assert.equal(report.rows[0]?.opponentEvidence?.sampleCount, 5);
  assert.equal(report.rows[0]?.opponentEvidence?.rowLookup, "usable");
  assert.equal(report.rows[0]?.observations.some(row => row.stage === "simulation"), false);
});

test("missing pack, absent row, thin sample and mapping failure remain different ledger reasons", async () => {
  const { createCandidateTracking, trackCandidateAudit } = await import("../lib/coachCandidateTracking.ts");
  const { createCoachPropAudit } = await import("../lib/coachPropAudit.ts");
  const cases: Array<[string, Parameters<typeof selectResearchTicket>[0]]> = [
    ["pack_missing", { ...propsInput, defense: {} }],
    ["row_missing", { ...propsInput, defense: { "nba#18": { opponentMarkets: [] } } }],
    ["row_thin", { ...propsInput, defense: { "nba#18": { opponentMarkets: propsInput.defense["nba#18"]!.opponentMarkets!.map(row => ({ ...row, sampleSize: 4 })) } } }],
    ["mapping_failed", { ...propsInput, props: [{ ...prop, playerTeamId: "unbound" }] }],
  ];
  for (const [reason, input] of cases) {
    const tracking = createCandidateTracking("offline-" + reason, 2);
    const audit = trackCandidateAudit(createCoachPropAudit("offline-" + reason, undefined, "research"), tracking);
    const result = selectResearchTicket({ ...input, audit });
    assert.equal(result.picks.length, 0);
    const row = tracking.finish([], "completed").rows[0];
    assert.equal(row?.opponentEvidence?.reason, reason);
    assert.equal(row?.opponentEvidence?.requiredMinimum, 5);
    assert.equal(row?.observations.at(-1)?.reason, reason);
  }
});

test("repeated history rows cannot meet the evidence minimum", () => {
  const history = propsInput.history["Fixture Player#1"]!;
  const recent = history.recent!.slice(0, 4);
  const result = selectResearchTicket({ ...propsInput, history: {
    "Fixture Player#1": { ...history, recent: [...recent, recent[0]!] },
  } });
  assert.equal(result.picks.length, 0);
  assert.match(result.note, /fewer than 5 verified recent stat rows/);
});

test("unverified quote time is held before evidence evaluation", () => {
  const result = selectResearchTicket({ ...propsInput, props: [{ ...prop, sourceUpdatedAt: undefined }] });
  assert.equal(result.picks.length, 0);
  assert.match(result.note, /unverified quote timestamp/);
});


test("verified team abbreviation matches injury report without treating missing entries as active", () => {
  const aliasReport = { team: "Celtics Basketball Club", teamAbbr: "BOS", entries: [{ player: prop.player, position: "G", status: "Out", description: "" }] };
  const excluded = selectResearchTicket({ ...propsInput, injuries: { nba: [aliasReport] } });
  assert.equal(excluded.picks.length, 0);
  assert.match(excluded.note, /player unavailable/);
  const missing = selectResearchTicket({ ...propsInput, injuries: { nba: [{ ...aliasReport, entries: [] }] } });
  assert.match(missing.note, /not a confirmation of availability/);
  assert.doesNotMatch(missing.note, /ESPN injury designation Active/);
});

test("verified position matchup is attached to the correct research card without changing ticket seating", () => {
  const baseline = selectResearchTicket(propsInput);
  const defense = propsInput.defense["nba#18"]!;
  const input: typeof propsInput = {
    ...propsInput, defense: { "nba#18": { ...defense, positionEvidence: {
      sport: "nba", teamId: "18", state: "settled", pack: {
        source: "ESPN completed opposing player box scores", receivedAt: "2026-12-08",
        rows: [], thresholds: [{ position: "G", market: "player_points",
          games: [1, 2, 3, 4, 5].map(i => ({
            eventId: String(i), date: `2026-12-0${i}`, values: [16, 10],
          })),
        }],
      },
    } } },
  };
  const result = selectResearchTicket(input);
  assert.equal(result.picks.length, baseline.picks.length);
  assert.equal(result.picks[0]?.odds, baseline.picks[0]?.odds);
  assert.equal(result.picks[0]?.finalAiScore, undefined);
  const used = result.picks[0]?.researchEvidence?.used ?? [];
  assert.ok(used.some(item => item.includes("guards (G/PG/SG grouped): 13 points")));
  assert.ok(used.some(item => item.includes("5/10 opposing guards")));
  assert.ok(used.findIndex(item => item.includes("opponent vs guards")) < used.findIndex(item => item.includes("team-wide")));
  assert.doesNotMatch(researchSummaryForCards(result.note, result.picks), /opponent vs guards/);
  const missing = selectResearchTicket({ ...input, defense: { "nba#18": { ...defense, positionEvidence: {
    ...input.defense["nba#18"]!.positionEvidence!, state: "pending", pack: null,
  } } } });
  assert.equal(missing.picks.length, baseline.picks.length);
  assert.match(missing.note, /position-specific matchup still loading/);
});

test("verified adverse position-specific history holds candidates and cannot qualify thin form", () => {
  const prop2 = { ...prop, athleteId: "2", player: "Other Player", position: "C" };
  const history = { ...propsInput.history, "Other Player#2": propsInput.history["Fixture Player#1"]! };
  const defense = propsInput.defense["nba#18"]!;
  const withPosition = (guard: number, center: number): typeof propsInput => ({
    ...propsInput, target: 1, props: [prop, prop2], history,
    defense: { "nba#18": { ...defense, positionEvidence: {
      sport: "nba", teamId: "18", state: "settled", pack: {
        source: "ESPN completed opposing player box scores", receivedAt: "2026-12-08",
        rows: [], thresholds: [["G",guard],["C",center]].map(([position,value])=>({
          position: String(position), market: "player_points",
          games: [1,2,3,4,5].map(i=>({ eventId: String(i), date: "2026-12-0"+i, values: [Number(value)] })),
        })),
      },
    } } },
  });
  assert.match(selectResearchTicket(withPosition(10,20)).picks[0]!.pick, /Other Player/);
  assert.match(selectResearchTicket(withPosition(20,10)).picks[0]!.pick, /Fixture Player/);
  const thin = withPosition(10,20);
  thin.history = { ...history, "Other Player#2": { recent: history["Other Player#2"].recent!.slice(0,4) } };
  const held = selectResearchTicket(thin);
  assert.equal(held.picks.length,0);
  assert.match(held.note,/verified position matchup conflicts with selected side/);
});

test("verified NFL offensive snaps include observed zeros, source and sample; malformed data never invents snaps", () => {
  const rows = ["0", "45", "54"].map(x=>({ stats: { nflverseOffenseSnaps: x }, minutes: null }));
  const present = researchRoleEvidence("nfl","player_receptions",rows,new Set());
  assert.match(present.used.join(" "), /33.0 offensive snaps\/game \(3 games\).*nflverse/);
  assert.deepEqual(present.thin, []);
  const invalid = researchRoleEvidence("nfl","player_receptions",rows.map(r=>({ ...r, stats: { nflverseOffenseSnaps: "unknown", receivingTargets: "4" } })),new Set());
  assert.match(invalid.used.join(" "), /4.0 receiving targets/);
  assert.match(invalid.thin.join(" "), /verified snap counts unavailable/);
});
