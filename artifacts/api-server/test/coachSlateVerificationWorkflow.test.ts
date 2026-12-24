import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(new URL("../../../.github/workflows/coach-slate-cron.yml", import.meta.url), "utf8");
const python = workflow.match(/python3 - "\$BODY" <<'PY'\n([\s\S]*?)\n          PY/)?.[1]
  ?.split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
assert.ok(python, "workflow verifier script must be found");

function verify(data: object) {
  const directory = mkdtempSync(join(tmpdir(), "coach-slate-verify-"));
  try {
    const file = join(directory, "response.json");
    writeFileSync(file, JSON.stringify(data));
    const result = spawnSync("python3", ["-c", python!, file], { encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test("a missing published slate remains a failure and is not blamed on on-demand Coach", () => {
  const result = verify({ fresh: false, deepSimComplete: false, refreshing: true, computedAt: null,
    activeSports: [], snapshot: null });
  assert.equal(result.code, 1);
  assert.match(result.output, /verify that the Render slate publisher exists/);
  assert.match(result.output, /does not measure evidence-only on-demand Coach readiness/);
  assert.doesNotMatch(result.output, /PASS:/);
});
test("published slate verifier continues rejecting incomplete and stale snapshots", () => {
  const base = { fresh: true, deepSimComplete: true, activeSports: ["nba"], snapshot: {}, computedAt: Date.now() };
  assert.equal(verify({ ...base, deepSimComplete: false }).code, 1);
  assert.equal(verify({ ...base, computedAt: Date.now() - 31 * 60_000 }).code, 1);
  assert.equal(verify({ ...base, activeSports: [] }).code, 1);
  const result = verify(base);
  assert.equal(result.code, 0);
  assert.match(result.output, /PASS: published slate snapshot/);
});
