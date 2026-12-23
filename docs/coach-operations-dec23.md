# Coach slate and daily summary recovery (2026-12-23)

## Observed production state

- Main `a74b1a4baad5ebb5d32baaec4982918543a198b2` was live on Render.
- GitHub Actions slate verification run 51360349256 received HTTP 200 from
  healthz and the slate route, but no snapshot, no computed timestamp, and
  zero active sports. Production `public.coach_precomputed_slate` had no rows.
- The Render service inventory contained no Coach slate publisher cron job.
  GitHub's scheduled workflow is a read-only snapshot verifier; it does not
  generate a slate. An empty snapshot is still an operational failure of
  that publisher, not proof that the evidence-only on-demand Coach is empty.
- Production `public.coach_candidate_requests` was absent. Daily summaries
  could not complete the unconditional ledger join. No production database
  mutations were made.

## Release checklist

1. Review and pass both full offline CI suites, including typechecks and
   release preflights. Confirm these fixes do not change research-only gates.
2. For the candidate ledger, have the owner apply the existing
   `20261213_create_coach_candidate_ledger.sql` and
   `20261214_harden_coach_candidate_ledger.sql` migrations in order after
   validating them in QA and reviewing the production backup/migration plan.
   Verify schema and configure `COACH_LEDGER_HMAC_SECRET` on Render only if
   needed; never put its value in a PR. The summary can now report independent
   odds counters without the ledger, explicitly marking coverage missing.
3. Decide whether the legacy simulation slate publisher is still needed.
   The existing worker uses in-process simulations and must not be silently
   restored as the evidence-only Coach's selection path. If retaining it for
   legacy consumers, provision/configure it separately using the same
   production Postgres database and the existing approved schedule and verify
   a complete fresh row. Otherwise replace the legacy check with an
   independently validated evidence-only readiness check before retiring it.
   Never mark a missing snapshot green or change budgets to clear an alert.
4. Deploy only the reviewed API revision with approval. Verify live commit,
   daily summary coverage, and (after migration) ledger receipts. An absent
   ledger or empty start data is not proof of zero requests.
5. Publish a preview OTA only after all required tests pass and the API
   contract is live; verify the installed update's identity and a real
   research card with settled position-specific evidence or a truthful
   fallback. Production OTA requires separate approval and verification.
