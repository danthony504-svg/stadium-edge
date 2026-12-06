# Odds API quota controls

The November 2026 outage was confirmed by the provider's `OUT_OF_USAGE_CREDITS` code. The dashboard total cannot establish which caller spent the credits or whether any usage was unauthorized. Review the provider's usage details after sign-in and compare any unexplained periods against our request logs. Keep keys in provider and service secret settings.

## Configure and verify

- Set `ODDS_MONTHLY_CREDIT_LIMIT=5000000` for the current paid plan. Structured warnings fire at 70% and 90% of reported monthly usage. Route those warnings to the approved alert destination before using them as operational alerts.
- Set `ODDS_DAILY_BUDGET_<CALLER>` separately for scheduled refresh, Coach, app browse, admin tests, and live probes. Caps reserve the worst-case requested market by region cost before each call. Use `REDIS_URL` for shared atomic enforcement across the service and worker. Without it caps are per process. Actual billed credits come from the response header rather than the reservation. Zero can disable paid requests for a caller.
- Set `ODDS_SCHEDULED_REFRESH_DISABLED=1` on both the API and the Coach slate worker to pause those jobs. Scheduled prebuild prop requests are limited to events starting in the next six hours. Already started games are excluded from prebuild. The existing shared cache and same-process in-flight merge continue to serve matching scope and key tier without a new provider call.
- Configure `ODDS_TEST_API_KEY` and `ODDS_DIAGNOSTIC_TOKEN` in staging. Authorized prop diagnostics use the test key, separate cache and caller budget. For production recovery, choose one game from the ESPN-backed schedule and poll it with `marketScope=core` only after verifying that the limited endpoint is deployed, and stop after the first priced response.
- Aggregate the `odds provider usage` logs by UTC usage period, caller and key tier. Sum `cost` for provider responses and count responses with missing headers separately. Reconcile the total to the provider dashboard before choosing a plan. Standalone capture scripts and the first-basket collector need the same accounting before entering production. A request without a trusted diagnostics label uses the normal public route and production key.

## First-basket credit week

Reserve credits inside the production budget for initial collection. At 45–66 credits per game, an 11-game night costs 495–726 credits. Seven such slates cost 3,465–5,082 before late-scratch refreshes. With a 20% reserve, cap this scenario at 6,100 credits for the week and reserve up to 875 on an 11-game day. Recompute for the actual slate and cap refreshed quotes inside the same reservation. Start the week after live caller totals are reconciled, alert routing is verified, and staging confirms that the collector can stop at its cap. These are planning figures. The collector is not wired to this branch's credit limits.

## Rotation and reconciliation

Before rotation, capture the dashboard counter and available activity for each key. Create replacement keys, update the API, collector, CI and local secret stores that use each key, then apply the production secret and verify a successful provider call with the replacement. Revoke exposed keys after verification and take a second dashboard reading. If quota exhaustion prevents a paid verification, check a zero-credit endpoint and record that paid verification is pending. Never record key values in the audit.

Collect at least 72 hours of live logs before choosing a plan. Take start and end readings in the same quota period and key generation. Run `reconcileOddsCredits` from `scripts/reconcile-odds-credits.mjs` with the dashboard readings and normalized production usage rows. Compare the signed delta, unattributed logs and missing-cost rows. Investigate refresh jobs, Coach builds and possible credential use first. The gap alone cannot identify a caller.

Configure `ODDS_CREDIT_ALERT_WEBHOOK_URL` only with the approved HTTPS destination. Verify a test alert at the destination before relying on threshold notifications. The diagnostic key is isolated from production callers and has a hard shared ceiling of 25 reserved credits per UTC day, or a lower configured budget. Use Redis for cross-process enforcement.

### December reconciliation window

Start at the reset on November 30, 2026 at 6:00 p.m. Central (December 1 at 00:00 UTC). Capture the dashboard counter and key generation. At 24 hours, capture the second counter and reconcile production logs from the same interval. At 72 hours, capture the final counter and repeat. If a key changes or instrumentation starts mid-window, report that incomplete coverage explicitly. Diagnostics require a working Redis reservation before every upstream call, even on routes that would normally cost zero credits.

### Operations assignments

| Assignment | Status |
| --- | --- |
| Production Render workspace and service | Workspace confirmation pending. Verify the production service and its auto-deploy setting before merge. |
| Daily reconciliation reports | Dec 1 and Dec 3 reports are scheduled to Danthony Fleming in ChatGPT. Daily team channel confirmation pending. |
| Backup recipient | Unassigned |
| Backend owner | Unassigned. This owner investigates flagged gaps, checks coverage, and pauses the affected scheduled jobs if needed. |
| Approved alert destination | Pending confirmation |

### Pre-reset release order

Target November 30, 2026 at 6:00 p.m. Central. Export the daily provider usage history with all key text redacted. Create the replacement key and set it in Render and other active secret stores. Integrate current main on staging, complete full API and mobile regressions and both typechecks, and verify that the GitHub `RENDER_DEPLOY_HOOK` is configured, that its target is the production Render service, and whether Render auto-deploys from the production branch. Choose the merge time after those checks. Merge and deploy, confirm one successful call with the replacement, revoke exposed keys, then send a real test alert and confirm delivery. Record any uncovered interval in the reconciliation.

### Coach quote age and Browse limits

The review build uses the provider timestamp and scheduled start to set each
ticket quote's maximum age. More than 24 hours out, the maximum is four hours.
From more than one hour through 24 hours out, the maximum is one hour. In the
final hour, main game lines use five minutes, standard props three minutes, and
alternates and periods two minutes. Missing, invalid or future source timestamps
exclude props, alternates and periods, including alternate choices on cards.
Stored provider responses can survive up to four hours between refreshes and
retain their original timestamps. The writer cadence and provider budget are
unchanged by retention.

For an evenly sampled refresh cycle with instant provider updates, the old
fixed caps with hourly refresh would withhold 91.7% of main lines, 95% of
props and 96.7% of alternates. At a four-hour cadence, the corresponding
estimates are 97.9%, 98.8% and 99.2%. These are per-tier planning estimates.
The share of the actual board withheld at 6 a.m., noon and 6 p.m. Central
requires timestamped board snapshots. If the final-hour tier refreshes every
five minutes, the same planning model gives 0%, 40% and 60% withheld. Keep
the current limits until production captures establish the coverage and cost
of changing that cadence.

Count `browse odds rate limited` entries by date and `clientKind`. Group by
`clientKey` to count repeated hits in that UTC day. Hashes are per instance
unless `ODDS_TELEMETRY_HASH_KEY` is configured across the workspace. Raw account
IDs and IP addresses are excluded from this event.

Before enabling `COACH_BOARD_ARCHIVE_ENABLED` in production, verify physical
disk headroom, delivered disk alerts at 70% and 90%, and the size of a
representative slot. Each slot is capped at 2 MiB gzip, or about 2.67 MiB of
base64 payload before JSON and database overhead. The 24-slot ring has a
64 MiB base64 payload ceiling. Archive output records missing cache families.

### Coach backend and pre-OTA verification

On the final backend release commit, pass both TypeScript checks and run the
offline mobile regression suite. Keep the absolute-time seating benchmark in
a separate serial pre-OTA run so machine load during the full regression suite
does not turn the timing threshold into a functional regression. From
`artifacts/stadium-mobile` run:

```sh
COACH_QA_SKIP_LIVE_TERMINAL=1 node --import ./test/register-hooks.mjs --test --test-timeout=120000 --test-concurrency=1 --test-name-pattern='^(?!.*performance benchmark: multi-event vs single-event 4/8/10 on identical fixtures)' 'lib/**/*.test.ts' test/warmCacheBuild.test.mjs
node --import ./test/register-hooks.mjs --test --test-concurrency=1 --test-name-pattern='performance benchmark: multi-event vs single-event 4/8/10 on identical fixtures' lib/singleEventSeating.finalVerify.test.ts
```

Record the isolated benchmark's 4- and 10-leg p95 and retain its 30 ms gate.
Before publishing the recovery OTA, verify ESPN-event-keyed precompute,
old and new app/backend compatibility, a full-builder rematch, and the
rendered card on an installed iPhone. The recovery budgets are 90 seconds
for 4–7 legs, 110 seconds for 8–9, and 120 seconds for 10–15.

### Cold odds recovery

Enable `ODDS_CACHE_BOOTSTRAP=1` on the production API to seed bulk odds once
per startup, with seven single-region requests and at most 20 reserved credits
per UTC day. This seed covers bulk game lines for NBA, NFL, NHL, NCAAB, NCAAF,
Champions League and UFC. It does not request props or alternate markets.
Give scheduled refreshes a separate 45,000-credit daily reservation ceiling
as interim coverage for the heavy-day planning estimate. Bulk cache misses
may recover with one call per route request, two across routes per minute,
a 2.5-second provider deadline, and a separate 60-credit daily ceiling.
Fallback calls are limited to the seeded leagues. The process shares in-flight
requests for the same cache key. The single-instance memory store isolates
bulk odds (128 entries, 12 MiB serialized) and event odds (384 entries,
24 MiB serialized) from context-cache eviction. Configure Redis before using
multiple API instances to share limits and cache entries.
Cache misses and budget blocks use the existing odds-credit alert destination
with a 15-minute cooldown per alert kind.
