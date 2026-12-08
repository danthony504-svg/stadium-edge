import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("offline API suite exits before an unmocked provider fetch", () => {
  const preload = new URL("./offline-fetch.mjs", import.meta.url).href;
  const result = spawnSync(process.execPath, [
    "--import", preload, "--input-type=module", "--eval",
    'await fetch("https://api.the-odds-api.com/v4/sports?apiKey=fixture-secret");',
  ], { encoding: "utf8", timeout: 5_000 });

  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Offline API suite blocked outbound fetch to api\.the-odds-api\.com/);
  assert.doesNotMatch(result.stderr, /fixture-secret/);
});
