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
