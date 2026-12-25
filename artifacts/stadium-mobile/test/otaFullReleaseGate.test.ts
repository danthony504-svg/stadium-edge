import { URL } from "node:url";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = (path: string) => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");

for (const [workflow, job] of [
  ["publish-coach-preview-ota", "preview"],
  ["publish-production-ota", "publish"],
]) {
  test(`${workflow}: ordinary publishing requires full same-revision offline gate`, () => {
    const source = read(`.github/workflows/${workflow}.yml`);
    assert.match(source, /\n  release-tests:\n/);
    assert.match(source, new RegExp(`\\n  ${job}:\\n    needs: release-tests\\n`));
    assert.match(source, /run: bash artifacts\/stadium-mobile\/scripts\/run-full-ota-release-tests\.sh/);
    assert.match(source, /pnpm install --frozen-lockfile/);
    assert.match(source, /run-reliability-critical-tests\.sh/);
    assert.match(source, /workflow_dispatch:/);
    if (job === "preview") {
      assert.match(source, /--branch preview/);
      assert.match(source, /PREVIEW_ONLY/);
    } else {
      assert.match(source, /\.ota-production-freeze/);
    }
  });
}

test("full release gate runs offline suites and all typechecks, not a publish", () => {
  const source = read("artifacts/stadium-mobile/scripts/run-full-ota-release-tests.sh");
  assert.match(source, /set -euo pipefail/);
  assert.match(source, /typecheck:libs/);
  assert.match(source, /@workspace\/api-server run typecheck/);
  assert.match(source, /@workspace\/stadium-mobile run typecheck/);
  assert.match(source, /offline-fetch\.mjs/);
  assert.match(source, /COACH_QA_SKIP_LIVE_TERMINAL=1/);
  assert.match(source, /git ls-files -- lib test scripts/);
  assert.match(source, /singleEventSeating\.finalVerify\.test\.ts/);
  assert.match(source, /exit "\$failed"/);
  assert.doesNotMatch(source, /\beas update\b|\bgit push\b/);
});

test("API deploy requires full offline checks on main and pins the tested commit", () => {
  const source = read(".github/workflows/deploy-api-server.yml");
  assert.match(source, /\n  release-tests:\n/);
  assert.match(source, /\n  deploy:\n    if: github\.ref == 'refs\/heads\/main'\n    needs: release-tests/);
  assert.match(source, /run-full-ota-release-tests\.sh/);
  assert.match(source, /TESTED_COMMIT: \$\{\{ github\.sha \}\}/);
  assert.match(source, /\&ref=\$\{TESTED_COMMIT\}/);
  assert.match(source, /live status must still be verified/);
  assert.doesNotMatch(source, /echo "\$RENDER_DEPLOY_HOOK"/);
});

// Exercise the exact workflow shell block without making a network request.
// Every valid request must target the fixture hook and exact tested commit.
const fixtureCommit = "a".repeat(40);
const fixtureHook = "https://api.render.com/deploy/srv-fixture?key=fake";
const deployScript = read(".github/workflows/deploy-api-server.yml")
  .split("        run: |\n").at(-1)!
  .split("\n").map(line => line.replace(/^          /, "")).join("\n");

for (const scenario of [
  { name: "accepted", hook: fixtureHook, sha: fixtureCommit, status: "200", expected: 0, called: true },
  { name: "queued", hook: fixtureHook, sha: fixtureCommit, status: "202", expected: 0, called: true },
  { name: "missing hook", hook: "", sha: fixtureCommit, status: "200", expected: 1, called: false },
  { name: "invalid revision", hook: fixtureHook, sha: "main", status: "200", expected: 1, called: false },
  { name: "wrong host", hook: "https://fixture.invalid/deploy?key=fake", sha: fixtureCommit, status: "200", expected: 1, called: false },
  { name: "unexpected status", hook: fixtureHook, sha: fixtureCommit, status: "204", expected: 1, called: true },
  { name: "HTTP failure", hook: fixtureHook, sha: fixtureCommit, status: "500", expected: 22, called: true },
]) {
  test(`API deploy shell (mocked): ${scenario.name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "coach-deploy-fixture-"));
    try {
      const marker = join(dir, "called");
      writeFileSync(join(dir, "curl"), [
        "#!/usr/bin/env bash",
        'printf "%s" "called" > "$FIXTURE_MARKER"',
        '[[ "${!#}" == "$FIXTURE_EXPECTED" ]] || exit 99',
        'printf "%s" "$FIXTURE_STATUS"',
        'if [[ "$FIXTURE_STATUS" == "500" ]]; then exit 22; fi',
      ].join("\n") + "\n", { mode: 0o700 });
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", deployScript], {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: dir + ":" + process.env.PATH,
          RENDER_DEPLOY_HOOK: scenario.hook,
          TESTED_COMMIT: scenario.sha,
          FIXTURE_MARKER: marker,
          FIXTURE_EXPECTED: fixtureHook + "&ref=" + fixtureCommit,
          FIXTURE_STATUS: scenario.status,
        },
      });
      assert.equal(result.status, scenario.expected, result.stdout + result.stderr);
      assert.equal(existsSync(marker), scenario.called);
      assert.doesNotMatch(result.stdout + result.stderr, /key=fake/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("review CI compiles both iOS OTA variants without publishing", () => {
  const source = read(".github/workflows/mobile-offline.yml");
  const preflight = source.slice(source.indexOf("\n  ota-export:\n"));
  assert.match(preflight, /channel: \[preview, production\]/);
  assert.match(preflight, /runtimeVersion!=="1\.1\.0"/);
  assert.match(preflight, /node-version: 22/);
  assert.match(preflight, /pnpm install --frozen-lockfile/);
  assert.match(preflight, /expo export --platform ios/);
  assert.match(preflight, /test -s \/tmp\/coach-ota-export\/metadata\.json/);
  assert.doesNotMatch(preflight, /EXPO_TOKEN|\beas update\b|\bgit push\b/);
});

test("CI and OTA gate preserve all timing-sensitive tests in an isolated lane", () => {
  for (const path of [".github/workflows/mobile-offline.yml", "artifacts/stadium-mobile/scripts/run-full-ota-release-tests.sh"]) {
    const source = read(path);
    for (const file of ["lib/coachQa/coachQa.harness.test.ts", "lib/singleEventSeating.perf.test.ts"]) {
      assert.ok(source.includes('$0 != "' + file + '"'), path);
    }
    assert.match(source, /--test-concurrency=1 lib\/coachQa\/coachQa\.harness\.test\.ts lib\/singleEventSeating\.perf\.test\.ts/);
  }
});
