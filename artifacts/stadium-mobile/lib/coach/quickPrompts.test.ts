import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { COACH_QUICK_PROMPTS, claimCoachQuickPrompt, shouldShowCoachQuickPrompts } from "./quickPrompts.ts";
import { isOpenCoachParlayAsk, resolveBuildLegTarget } from "./parseAsk.ts";
import { wantsPropsOnly, wantsTodayOnly } from "../slate.ts";

test("seven quick prompts match the requested labels, order and unique IDs", () => {
  assert.deepEqual(COACH_QUICK_PROMPTS.map(p => p.label), [
    "5-Leg Parlay", "7 Player Picks", "Best Player Props", "Hot Picks",
    "Game Matchup", "7-Leg Parlay", "Longshot Parlay",
  ]);
  assert.equal(new Set(COACH_QUICK_PROMPTS.map(p => p.id)).size, 7);
  for (const prompt of COACH_QUICK_PROMPTS) {
    assert.ok(prompt.ask.length > 0);
    assert.equal(prompt.ask, prompt.ask.trim());
  }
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
  assert.equal(isOpenCoachParlayAsk(matchup.ask), false);
  assert.equal(wantsTodayOnly(matchup.ask), true);
  assert.match(matchup.ask, /upcoming game matchups/);
  assert.match(matchup.ask, /no verified matchups/);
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

test("same-frame quick-prompt presses claim exactly one request", () => {
  const claim = { current: false };
  assert.equal(claimCoachQuickPrompt(claim, false), false);
  assert.equal(claim.current, false);
  let sends = 0;
  for (const prompt of COACH_QUICK_PROMPTS) {
    if (claimCoachQuickPrompt(claim, true)) {
      assert.equal(prompt.id, "five-leg");
      sends++;
    }
  }
  assert.equal(sends, 1);
  assert.equal(claimCoachQuickPrompt(claim, false), false);
  claim.current = false; // explicit fresh thread
  assert.equal(claimCoachQuickPrompt(claim, true), true);
});

test("suggestions submit immediately via the existing send handler, without focusing the composer", () => {
  const screen = readFileSync(new URL("../../app/(tabs)/coach.tsx", import.meta.url), "utf8");
  const footer = screen.slice(screen.indexOf("ListFooterComponent={showQuickPrompts"), screen.indexOf("onScroll={({ nativeEvent"));
  assert.match(footer, /COACH_QUICK_PROMPTS\.map/);
  assert.match(footer, /claimCoachQuickPrompt\(quickPromptClaimRef,\s*showQuickPrompts && messagesRef\.current\.length === 1 &&\s*messagesRef\.current\[0\]\?\.id === "welcome"\)\) return;\s*Keyboard\.dismiss\(\);\s*followLatestRef\.current = true;\s*void send\(prompt\.ask\)/);
  assert.doesNotMatch(footer, /setDraft\(|\.focus\(|\bbuildCoachParlay\s*\(/);
  assert.match(screen, /const quickPromptClaimRef = useRef\(false\)/);
  assert.equal(screen.match(/quickPromptClaimRef\.current = false/g)?.length, 1);
  assert.match(screen, /if \(launch\?\.freshThread && !busy\) \{[\s\S]{0,400}quickPromptClaimRef\.current = false/);
  assert.match(screen, /welcomeOnly: messages\.length === 1 && messages\[0\]\?\.id === "welcome"/);
  assert.match(screen, /onPress=\{\(\) => void send\(draft\)\}/);
});
