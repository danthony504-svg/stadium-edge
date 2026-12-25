# Coach evidence readiness — December 24, 2026

Local review only. No pushes, merges, production migrations, deploys or OTA publishing.

## What the screenshot establishes

5,828 prop rows were priced and matched; 6 of 10 legs were delivered. The displayed
5,323 pending opponent records and other rejection totals are candidate-side decisions,
not unique players or disjoint counts of the 5,828 rows. Eight events had a props cache
miss. Position labels alone do not establish position-specific opponent allowance.
The phone was running a preview OTA; its current channel tip was not confirmed.

## Changes and release checks, in order

1. Ledger: preflight checks the four ledger tables and signing configuration, not secret
   values. Production read-only inspection found neither tables nor the signing env name.
   A missing ledger is not an empty ledger. Run the signed upload/read fixture against
   a disposable local PostgreSQL database before any release.
2. Evidence warming: start an ESPN-only bounded background warmer after 60 seconds,
   then every 15 minutes. Rotate upcoming teams (24 per sport, 40 for men's college
   basketball) in the 48-hour window. Four concurrent team jobs; opt out with
   COACH_EVIDENCE_WARM_DISABLED=1. Paid odds budgets are unchanged.
3. Queue: maximum eight actively loading opponent packs, up to 256 pending distinct
   keys; coalesce duplicates. A failed/empty pack is unavailable, not a successful pack.
4. Deadline: retain completed opponent and player history results as they arrive;
   differentiate not checked, loading, missing, and thin evidence. Treat a child
   deadline racing the overall deadline as a timeout, not user cancellation.
5. Position: recover historical position only within the verified opposing
   team and completed event using the same athlete ID; conflicting roles remain
   unknown. Exact-market/position coverage still depends on verified box scores.
6. History: share the verified history cache, fairly distribute up to 96 player
   lookups across research games and preserve partial results; do not count
   missing or duplicate rows. The five-game minimum is unchanged.
7. Prop cache: rotate the later four entries within the existing eight-event,
   six-hour prebuild budget. Prebuild must be enabled and successfully run to
   benefit; no paid refresh budget increase or provider-call bypass.
8. Test seating and exclusion accounting at 5/10/15/30 on deterministic fixtures.
   The actual mobile request cap stays 15; 30 is a selector stress test only.
   Keep same-player/game exposure limits, quote ages and supported markets.
9. Release verification: API/mobile suites, typechecks, latency tests, local
   migration and signed readback, then verify live API commit, healthy warm
   cycles, preview OTA identity, and real signed-in ledgers after release.
   A successful bundle export is not a deployed update.

## Owner-controlled production activation (not performed)

* Configure COACH_LEDGER_HMAC_SECRET (at least 32 bytes) in Render, never in
  GitHub source or logs. Apply the existing ledger migrations through the
  authorized database migration process; verify the target before execution.
* From the API package run `pnpm coach:ledger --preflight` in the intended
  environment with its database connection configured. Expect signingReady,
  databaseReachable, and ready true and missingTables empty.
* Resolve the actual failed Coach slate cron job from its workflow log and
  confirm whether prebuild is enabled; don't rerun production jobs blindly.
  Confirm warm cycle summaries show settled and unavailable/coverage by sport.
* Deploy the reviewed API commit, then publish the matching preview mobile
  bundle only after CI, confirm its update ID and current channel tip.
* Run signed-in Coach requests (single sport and cross-sport, 5/10/15 legs).
  Read each request with `pnpm coach:ledger REQUEST_ID`; compare qualified keys
  to seated keys, check candidate-side counts, complete chunk status, and exact
  gate reasons. Check the daily start counts against ledger receipts.
* Record cold/warm wall-clock time, event prop-cache misses, position evidence
  coverage and each unresolved mapping/row/sample. Real source coverage and
  real request yield must be measured, not assumed from the local fixtures.

No simulation is reintroduced into research Coach. Spreads and totals remain
held. No evidence minimum, supported market, quote-age limit or edge guard
is intentionally changed. Do not guarantee a fixed number of real picks or
replace unavailable evidence with invented numbers.

## December 25 follow-up

The latest verified GitHub scheduled `Coach slate cron` run, 51697085147,
failed in `coach-slate-verify` (job 159809305270). Both healthz and slate GET
returned HTTP 200; the slate body reported `fresh=false`, `deepSimComplete=false`,
`refreshing=true`, `computedAt=null`, zero active sports and no snapshot.
This is a legacy published-slate readiness failure, not evidence that the
on-demand research path is using simulation. The live Render inventory did not
show a dedicated slate publisher. Do not hide the workflow failure, start
unbounded jobs on the web process, or claim the publisher was repaired.

Legacy performance regressions were addressed by removing unnecessary repeated
pure market-label parsing, exact evidence identity serialization, intermediate
series arrays and seating ranking allocations. Role reuse is scoped to a single
ticket; explicit lottery requests retain the separate role evaluation. No
new evidence eligibility cache or changes to selection thresholds are used.
The deadline regression now uses a controlled clock rather than assuming a
busy test runner has a real 300 ms interval. Production timeout is unchanged.

The isolated ten-run seating benchmark passed all 50 assertions. Across its
runs, p95 for single-event 4/8/10-leg selection ranged 5.18–14.13 ms,
4.19–13.84 ms and 5.44–22.12 ms, respectively. The API 10,000-build
performance test passed at 99.49 ms independently and 68.22 ms during the
full suite, below the unchanged 200 ms limit. These measurements are local
CPU timings, not end-to-end device or provider latency.

Read-only verification of the scheduled prebuild job (GitHub run 51705884328,
job 159838070404) also showed why a green workflow alone is insufficient:
9 sports, 443 games, 31 contexts and 60 opponent teams were reported, but
0 prop events and 0 player histories were warmed. The run has no eligible-event
or per-failure denominator; at this timestamp, the six-hour window could be
empty, or fetches could have failed. A matching Render log query returned no
entries, so neither a rate limit nor a budget block can be attributed to this
run from the recorded evidence. Preserve the existing six-hour window and
credit budget; validate actual upcoming-event coverage after the reviewed API
is deployed. No paid-provider call or cron trigger was run for this audit.

The final offline API inventory: 956 passed, 0 failed, 14 skipped (970 total).
The separate disposable PostgreSQL run applied the ledger schema and passed the
signed upload/read round trip: readiness true, one qualified and seated key,
one aggregate of 80 early rejections, complete upload, zero missing entries.
The default full suite skips the database integration when no disposable DB
is configured. Neither the migration nor the signing secret was installed in
production during this work.
