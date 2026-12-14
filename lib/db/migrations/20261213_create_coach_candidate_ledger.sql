CREATE TABLE IF NOT EXISTS coach_candidate_requests (
  request_id text PRIMARY KEY,
  terminal text NOT NULL,
  requested smallint NOT NULL,
  returned smallint NOT NULL,
  total_chunks smallint NOT NULL,
  omitted_observations integer NOT NULL,
  received_chunks smallint[] NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days')
);

CREATE INDEX IF NOT EXISTS coach_candidate_requests_expiry
  ON coach_candidate_requests (expires_at);

CREATE TABLE IF NOT EXISTS coach_candidate_ledger (
  request_id text NOT NULL REFERENCES coach_candidate_requests (request_id) ON DELETE CASCADE,
  candidate_key integer NOT NULL,
  stage text NOT NULL,
  final_gate text NOT NULL,
  reason text NOT NULL,
  qualified boolean NOT NULL,
  seated boolean NOT NULL,
  identity jsonb NOT NULL,
  opponent_evidence jsonb,
  PRIMARY KEY (request_id, candidate_key)
);
