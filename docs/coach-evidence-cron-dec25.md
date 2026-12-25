# Coach evidence cron — December 25, 2026

## Observed production failure (read-only)
GitHub scheduled run #1695 (51805415928), main e848163, failed because the
legacy slate GET returned no published snapshot, not because API health failed.
The live API was on e848163 and returned HTTP 200 for both health and slate.
The legacy slate table was empty, and no dedicated slate publisher was visible
in the Render service inventory. The evidence-only Coach does not require a
simulation publisher. Do not start one to turn this job green.

The observed evidence warm cycle at 17:33:36 UTC attempted 84 teams and settled
66 team packs; 18 soccer packs were unavailable. Position packs settled for 24
NBA and 22 NHL teams; none settled for the ten NFL or ten NCAAF teams attempted
in each sport. No full ticket, prop cache, player-history, or quote coverage
can be inferred from this sample.

Database connectivity succeeded; the four ledger tables were absent:
coach_candidate_requests, coach_candidate_ledger, coach_candidate_aggregates,
coach_candidate_write_minutes. No production writes, migrations, deployments,
or OTA publications were performed.

## Change and release order
1. Scheduled verification checks the evidence warmer, not the legacy
   simulation slate. Legacy snapshot verification is explicit manual mode.
2. Confirm the API's actual database via authorized read-only preflight.
3. Owner: apply existing ledger migrations to the verified production target
   only after approval. Set COACH_LEDGER_HMAC_SECRET (>=32 bytes) in Render,
   never in repository or logs. Run pnpm --filter @workspace/api-server
   coach:ledger --preflight; require signingReady, databaseReachable, ready,
   and no missing tables. Test upload/read against disposable Postgres first.
4. Verify evidence board completeness and fresh 48-hour team warm cycle.
   Updated scheduler status is process-local, read-only, bounded and aggregate;
   max cycle age 45 minutes is monitoring freshness, not quote freshness.
   With multiple API replicas, the status is for the responding process.
   A healthy rotating sample is not full slate coverage.
5. Use verified soccer scoreboard league hints and position fields only from
   the verified completed opposing box score. Existing cached evidence may
   need to expire before corrected source parsing takes effect. Missing or
   thin position data is still missing/thin; don't invent a value or loosen
   a gate. No new market or evidence floor.
6. After CI and reviewed API deploy, rerun the evidence cron in default mode.
   No legacy Render cron trigger. Check coverage by sport. If it is incomplete,
   leave it red and inspect the source/loader, not the simulation slate.
7. Run complete API/mobile suites and typechecks, disposable DB round trip,
   then signed-in live Coach tests for 5/10/15 legs and a 30-leg selector
   stress fixture. Compare qualified and seated candidate keys and final
   gate counts where the ledger is enabled. Record cache misses, position
   coverage, cold/warm time, and true shortfall. No new OTA is required just
   for this server/workflow change. Verify preview update identity separately
   when testing actual mobile code.

No changes to selection, supported markets, floors, quote-age limits, edge
guard, paid provider budget, simulation mode, or exposure limits. These
changes do not guarantee a requested number of real picks.
