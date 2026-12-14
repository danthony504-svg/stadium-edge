ALTER TABLE coach_candidate_requests
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '7 days'),
  ADD COLUMN IF NOT EXISTS dropped_priority_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dropped_aggregate_observations integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unsampled_evidence integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS priority_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sample_rows integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS aggregate_rows integer NOT NULL DEFAULT 0;

ALTER TABLE coach_candidate_ledger
  ADD COLUMN IF NOT EXISTS sampled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS coach_candidate_aggregates (
  request_id text NOT NULL REFERENCES coach_candidate_requests (request_id) ON DELETE CASCADE,
  gate text NOT NULL,
  reason text NOT NULL,
  market text NOT NULL,
  team text NOT NULL,
  candidate_count integer NOT NULL CHECK (candidate_count > 0),
  PRIMARY KEY (request_id, gate, reason, market, team)
);

-- A shared transactional counter, independent of any API worker or Redis.
CREATE TABLE IF NOT EXISTS coach_candidate_write_minutes (
  minute_start timestamptz PRIMARY KEY,
  row_count integer NOT NULL CHECK (row_count > 0)
);

-- Legacy rows started with a 14-day expiry. Move that original expiry
-- back seven days once; the new-column check also makes reapplying safe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'coach_candidate_requests'::regclass
      AND attname = 'expected_entries' AND NOT attisdropped
  ) THEN
    ALTER TABLE coach_candidate_requests ADD COLUMN expected_entries integer;
    UPDATE coach_candidate_requests SET expires_at = expires_at - interval '7 days';
  END IF;
END $$;
