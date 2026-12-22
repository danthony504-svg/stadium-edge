import { URL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
test("Coach enters the evidence-only selector before any simulation scanner", () => {
  const builder = src("../lib/coach/buildParlay.ts");
  const impl = builder.slice(builder.indexOf("async function buildCoachParlayImpl"));
  assert.ok(impl.indexOf("const result = selectResearchTicket(") < impl.indexOf("tryReachFullBoardScan("));
  const entry = builder.slice(builder.indexOf("export async function buildCoachParlay("));
  assert.match(entry, /if \(coachResearchOnlyEnabled\(\)\)/);
  assert.ok(entry.indexOf("researchTesterUnlocked: false, propAudit: audit") < entry.indexOf("runWithResearchTesterUnlockAsync"));
  assert.doesNotMatch(src("../lib/coach/researchOnly.ts"), /fetchPropSimulations\(|tryReachFullBoardScan\(|simulateGame\(/);
});
test("Coach loading indicator has no countdown and retains its spinner", () => {
  const progress = src("../components/coach/CoachBuildProgress.tsx");
  assert.match(progress, /ActivityIndicator/);
  assert.doesNotMatch(progress, /deadlineAt|secondsLeft|setInterval|s left/);
  assert.doesNotMatch(src("../app/(tabs)/coach.tsx"), /buildDeadlineAt|deadlineAt=\{/);
});

test("research Coach hides legacy probability and grade readouts", () => {
  const screen = src("../app/(tabs)/coach.tsx");
  assert.match(screen, /!item\.researchOnlyMode && !item\.building && \(item\.requestedLegs/);
  assert.match(screen, /hideReadout=\{item\.researchOnlyMode\}/);
});

test("research Coach renders real terminal diagnostics and a retry after timeout", () => {
  const screen = src("../app/(tabs)/coach.tsx");
  const branch = screen.slice(screen.indexOf("const result = await buildCoachParlay("));
  const researchTerminal = branch.slice(branch.indexOf("if (researchOnlyMode)"), branch.indexOf("// Stash observe-only timings"));
  assert.match(researchTerminal, /deliveryStatus: result\.deliveryStatus/);
  assert.match(researchTerminal, /retryAsk: result\.timedOut \? text : undefined/);
});
