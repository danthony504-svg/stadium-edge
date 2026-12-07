import assert from "node:assert/strict";
import test from "node:test";
import { coachQuoteAgeLabel, coachQuoteMaxAgeMinutes, coachQuoteRejection, quoteAgeMinutes } from "./quoteFreshness.ts";

test("main, prop, alternate and period quotes have distinct freshness policies", () => {
  assert.equal(coachQuoteMaxAgeMinutes("Moneyline"), 5);
  assert.equal(coachQuoteMaxAgeMinutes("Points", true), 3);
  assert.equal(coachQuoteMaxAgeMinutes("Points", true, true), 2);
  assert.equal(coachQuoteMaxAgeMinutes("Q1 spread"), 2);
});
test("card copy distinguishes a current, expired and unknown timestamp", () => {
  const now = Date.parse("2026-12-06T18:57:00Z");
  assert.equal(quoteAgeMinutes("2026-12-06T18:55:00Z", now), 2);
  assert.match(coachQuoteAgeLabel("2026-12-06T18:56:30Z", 3, now), /Odds age <1 min/);
  assert.match(coachQuoteAgeLabel("2026-12-06T18:54:30Z", 2, now), /Odds expired/);
  assert.equal(coachQuoteAgeLabel(undefined, 2, now), "Odds age unavailable");
});

test("quote limits follow the 4-hour and hourly tiers until the final hour", () => {
  const now = Date.parse("2026-12-06T18:00:00Z");
  const start = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  assert.equal(coachQuoteMaxAgeMinutes("Moneyline", false, false, start(1441), now), 240);
  assert.equal(coachQuoteMaxAgeMinutes("Points", true, false, start(1440), now), 60);
  assert.equal(coachQuoteMaxAgeMinutes("Q1 Spread", false, false, start(61), now), 60);
  assert.equal(coachQuoteMaxAgeMinutes("Alt Spread", false, false, start(60), now), 2);
});

test("props, alternates and periods require a valid non-future source timestamp", () => {
  const now = Date.parse("2026-12-06T18:00:00Z");
  for (const pick of [{ market: "Points", isProp: true }, { market: "Alt Spread" }, { market: "Q1 Spread" }]) {
    for (const sourceUpdatedAt of [undefined, null, "bad", "2026-12-06T18:01:00Z"]) {
      assert.equal(coachQuoteRejection({ ...pick, sourceUpdatedAt, maxQuoteAgeMinutes: 2 }, now), "quote_timestamp_unverified");
    }
    assert.equal(coachQuoteRejection({ ...pick, maxQuoteAgeMinutes: 2, sourceUpdatedAt: "2026-12-06T17:58:00Z" }, now), null);
    assert.equal(coachQuoteRejection({ ...pick, maxQuoteAgeMinutes: 2, sourceUpdatedAt: "2026-12-06T17:57:59Z" }, now), "quote_expired");
  }
});

test("price movement caution begins after five minutes without changing the limit", () => {
  const now = Date.parse("2026-12-06T19:00:00Z");
  assert.doesNotMatch(coachQuoteAgeLabel("2026-12-06T18:55:00Z", 60, now), /Price may have moved/);
  assert.match(coachQuoteAgeLabel("2026-12-06T18:54:59Z", 60, now), /Odds age 5 min.*Price may have moved/);
  assert.equal(coachQuoteMaxAgeMinutes("player_goals", true, false, "2026-12-06T19:30:00Z", now), 3);
});
