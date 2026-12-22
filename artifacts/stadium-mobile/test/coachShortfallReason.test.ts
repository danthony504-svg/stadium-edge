import test from "node:test";
import assert from "node:assert/strict";
import { countLoadedPregameGames, describeShortfall } from "../lib/coachShortfallReason.ts";
import { createCoachPropBoardHealth, propBoardPauseMessage } from "../lib/coachPropBoardHealth.ts";
import { filterBettableOddsGames } from "../lib/slate.ts";

test("empty when ticket filled", () => {
  assert.equal(describeShortfall({ requested: 7, delivered: 7 }), "");
});
test("no props loaded", () => {
  const t = describeShortfall({ requested: 10, delivered: 1, propPoolSize: 0 });
  assert.match(t, /No player props were loaded/);
});
test("prop reasons sorted and counted, nothing invented", () => {
  const t = describeShortfall({ requested: 10, delivered: 2, propPoolSize: 400,
    propCounts: { quality_confidence_floor: 300, opponent_evidence_missing: 40, unknown_key: 9, not_simulated_in_this_request: 50 },
    gameLineRejections: ["moneyline edge above calibration guard 3"], gameLinesHeld: 128 });
  assert.match(t, /400 in the prop pool\. Of the sides reviewed: 300 below the confidence floor; 40 missing opponent evidence\./);
  assert.doesNotMatch(t, /unknown_key|not simulated/);
  assert.match(t, /Game lines: moneyline edge above calibration guard 3/);
  assert.match(t, /128 spread and total lines are held/);
});
test("no recognized rejection does not claim props failed the bar", () => {
  const t = describeShortfall({ requested: 5, delivered: 1, propPoolSize: 5,
    propCounts: { selected: 1, not_simulated_in_this_request: 4, qualified_not_selected: 2 } });
  assert.doesNotMatch(t, /none cleared|ticket limits/);
  assert.match(t, /No rejection reasons were recorded/);
});
test("existing warning replaces the generic props line", () => {
  const t = describeShortfall({ requested: 7, delivered: 0, propPoolSize: 0, propWarning: "Prop odds are still loading." });
  assert.match(t, /Prop odds are still loading/);
  assert.doesNotMatch(t, /No player props were loaded/);
});

test("exact funnels share a single heading with cache and rejection reasons", () => {
  const cases = [
    { name: "all-zero", rows: [0, 0, 0, 0], misses: 0, extra: "",
      line: "0 raw rows received → 0 priced → 0 matched → 0 prop rows eligible for evaluation." },
    { name: "cache miss", rows: [0, 0, 0, 0], misses: 1,
      extra: "- The server reported a prop cache miss for 1 event.\n",
      line: "0 raw rows received → 0 priced → 0 matched → 0 prop rows eligible for evaluation." },
    { name: "unmatched", rows: [3, 2, 0, 0], misses: 0, extra: "",
      line: "3 raw rows received → 2 priced → 0 matched → 0 prop rows eligible for evaluation." },
    { name: "normal short", rows: [12, 10, 8, 6], misses: 0, extra: "",
      line: "12 raw rows received → 10 priced → 8 matched → 6 prop rows eligible for evaluation.",
      reasons: "\n- Of the sides reviewed: 2 below the confidence floor." },
  ] as const;
  for (const c of cases) {
    const [rawRows, pricedRows, matchedRows, eligibleRows] = c.rows;
    const note = describeShortfall({
      requested: 8, delivered: c.name === "normal short" ? 3 : 0,
      propFunnel: { exact: true, events: [], totals: { rawRows, pricedRows, matchedRows,
        eligibleRows, cacheMissEvents: c.misses, eventsWithProps: Number(pricedRows > 0) } },
      propPoolSize: eligibleRows, propCounts: eligibleRows ? { quality_confidence_floor: 2 } : undefined,
      propWarning: c.misses ? "Prop odds are still loading." : undefined,
    });
    assert.equal(note, `Why it came up short:\n${c.extra}- Player prop funnel (rows): ${c.line}${"reasons" in c ? c.reasons : ""}`, c.name);
  }
});

test("partial funnel counts stay out of the short-ticket note", () => {
  const note = describeShortfall({
    requested: 8, delivered: 1,
    propFunnel: { exact: false, events: [], totals: { rawRows: 12, pricedRows: 9, matchedRows: 8,
      eligibleRows: 0, cacheMissEvents: 0, eventsWithProps: 1 } },
    gameLineRejections: ["price outside quality floor 1", "price outside quality floor 1"],
  });
  assert.doesNotMatch(note, /raw rows|No player props/);
  assert.equal(note.match(/price outside quality floor 1/g)?.length, 1);
});

test("short tickets show the exact rate-limited side count even outside the top four reasons", () => {
  const input = {
    requested: 8, delivered: 2, propPoolSize: 100,
    propCounts: {
      simulation_rate_limited: 3,
      quality_confidence_floor: 20,
      quality_grade_floor: 15,
      quality_non_positive_edge: 10,
      opponent_evidence_missing: 5,
    },
  };
  const note = describeShortfall(input);
  assert.match(note, /^Why it came up short:\n- Coach hit a temporary limit while checking player props\. Some props weren't evaluated\. Try again in a minute\. Player prop sides affected: 3\./);
  assert.doesNotMatch(note, /simulation service was busy/);
  assert.equal(describeShortfall({ ...input, delivered: 8 }), "");
  assert.doesNotMatch(describeShortfall({ ...input, includeProps: false }), /temporary limit/);
});

test("shortfall counts zero, one, and several distinct priced pregame games in scope", () => {
  const game = (id: string, sport = "nba", hoursAway = 2, price = -110) => ({
    id, sport, homeTeam: "Home", awayTeam: "Away",
    commenceTime: new Date(Date.now() + hoursAway * 3_600_000).toISOString(),
    markets: [{ key: "h2h", outcomes: [{ name: "Home", price }] }],
  });
  const excluded = [game("other", "nhl"), game("past", "nba", -1),
    game("outside", "nba", 49), game("unpriced", "nba", 2, 0)];
  const inScope = [game("first"), game("second"), game("third")];
  const sports = ["nba"];
  for (const count of [0, 1, 2, 3]) {
    const games = countLoadedPregameGames(
      filterBettableOddsGames([...excluded, ...inScope.slice(0, count), ...inScope.slice(0, Math.min(1, count))]),
      sports,
    );
    assert.equal(games, count);
    const input = { requested: 9, delivered: 0, pregameBoard: { games, sports, maxLegsPerGame: 4 } };
    const line = `Only ${count} NBA ${count === 1 ? "game" : "games"} on the board in the next 48 hours.`;
    assert.equal(describeShortfall(input).includes(line), count < 3);
    assert.equal(describeShortfall({ ...input, delivered: 9 }), "");
  }
  assert.doesNotMatch(describeShortfall({ requested: 9, delivered: 0 }), /next 48 hours/);
});

test("a prop cache miss with no priced props does not imply a restart", () => {
  const board = createCoachPropBoardHealth();
  board.noteEvent(true, false);
  assert.equal(propBoardPauseMessage(board.snapshot()),
    "Prop odds were not loaded for this board. Try again in a minute.");
  board.noteEvent(false, true);
  assert.equal(propBoardPauseMessage(board.snapshot()), "");
});
