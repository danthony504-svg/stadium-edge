import assert from "node:assert/strict";
import test from "node:test";
import { coachQuoteAgeLabel, coachQuoteMaxAgeMinutes, quoteAgeMinutes } from "./quoteFreshness.ts";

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
