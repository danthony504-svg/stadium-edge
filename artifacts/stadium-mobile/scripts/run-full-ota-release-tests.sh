#!/usr/bin/env bash
# Run the same offline test inventory as mobile-offline.yml before normal OTA publishing.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
export NODE_ENV=test
export EXPO_PUBLIC_DOMAIN=fixture.invalid
export COACH_QA_SKIP_LIVE_TERMINAL=1

pnpm run typecheck:libs
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/stadium-mobile run typecheck

(
  cd artifacts/api-server
  node --import ./test/offline-fetch.mjs --import ./test/register-hooks.mjs --test --test-concurrency=1 'test/**/*.test.ts'
)
(
  cd artifacts/stadium-mobile
  mapfile -t tests < <(git ls-files -- lib test scripts | awk '
    /\.test\.(ts|mjs)$/ &&
    $0 != "test/pr238PipelineProof.test.ts" &&
    $0 != "lib/singleEventSeating.finalVerify.test.ts" &&
    $0 != "lib/coachQa/coachQa.harness.test.ts" &&
    $0 != "lib/singleEventSeating.perf.test.ts" {print}
  ')
  test "${#tests[@]}" -gt 0
  node --import ./test/register-hooks.mjs --test --test-concurrency=4 "${tests[@]}"
  # CPU contention can invalidate wall-clock assertions; preserve all tests and thresholds.
  node --import ./test/register-hooks.mjs --test --test-concurrency=1 lib/coachQa/coachQa.harness.test.ts lib/singleEventSeating.perf.test.ts
  failed=0
  for run in {1..10}; do
    echo "Seating run $run of 10"
    node --import ./test/register-hooks.mjs --test --test-concurrency=1 lib/singleEventSeating.finalVerify.test.ts || failed=1
  done
  exit "$failed"
)
