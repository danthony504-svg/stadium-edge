import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[4] + sorted[5]) / 2;
};
const p90 = values => [...values].sort((a, b) => a - b)[8];
const reports = [];
const failures = [];
for (let i = 0; i < 10; i++) {
  const order = i % 2 ? "multi-first" : "single-first";
  console.log(`Paired seating repetition ${i + 1}: ${order}`);
  const child = spawnSync(process.execPath, [
    "--import", "./test/register-hooks.mjs", "--test", "--test-concurrency=1",
    "--test-name-pattern=performance benchmark", "lib/singleEventSeating.finalVerify.test.ts",
  ], { env: { ...process.env, COACH_SEATING_PAIRED_ORDER: order }, encoding: "utf8", timeout: 60_000 });
  process.stdout.write(child.stdout ?? "");
  process.stderr.write(child.stderr ?? "");
  const record = child.stdout?.match(/^COACH_SEATING_PAIR (.+)$/m)?.[1];
  if (record) reports.push(JSON.parse(record));
  if (child.status !== 0) failures.push({ repetition: i + 1, order, status: child.status, error: child.error?.message });
}
assert.equal(reports.length, 10, "all paired repetitions must produce measurements");
for (const legs of [4, 8, 10]) {
  const pairs = reports.map(report => report.pairs.find(pair => pair.legs === legs));
  const summarized = {};
  for (const metric of ["p50", "p95"]) {
    const single = pairs.map(pair => pair.metrics.find(row => row.mode === "single")[metric]);
    const multi = pairs.map(pair => pair.metrics.find(row => row.mode === "multi")[metric]);
    const delta = single.map((value, i) => value - multi[i]);
    summarized[metric] = { singleMedian: median(single), multiMedian: median(multi), pairedMedian: median(delta), pairedP90: p90(delta) };
  }
  console.log(JSON.stringify({ legs, ...summarized }));
  if (legs === 8) {
    for (const [metric, floor] of [["p50", 15], ["p95", 20]]) {
      const { singleMedian, pairedMedian } = summarized[metric];
      if (singleMedian > floor && pairedMedian > 5) failures.push({ legs, metric, singleMedian, pairedMedian });
    }
  }
}
assert.deepEqual(failures, [], "paired seating benchmark failed");
