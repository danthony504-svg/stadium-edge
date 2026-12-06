import assert from "node:assert/strict";
import test from "node:test";
import { createCoachWorkPhases } from "./coachWorkPhases.ts";
import { parseCoachPerfFields } from "../../../api-server/src/lib/coachReliabilitySanitize.ts";
import { coachBuildBreakdown } from "../../../api-server/src/lib/coachBuildBreakdown.ts";

test("a terminal timing snapshot measures active work without double-counting concurrent requests", () => {
  let now = 100;
  const trace = createCoachWorkPhases(() => now);
  const endFirst = trace.begin("oddsFetchMs");
  now = 104;
  const endSecond = trace.begin("oddsFetchMs");
  const endSim = trace.begin("simulationMs");
  now = 108;
  endFirst();
  assert.deepEqual(trace.snapshot(), { oddsFetchMs: 8, simulationMs: 4 });
  now = 112;
  endSecond();
  endSecond();
  endSim();
  now = 130;
  assert.deepEqual(trace.snapshot(), { oddsFetchMs: 12, simulationMs: 8 });
});

test("timing fields reach the server summary and missing measurements remain unknown", () => {
  const fields = parseCoachPerfFields({ oddsFetchMs: 120, simulationMs: 421, scoringMs: 31, optimizerMs: 22, responseMs: 4 });
  const summary = coachBuildBreakdown({ ...fields, requestedLegCount: 6, returnedLegCount: 4 });
  assert.equal(summary.shortfall, 2);
  assert.equal(summary.timings.oddsFetchMs, 120);
  assert.equal(summary.timings.simulationMs, 421);
  assert.equal(summary.timings.scoringMs, 31);
  assert.equal(summary.timings.optimizerMs, 22);
  assert.equal(summary.timings.responseMs, 4);
  assert.equal(coachBuildBreakdown({}).timings.scoringMs, null);
});
