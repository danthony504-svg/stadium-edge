# Stadium Edge — GPT-6.3 Astra research pilot

Phase 1: source-linked supplementary pregame context. The deployed Coach ranking,
five-game evidence requirements, quote freshness, correlation limits, no-filler
rule, and simulation separation are unchanged. No model-generated odds,
qualifying evidence, probabilities, grades or selections reach the ranking
engine. Game Simulator remains unchanged.

## Configuration (off by default)

Backend (Render):
- `COACH_AI_RESEARCH_ENABLED=1` explicitly opts in.
- `OPENAI_API_KEY` existing direct API credential with model access.
- `REDIS_URL` required for shared fail-closed budget reservations.
- `COACH_AI_RESEARCH_DAILY_CALLS=4` recommended starting pilot (1–50 valid).
  This is an attempted-request cap per UTC day, not a monetary guarantee.
- Fixed model `gpt-6.3-astra`; Responses API with `web_search`, sport-specific
  official league and ESPN domain allowlists, medium reasoning, low search
  context, maximum 2 tool calls and 1,800 output tokens. Search input tokens
  are also billable. No automatic retries or user-triggered upstream calls.
- Set `EXPO_PUBLIC_COACH_AI_RESEARCH=1` only in an internal mobile preview,
  after checking backend access and report quality. No public OTA until
  regression and installed-device verification have passed.

The worker rotates NFL, NCAAF, NBA, WNBA, NCAAB, NHL, soccer, MLB, UFC and
tennis, one sport every five minutes, two event attempts per cycle, pregame
only within 24 hours. ESPN team boards, ATP/WTA scoreboard, strict UFC ESPN
fight competition IDs; no Odds API refresh. No forced coverage: sports may
have no eligible events and pilot budgets deliberately limit coverage.

Redis atomically reserves a daily request and 30-minute per-event cooldown
before OpenAI. Failure, timeouts or invalid results consume the reservation,
so they cannot cause uncontrolled retry spend. Store a report only when its
response is completed, model identity matches, search actually ran, and each
note has its own allowed URL citation. Reports expire after 30 minutes or
kickoff, whichever is earlier. Citation presence/domain checks are not
independent verification of factual correctness or source publication dates.

## Coach preview
Authenticated premium GET /api/coach/ai-research with exact sport, ESPN
event ID and kickoff reads the cache only. Aggregate status:
GET /api/coach/ai-research/status. The mobile result card carries only
verified event metadata added after seating; opt-in button opens a modal
on demand and independently checks identity, freshness and safe links.
No automatic research fetch on page updates, no scroll resets, no
additional time in the ticket-building path. Missing or disabled context
does not change any pick. The premium redaction removes the new metadata.

## Release gates
1. Review local changes and verify live model access with a minimal,
   expressly approved paid test. Inspect whether actual URL annotation spans
   match the parser. Verify a real Redis reservation across replicas and
   observe input/output tokens, tool calls, response times, and cost.
2. Compare report claims with source pages/official player and team records.
   Track coverage and disagreements, event binding, date of source, stale
   reports, and no-note responses. Set approved spend and latency limits.
3. Internal iPhone preview, confirm open/close, no auto-scroll, no old or
   wrong-event note, link navigation, subscription access, and no simulated
   Coach calls. Test all ten active sport boards; do not claim completeness.
4. Only after the pilot meets defined quality thresholds, implement
   independently verified structured evidence enrichment, evaluate against
   time-held-out historical data, and measure accuracy/calibration. Use
   separate Simulator research validation and app-wide consumer integrations,
   never replace deterministic simulation with generated probabilities.
5. Postgame evaluation, observability, release approval, then optional OTA.

## Phase 2 — opt-in corroborated risk ranking

The display-only Phase 1 behavior above remains the default. A separately
gated ranking pilot now accepts structured, source-linked player risk signals.
The model reports hypotheses, not a score or a pick; no free-text note alters
qualification or rank.

Enable only after Phase 1 live review and explicit pilot approval:
- Backend: `COACH_AI_RESEARCH_RANKING_ENABLED=1`, in addition to Phase 1
  configuration.
- Internal mobile preview: both `EXPO_PUBLIC_COACH_AI_RESEARCH=1` and
  `EXPO_PUBLIC_COACH_AI_RANKING=1`.
- One authenticated premium, cache-only request to
  `POST /api/coach/ai-research/ranking`, max 24 exact ESPN identities,
  1.2-second client deadline, parallel with existing context reads.
  No model calls or paid odds calls are triggered by a Coach build.
  Empty, missing, disabled, delayed or conflicting reports fall back to
  the same evidence-only ranking.

Ranking eligibility and all existing hard gates are unchanged. After each
prop candidate independently qualifies:
- Exact player name, exact team, verified event and unique verified athlete
  identity must match. The model cannot supply player or team IDs.
- A non-ESPN allowed official-domain citation plus an exact athlete-ID
  ESPN questionable designation reported within 24h can lower rank by
  four heuristic points. Confirmed out stays blocked by the old gate.
- A directional usage claim can lower rank by six heuristic points if
  independently observed stat logs corroborate a material change: latest
  two completed games vs preceding three, at least 25% change and an
  absolute threshold (4 minutes for basketball/soccer, 3 minutes for NHL,
  1 opportunity for supported football/baseball stats). Uses only consistent
  recorded metrics and sufficiently recent distinct dates. Declining usage
  cautions overs; increasing usage cautions unders; contradictory signals
  or missing data do not alter rank.
- The maximum incremental penalty per option is six rank points,
  non-stacking. No affirmative boost, odds, expected value, grade,
  win probability, qualification or synthetic pick. Game moneylines,
  unsupported markets, and Simulator scoring are unchanged.
- Neither source citations nor agreement prove a source is current or
  the model is accurate. Live report audit and historical outcome
  comparison are required before public release.

Local 10-leg A/B test (synthetic 6-game NBA/NFL/NHL slate, 132 posted
candidate sides): 10/10 before and after; six props and four moneylines
both; three corroborated usage-risk players went from three seated
to zero, with three replacements. Six qualified prop sides were
down-ranked across three players. This is a deliberately constructed
risk-filter regression, not an actual result-based accuracy backtest.
