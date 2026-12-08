# Phase 1 correlation coverage

The focused delivery tests in `coachDeliveryGrounding.test.ts` cover opposite-side
correlation and verify that the game cap takes precedence.

With current guards, eligible full builds cannot reach either hard delivery
correlation rejection. Opposite-side moneyline probabilities sum to at most one,
so both cannot meet the 52% minimum. Spreads and team totals are held pending
calibration. Opposite-side player props are outside that game-line rule and
the same-athlete cap rejects a second seat first.

The Postgres full-build fixture reconciles the attempted opposing moneylines as
`recommendation_gate` and a second same-athlete prop as `player_cap`. Full-build
correlation coverage remains unavailable under the current policy.
