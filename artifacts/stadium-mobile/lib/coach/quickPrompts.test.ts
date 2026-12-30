import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { COACH_QUICK_PROMPTS, shouldShowCoachQuickPrompts } from "./quickPrompts.ts";
import { isOpenCoachParlayAsk, resolveBuildLegTarget } from "./parseAsk.ts";
import { wantsPropsOnly, wantsTodayOnly } from "../slate.ts";

test("seven quick prompts match the requested labels, order and unique IDs", () => {
  assert.deepEqual(COACH_QUICK_PROMPTS.map(p => p.label), [
    "5-Leg Parlay", "7 Player Picks", "Best Player Props", "Hot Picks",
    "Game Matchup", "7-Leg Parlay", "Longshot Parlay",
  ]);
  assert.equal(new Set(COACH_QUICK_PROMPTS.map(p => p.id)).size, 7);
});

for (const [id, count, propsOnly] of [
  ["five-leg", 5, false],
  ["seven-players", 7, true],
  ["best-props", 5, true],
  ["hot-picks", 5, false],
  ["seven-leg", 7, false],
] as const) {
  test(`${id}: routes through real Coach build parser with the intended count and prop scope`, () => {
    const prompt = COACH_QUICK_PROMPTS.find(p => p.id === id)!;
    assert.equal(isOpenCoachParlayAsk(prompt.ask), true);
    assert.equal(resolveBuildLegTarget(prompt.ask), count);
    assert.equal(wantsPropsOnly(prompt.ask), propsOnly);
    if (id === "hot-picks") assert.equal(wantsTodayOnly(prompt.ask), true);
  });
}

test("matchup and longshot help use Q&A rather than a fabricated or price-ranked ticket", () => {
  const matchup = COACH_QUICK_PROMPTS.find(p => p.id === "game-matchup")!;
  const longshot = COACH_QUICK_PROMPTS.find(p => p.id === "longshot")!;
  assert.equal(isOpenCoachParlayAsk(matchup.ask + "Boston Celtics and New York Knicks"), false);
  assert.equal(isOpenCoachParlayAsk(longshot.ask), false);
  assert.match(longshot.ask, /risks/);
});

test("only show suggestions for an empty, unlocked, idle thread", () => {
  const initial = { showComposer: true, welcomeOnly: true, draft: "", busy: false, attachmentCount: 0, pickingImage: false };
  assert.equal(shouldShowCoachQuickPrompts(initial), true);
  for (const update of [
    { showComposer: false }, { welcomeOnly: false }, { draft: "my request" },
    { busy: true }, { attachmentCount: 1 }, { pickingImage: true },
  ]) {
    assert.equal(shouldShowCoachQuickPrompts({ ...initial, ...update }), false);
  }
});

test("suggestions fill the existing composer; no build or send is triggered by selecting one", () => {
  const screen = readFileSync(new URL("../../app/(tabs)/coach.tsx", import.meta.url), "utf8");
  const footer = screen.slice(screen.indexOf("ListFooterComponent={showQuickPrompts"), screen.indexOf("onScroll={({ nativeEvent"));
  assert.match(footer, /COACH_QUICK_PROMPTS\.map/);
  assert.match(footer, /setDraft\(prompt\.ask\)/);
  assert.doesNotMatch(footer, /\bsend\s*\(|\bbuildCoachParlay\s*\(/);
  assert.match(screen, /ref=\{composerRef\}\s+value=\{draft\}/);
  assert.match(screen, /welcomeOnly: messages\.length === 1 && messages\[0\]\?\.id === "welcome"/);
  assert.match(screen, /onPress=\{\(\) => void send\(draft\)\}/);
});
