import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { researchAltBadgeCaption, researchEvidenceParagraph, researchRoleEvidence, researchSummaryForCards } from "./researchEvidencePresentation.ts";

const rows = (stats: Record<string, unknown>, minutes: number | null = null) => Array.from({length: 5}, () => ({stats, minutes}));

test("research cards use truthful alternate captions and suppress legacy grade badge", () => {
  assert.match(researchAltBadgeCaption(true), /Alternate posted line/);
  assert.doesNotMatch(researchAltBadgeCaption(true), /\b(?:sim(?:ulation)?|EV|edge|grade)\b/i);
  const card = readFileSync(new URL("../../components/PickCard.tsx", import.meta.url), "utf8");
  assert.match(card, /const cardBadge = hideReadout\s*\? \{ text: "Research only"/);
  assert.match(card, /hideReadout && !premiumLocked && pick\.researchEvidence/);
});

test("football shows actual receiving opportunities, not missing minutes", () => {
  const r = researchRoleEvidence("nfl", "player_reception_yds", rows({receivingTargets: "4"}, 25), new Set());
  assert.match(r.used.join(), /4\.0 receiving targets\/game/);
  assert.match(r.thin.join(), /snap counts unavailable/);
  assert.doesNotMatch(r.thin.join(), /minutes/);
  const snaps = researchRoleEvidence("ncaaf", "player_rush_yds", rows({snapCount: "30", rushingAttempts: "8"}), new Set());
  assert.match(snaps.used.join(), /30\.0 snaps\/game/);
  assert.deepEqual(snaps.thin, []);
});

test("rejects ambiguous, blank and non-count opportunity statistics", () => {
  const r = researchRoleEvidence("nfl", "player_reception_yds", rows({TGTS: "4", receivingTargets: "", snapCount: "40%"}), new Set(["TGTS"]));
  assert.equal(r.used.length, 0);
  assert.match(r.thin.join(), /snap or opportunity counts unavailable/);
});

test("basketball minutes, hockey time on ice and baseball plate appearances are sport specific", () => {
  assert.match(researchRoleEvidence("nba", "player_points", rows({}, 33.5), new Set()).used.join(), /33\.5 minutes\/game/);
  assert.match(researchRoleEvidence("nhl", "player_points", rows({TOI:"19:30"}), new Set()).used.join(), /19\.5 minutes\/game/);
  assert.match(researchRoleEvidence("mlb", "batter_hits", rows({PA:"4"}), new Set()).used.join(), /4\.0 plate appearances\/game/);
  assert.doesNotMatch(researchRoleEvidence("mlb", "batter_hits", rows({}), new Set()).thin.join(), /minutes/);
});

test("move exact detail paragraphs onto cards while keeping ticket warnings and redacted fallbacks", () => {
  const p = {pick:"A", researchEvidence:{used:["recent form 4/5"],thin:["unknown injury"]}};
  const q = {pick:"B", researchEvidence:{used:["posted line"],thin:[]}};
  const summary = "Research only.\n\nSome legs share a game.";
  const note = [summary,researchEvidenceParagraph(p),researchEvidenceParagraph(q)].join("\n\n");
  assert.equal(researchSummaryForCards(note,[p,q]),summary);
  assert.equal(researchSummaryForCards(note,[p,{pick:"B"}]),note);
  assert.equal(researchSummaryForCards(note,[q,p]),note);
});
