import { withOddsRequestTelemetry } from "../lib/oddsRequestTelemetry.js";
import { CoachOddsCacheMiss, readCoachOddsCache, rememberCoachOddsSource } from "../lib/coachOddsCache.js";
import { ODDS_QUOTA_EXHAUSTED, OddsQuotaExhausted, oddsDiagnosticCaller, oddsProviderFetch, type OddsCaller } from "../lib/oddsProviderQuota.js";
import { Router, type IRouter } from "express";
import { ODDS_SPORT_KEYS, ESPN_SPORT_PATHS, cachedJson, rateLimit } from "../lib/sports";
import { resolveOddsEvent, type OddsEventRow } from "../lib/oddsEventResolve.js";
import { propBelongsToGameTeams } from "../lib/propGameTeamGate.js";
import { aggregatePropRowsWithAltTrim } from "../lib/propAltTrim.js";
import {
  finalizePropIdentityDiag,
  resolvePropEventTeamIdentity,
  stampIdentityFailDiag,
  type PropEventTeamIdentityDiag,
} from "../lib/propEventTeamIdentity.js";

const router: IRouter = Router();

// Raised from 30 → 120/min: a single chat parlay request fans out up to
// 12 prop fetches in one burst, and a user opening 2-3 game-detail pages
// before that easily blew the old 30/min cap, returning silent 429s that
// left realPropsByEvent empty client-side and made the AI say "realProps
// is empty" even when HR markets were available upstream.
router.use("/sports/props", rateLimit({ windowMs: 60_000, max: 120, name: "props" }));

export const MARKETS_BY_SPORT: Record<string, string[]> = {
  nba: [
    "player_points", "player_rebounds", "player_assists", "player_threes",
    "player_points_rebounds_assists", "player_points_rebounds", "player_points_assists",
    "player_rebounds_assists", "player_blocks", "player_steals", "player_blocks_steals",
    "player_turnovers", "player_double_double", "player_triple_double",
  ],
  wnba: [
    "player_points", "player_rebounds", "player_assists", "player_threes",
    "player_points_rebounds_assists", "player_points_rebounds", "player_points_assists",
    "player_rebounds_assists", "player_blocks", "player_steals", "player_blocks_steals",
    "player_turnovers", "player_double_double", "player_triple_double",
  ],
  ncaab: ["player_points", "player_rebounds", "player_assists", "player_double_double", "player_triple_double"],
  nfl: [
    "player_pass_yds", "player_pass_attempts", "player_pass_completions", "player_pass_tds",
    "player_pass_interceptions", "player_pass_longest_completion", "player_rush_yds",
    "player_rush_attempts", "player_rush_longest", "player_reception_yds", "player_receptions",
    "player_reception_longest", "player_anytime_td", "player_sacks",
  ],
  ncaaf: [
    "player_pass_yds", "player_pass_attempts", "player_pass_completions", "player_pass_tds",
    "player_pass_interceptions", "player_pass_longest_completion", "player_rush_yds",
    "player_rush_attempts", "player_rush_longest", "player_reception_yds", "player_receptions",
    "player_reception_longest", "player_anytime_td",
  ],
  mlb: [
    "batter_hits", "batter_total_bases", "batter_home_runs", "pitcher_strikeouts",
    "batter_stolen_bases", "batter_hits_runs_rbis", "batter_rbis", "batter_runs_scored",
    "pitcher_outs",
  ],
  nhl: ["player_points", "player_goals", "player_assists", "player_shots_on_goal"],
  // Soccer: only the FIFA World Cup currently carries player props on our feed
  // (anytime goalscorer is a YES/NO market like anytime TD; shots / shots on
  // target are over/under). Club leagues post no player props in any region, so
  // those events simply return [] honestly. Soccer is MULTI-KEY, so the handler
  // resolves the event's real league before fetching (see below).
  soccer: [
    "player_goal_scorer_anytime", "player_first_goal_scorer", "player_shots_on_target",
    "player_shots",
  ],
};

/**
 * Extra MAIN prop batches — fetched separately so one unsupported key cannot
 * 422 the verified core catalog (Odds API batches are all-or-nothing).
 * NFL/NCAAF: first TD, FG, and skill combo props from the Odds API docs.
 */
export const MARKETS_EXTENDED_BY_SPORT: Record<string, string[]> = {
  nfl: [
    "player_1st_td",
    "player_field_goals",
    "player_pass_rush_yds",
    "player_rush_reception_yds",
    "player_rush_reception_tds",
    "player_pass_rush_reception_yds",
    "player_pass_rush_reception_tds",
    "player_rush_tds",
    "player_reception_tds",
  ],
  ncaaf: [
    "player_1st_td",
    "player_field_goals",
    "player_pass_rush_yds",
    "player_rush_reception_yds",
    "player_rush_reception_tds",
    "player_pass_rush_reception_yds",
    "player_rush_tds",
    "player_reception_tds",
  ],
};

/**
 * NFL D/ST player props (kicking / tackles / defensive INTs) — fetched as a
 * separate Odds API batch so an unsupported key cannot 422 skill extended
 * mains. Coach deep-sim hard-caps these so volume does not stretch delivery.
 */
export const MARKETS_DST_BY_SPORT: Record<string, string[]> = {
  nfl: [
    "player_kicking_points",
    "player_tackles_assists",
    "player_solo_tackles",
    "player_defensive_interceptions",
  ],
};

// Quarter / half player markets — fetched as a SEPARATE Odds API call so a
// 422 on an unsupported market segment can't wipe out the base props above.
// The result is merged into the same per-(player, market, line) aggregation
// downstream; the unique market keys keep them distinct from full-game props.
//
// IMPORTANT: the Odds API rejects the ENTIRE batch with INVALID_MARKET if
// even one market name in the list is unsupported, so this allowlist is
// constrained to markets verified via direct probe of the Odds API:
//   NBA: only _q1 for points/rebounds/assists (threes_q1 and ALL _h1 invalid)
//   NFL: _q1 + _h1 for pass/rush/reception yds (+ pass_tds_q1); NOT receptions_q1
//   NCAAF: _q1 + _h1 for pass/rush/reception yds
//   NCAAB: no QH markets are supported by the Odds API today — omit entirely
// If you add a new key here you MUST probe it on a live event first.
export const QH_MARKETS_BY_SPORT: Record<string, string[]> = {
  nba: [
    "player_points_q1", "player_rebounds_q1", "player_assists_q1",
  ],
  // WNBA: only player_points_q1 is verified on a live event; reb/ast Q1 were
  // not confirmed and the QH batch is all-or-nothing (one bad key 422s the
  // whole call), so keep this to the confirmed market to guarantee Q1 data.
  wnba: [
    "player_points_q1",
  ],
  nfl: [
    "player_pass_yds_q1", "player_pass_tds_q1", "player_rush_yds_q1", "player_reception_yds_q1",
    "player_pass_yds_h1", "player_rush_yds_h1", "player_reception_yds_h1",
  ],
  ncaaf: [
    "player_pass_yds_q1", "player_rush_yds_q1", "player_reception_yds_q1",
    "player_pass_yds_h1", "player_rush_yds_h1", "player_reception_yds_h1",
  ],
};

// Alternate-line player markets — the real bookmaker LADDER around each main
// prop line (e.g. points at 17.5 / 19.5 / 24.5 / 29.5 / 34.5 ...). Fetched as
// a SEPARATE Odds API call (same all-or-nothing 422 caveat as QH markets, so a
// bad key just returns null and leaves the base props intact). The "_alternate"
// suffix is stripped downstream so each rung folds into the SAME (player, stat)
// bucket as the main line — giving the AI a real cushion/value ladder instead
// of only the single posted number. Keys here are the documented Odds API
// alternate keys; probe any new key on a live event before adding it.
export const ALT_MARKETS_BY_SPORT: Record<string, string[]> = {
  nba: ["player_points_alternate", "player_rebounds_alternate", "player_assists_alternate", "player_threes_alternate"],
  wnba: ["player_points_alternate", "player_rebounds_alternate", "player_assists_alternate", "player_threes_alternate"],
  ncaab: ["player_points_alternate", "player_rebounds_alternate", "player_assists_alternate"],
  nfl: ["player_pass_yds_alternate", "player_pass_attempts_alternate", "player_pass_completions_alternate", "player_pass_tds_alternate", "player_pass_interceptions_alternate", "player_pass_longest_completion_alternate", "player_rush_yds_alternate", "player_rush_attempts_alternate", "player_rush_longest_alternate", "player_reception_yds_alternate", "player_receptions_alternate", "player_reception_longest_alternate"],
  ncaaf: ["player_pass_yds_alternate", "player_rush_yds_alternate", "player_reception_yds_alternate"],
  mlb: [
    "batter_hits_alternate", "batter_total_bases_alternate", "batter_home_runs_alternate",
    "pitcher_strikeouts_alternate", "batter_hits_runs_rbis_alternate",
  ],
  nhl: ["player_points_alternate", "player_assists_alternate", "player_shots_on_goal_alternate"],
};

/**
 * Extra alt batches — fetched separately so one bad key cannot wipe the
 * verified yard/core alt ladder (Odds API alt batches are all-or-nothing on 422).
 */
export const ALT_MARKETS_EXTENDED_BY_SPORT: Record<string, string[]> = {
  ncaaf: [
    "player_pass_attempts_alternate",
    "player_pass_completions_alternate",
    "player_pass_tds_alternate",
    "player_pass_interceptions_alternate",
    "player_pass_longest_completion_alternate",
    "player_rush_attempts_alternate",
    "player_rush_longest_alternate",
    "player_receptions_alternate",
    "player_reception_longest_alternate",
  ],
  nfl: [
    "player_field_goals_alternate",
    "player_pass_rush_yds_alternate",
    "player_rush_reception_yds_alternate",
    "player_rush_reception_tds_alternate",
    "player_pass_rush_reception_yds_alternate",
    "player_pass_rush_reception_tds_alternate",
    "player_rush_tds_alternate",
    "player_reception_tds_alternate",
  ],
  mlb: [
    "batter_rbis_alternate",
    "batter_runs_scored_alternate",
    "pitcher_outs_alternate",
  ],
};

/** Normalize Odds API keys to stable client keys (UI / ask filters). */
export function canonicalizePropMarketKey(rawKey: string): string {
  const k = String(rawKey ?? "").trim();
  if (k === "batter_runs_scored" || k === "batter_runs_scored_alternate") {
    return k.replace("batter_runs_scored", "batter_runs");
  }
  // Odds API uses player_1st_td; Coach asks / funnel tests use player_first_td.
  if (k === "player_1st_td") return "player_first_td";
  return k;
}

type RawEventOdds = {
  home_team?: string;
  away_team?: string;
  bookmakers?: Array<{
    title?: string;
    last_update?: string;
    markets?: Array<{
      key: string;
      last_update?: string;
      outcomes?: Array<{ name: string; description?: string; price: number; point?: number }>;
    }>;
  }>;
};

// Fetch ESPN roster for a team and return a Map of normalized player name →
// { headshot, athleteId, teamId }. We need athleteId + teamId so the client
// can pull each player's real game log (last 10 + vs-opponent split) from
// the /sports/player-history endpoint when building parlays with real
// player-prop analytics, not just bookmaker odds.
const normalizeName = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");

/** Suffix-stripped + base keys for roster join — never invents athletes. */
export function rosterNameKeys(s: string): string[] {
  const base = normalizeName(s);
  if (!base) return [];
  const keys = new Set<string>([base]);
  const stripped = base.replace(/(jr|sr|ii|iii|iv|v)$/i, "");
  if (stripped && stripped !== base) keys.add(stripped);
  return [...keys];
}

function setRosterKeys(
  m: Map<string, RosterEntry>,
  ambiguous: Set<string>,
  name: string,
  entry: RosterEntry,
): void {
  for (const k of rosterNameKeys(name)) {
    if (ambiguous.has(k)) continue;
    const existing = m.get(k);
    if (existing && existing.teamId !== entry.teamId) {
      m.delete(k);
      ambiguous.add(k);
      continue;
    }
    if (existing && existing.athleteId && entry.athleteId && existing.athleteId !== entry.athleteId) {
      m.delete(k);
      ambiguous.add(k);
      continue;
    }
    m.set(k, entry);
  }
}

export function lookupRosterEntry(
  m: Map<string, RosterEntry> | null | undefined,
  playerName: string,
): RosterEntry | null {
  if (!m) return null;
  for (const k of rosterNameKeys(playerName)) {
    const hit = m.get(k);
    if (hit) return hit;
  }
  return null;
}

/** Stamp provider event/sport ids onto rows — never fabricate; only copy from identity. */
export function stampPropRowIdentity<T extends Record<string, unknown>>(
  props: T[],
  sport: string,
  identity: {
    oddsEventId?: string | null;
    espnEventId?: string | null;
  } | null,
): T[] {
  const oddsEventId = identity?.oddsEventId ? String(identity.oddsEventId) : null;
  const espnEventId = identity?.espnEventId ? String(identity.espnEventId) : null;
  return props.map((p) => ({
    ...p,
    sport: (p.sport as string | undefined) || sport || null,
    oddsEventId: (p.oddsEventId as string | null | undefined) ?? oddsEventId,
    espnEventId: (p.espnEventId as string | null | undefined) ?? espnEventId,
    // Canonical Odds event id for seated-prop provenance (mobile eventId).
    eventId: (p.eventId as string | null | undefined) ?? oddsEventId,
  }));
}

export function buildPropsResponsePayload(args: {
  home: string | null;
  away: string | null;
  bookmaker?: string | null;
  props: Array<Record<string, unknown>>;
  sport: string;
  identity: {
    oddsEventId?: string | null;
    espnEventId?: string | null;
  } | null;
  source?: string;
}): Record<string, unknown> {
  const stamped = stampPropRowIdentity(args.props, args.sport, args.identity);
  const oddsEventId = args.identity?.oddsEventId ? String(args.identity.oddsEventId) : null;
  const espnEventId = args.identity?.espnEventId ? String(args.identity.espnEventId) : null;
  return {
    home: args.home,
    away: args.away,
    ...(args.bookmaker !== undefined ? { bookmaker: args.bookmaker } : {}),
    props: stamped,
    identity: args.identity,
    oddsEventId,
    espnEventId,
    ...(args.source ? { source: args.source } : {}),
  };
}

type RosterAthlete = {
  id?: string | number;
  fullName?: string;
  displayName?: string;
  headshot?: { href?: string } | string;
  /** Flat roster shape uses `{ abbreviation }`; group items may omit it. */
  position?: { abbreviation?: string } | string;
};
type EspnRoster = { athletes?: Array<RosterAthlete | { items?: RosterAthlete[]; position?: string }> };
type RosterEntry = {
  headshot: string | null;
  athleteId: string | null;
  teamId: string;
  /** ESPN roster role abbreviation when present — never fabricated. */
  position: string | null;
};

/** Real ESPN position abbreviation only — never invent from market or name. */
export function rosterAthletePosition(
  athlete: RosterAthlete,
  groupPosition?: string | null,
): string | null {
  const raw = athlete.position;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.abbreviation === "string" && raw.abbreviation.trim()) {
    return raw.abbreviation.trim();
  }
  if (typeof groupPosition === "string" && groupPosition.trim()) return groupPosition.trim();
  return null;
}

async function fetchRosterMap(espnPath: string, teamId: string): Promise<Map<string, RosterEntry>> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/${espnPath}/teams/${teamId}/roster`;
  const data = await cachedJson<EspnRoster>(`roster:${espnPath}:${teamId}`, 6 * 60 * 60 * 1000, async () => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`ESPN roster ${r.status}`);
    return (await r.json()) as EspnRoster;
  });
  const m = new Map<string, RosterEntry>();
  const ambiguous = new Set<string>();
  // ESPN ships rosters in two shapes depending on sport: a flat
  // `athletes` array, or a position-grouped array of `{position, items}`.
  // Preserve group position when per-athlete abbreviation is missing.
  type FlatAthlete = RosterAthlete & { _groupPos?: string | null };
  const flat: FlatAthlete[] = [];
  for (const entry of data.athletes ?? []) {
    if (entry && typeof entry === "object" && "items" in entry && Array.isArray((entry as { items?: RosterAthlete[] }).items)) {
      const group = entry as { items: RosterAthlete[]; position?: string };
      const groupPos = typeof group.position === "string" ? group.position : null;
      for (const a of group.items) flat.push({ ...a, _groupPos: groupPos });
    } else {
      flat.push(entry as FlatAthlete);
    }
  }
  for (const a of flat) {
    const name = a.fullName ?? a.displayName;
    if (!name) continue;
    const href = typeof a.headshot === "string" ? a.headshot : a.headshot?.href;
    const athleteId = a.id != null ? String(a.id) : null;
    setRosterKeys(m, ambiguous, name, {
      headshot: href ?? null,
      athleteId,
      teamId,
      position: rosterAthletePosition(a, a._groupPos ?? null),
    });
  }
  return m;
}

// World Cup (national-team) crest + headshot resolution. World Cup soccer props
// carry NO team id, NO team field, and ESPN's club-league feeds don't list the
// national teams, so the odds feed's team NAMES are the only handle we have. We
// resolve both nations from ESPN's FIFA World Cup teams list (a CLOSED 48-team
// set, so fuzzy matching is uniqueness-guarded and FAIL-CLOSED — a wrong crest
// would be fabrication) to get each crest, then attribute each player to a
// nation via that nation's roster. National-team player names arrive from the
// odds feed in a DIFFERENT word order and hyphenation than ESPN uses
// (e.g. "Kangin Lee" vs ESPN "Lee Kang-In"), so plain normalizeName misses; we
// key the roster on a SORTED token set with hyphenated segments joined.
const WORLD_CUP_PATH = "soccer/fifa.world";
const nameTokenKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/-/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");

type WcTeam = { id?: string | number; displayName?: string; name?: string; logos?: Array<{ href?: string }> };
type WcTeamsResp = { sports?: Array<{ leagues?: Array<{ teams?: Array<{ team?: WcTeam }> }> }> };
type WcTeamRef = { id: string; logo: string };

// Resolve one national team from ESPN's FIFA World Cup teams list by name.
// Layered match (exact → substring → 5-char prefix), each requiring a UNIQUE
// hit; anything ambiguous or missing a crest returns null (fail closed).
export async function resolveWorldCupTeam(name: string): Promise<WcTeamRef | null> {
  if (!name) return null;
  const data = await cachedJson<WcTeamsResp>(`wc-teams`, 24 * 60 * 60 * 1000, async () => {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${WORLD_CUP_PATH}/teams`);
    if (!r.ok) throw new Error(`ESPN WC teams ${r.status}`);
    return (await r.json()) as WcTeamsResp;
  }).catch(() => null);
  const teams = (data?.sports?.[0]?.leagues?.[0]?.teams ?? [])
    .map((t) => t.team)
    .filter((t): t is WcTeam => !!t);
  if (!teams.length) return null;
  const norm = (s: string) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const teamName = (t: WcTeam) => norm(t.displayName ?? t.name ?? "");
  const want = norm(name);
  const pick = (cands: WcTeam[]): WcTeamRef | null => {
    if (cands.length !== 1) return null;
    const t = cands[0];
    const logo = t.logos?.[0]?.href;
    if (t.id == null || !logo) return null;
    return { id: String(t.id), logo };
  };
  let r = pick(teams.filter((t) => teamName(t) === want));
  if (r) return r;
  r = pick(teams.filter((t) => { const n = teamName(t); return n.length > 0 && (n.includes(want) || want.includes(n)); }));
  if (r) return r;
  const p = want.slice(0, 5);
  r = pick(teams.filter((t) => { const n = teamName(t); return n.length >= 5 && (n.startsWith(p) || want.startsWith(n.slice(0, 5))); }));
  return r;
}

type WcRosterEntry = { headshot: string | null; athleteId: string | null; teamId: string; teamLogo: string };
async function fetchWorldCupRosterMap(team: WcTeamRef): Promise<Map<string, WcRosterEntry>> {
  const url = `https://site.api.espn.com/apis/site/v2/sports/${WORLD_CUP_PATH}/teams/${team.id}/roster`;
  const data = await cachedJson<EspnRoster>(`wc-roster:${team.id}`, 6 * 60 * 60 * 1000, async () => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`ESPN WC roster ${r.status}`);
    return (await r.json()) as EspnRoster;
  });
  const m = new Map<string, WcRosterEntry>();
  const flat: RosterAthlete[] = [];
  for (const entry of data.athletes ?? []) {
    if (entry && typeof entry === "object" && "items" in entry && Array.isArray((entry as { items?: RosterAthlete[] }).items)) {
      flat.push(...((entry as { items: RosterAthlete[] }).items));
    } else {
      flat.push(entry as RosterAthlete);
    }
  }
  for (const a of flat) {
    const name = a.fullName ?? a.displayName;
    if (!name) continue;
    const href = typeof a.headshot === "string" ? a.headshot : a.headshot?.href;
    m.set(nameTokenKey(name), {
      headshot: href ?? null,
      athleteId: a.id != null ? String(a.id) : null,
      teamId: team.id,
      teamLogo: team.logo,
    });
  }
  return m;
}

router.get("/sports/props", withOddsRequestTelemetry, async (req, res): Promise<void> => {
  const sport = String(req.query["sport"] || "").toLowerCase();
  const eventId = String(req.query["eventId"] || "");
  // Caller-supplied ESPN ids are advisory until validated against the
  // authoritative Odds↔ESPN matchup resolve (see resolvePropEventTeamIdentity).
  const callerHomeTeamId = String(req.query["homeTeamId"] || "").trim();
  const callerAwayTeamId = String(req.query["awayTeamId"] || "").trim();
  let homeTeamId = "";
  let awayTeamId = "";
  // Full team names (e.g. "Oklahoma City Thunder") — used to resolve the REAL
  // Odds API event id when the client's eventId came from a FALLBACK odds source
  // (ESPN scoreboard / Bovada). Those fallbacks fire when the primary Odds API
  // bulk-odds fetch is rate-limited, and they stamp the game with an ESPN/Bovada
  // id, NOT an Odds API id. Querying the Odds API per-event props endpoint with
  // that wrong id 404s → empty props → the chat AI honestly but wrongly reports
  // "no player props are up" even though the Odds API HAS props for the game.
  const homeName = String(req.query["home"] || "").trim();
  const awayName = String(req.query["away"] || "").trim();
  const startsAt = String(req.query["startsAt"] || "").trim();
  const fullBoard = ["1", "true", "yes"].includes(
    String(req.query["fullBoard"] ?? "").toLowerCase(),
  );
  const coreOnly = req.query["marketScope"] === "core";
  const internal = req.get("x-internal-call") === "1" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
  const diagnostic = oddsDiagnosticCaller(req.get("x-odds-diagnostic-token"), req.get("x-odds-caller"));
  if ((req.get("x-odds-diagnostic-token") || req.get("x-odds-caller")) && !diagnostic) {
    res.status(403).json({ code: "ODDS_DIAGNOSTIC_UNAUTHORIZED" });
    return;
  }
  const caller: OddsCaller = diagnostic ?? (internal ? "scheduled_refresh" : coreOnly ? "live_probe" : fullBoard ? "coach_build" : "app_browse");
  const cacheTier = diagnostic ? "test" : "production";
  const cleanMarket = (key: string) => key.replace(/_alternate$/, "");
  const scopedMarkets = [...new Set(String(req.query["marketKeys"] ?? "")
    .split(",").filter(key => /^[a-z0-9_]{1,64}$/.test(key)).slice(0, 40).map(cleanMarket))].sort();
  const coachCacheOnly = caller === "coach_build";
  const propCacheTier = !coachCacheOnly && scopedMarkets.length ? `${cacheTier}:${scopedMarkets.join(",")}` : cacheTier;
  const readPropsCache = <T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> =>
    coachCacheOnly ? readCoachOddsCache<T>(key, undefined, true) :
      cachedJson(key, ttlMs, cacheTier === "production" && !scopedMarkets.length
        ? () => rememberCoachOddsSource(key, load) : load);
  const readOptionalPropsCache = <T>(key: string, ttlMs: number, load: () => Promise<T | null>): Promise<T | null> =>
    readPropsCache(key, ttlMs, load).catch(err => {
      if (err instanceof CoachOddsCacheMiss) return null;
      throw err;
    });
  let identityDiag: PropEventTeamIdentityDiag | null = null;
  if (!sport || !eventId) {
    res.status(400).json({ error: "sport and eventId are required" });
    return;
  }
  const oddsKeyRaw = ODDS_SPORT_KEYS[sport];
  if (!oddsKeyRaw) {
    res.status(400).json({ error: `Unsupported sport: ${sport}` });
    return;
  }
  const markets = MARKETS_BY_SPORT[sport];
  if (!markets) {
    res.json({ home: null, away: null, props: [] });
    return;
  }
  const apiKey = diagnostic ? process.env.ODDS_TEST_API_KEY : process.env.ODDS_API_KEY;
  if (!apiKey) {
    if (diagnostic) { res.status(503).json({ code: "ODDS_TEST_KEY_UNAVAILABLE" }); return; }
    res.status(502).json({ error: "ODDS_API_KEY not configured" });
    return;
  }

  try {
    // The Odds API per-event props endpoint only accepts an Odds API event id
    // (32-char hex) under the event's OWN league key. Two things can be off:
    //   1. the eventId came from an ESPN/Bovada fallback source (wrong shape), or
    //   2. the sport is MULTI-KEY (soccer) and we don't yet know the league.
    // Both are resolved below from the free per-league events endpoint (0 quota),
    // which is cached 5 min so repeat lookups don't re-hit upstream.
    const looksLikeOddsApiId = /^[a-f0-9]{32}$/i.test(eventId);
    let effectiveEventId = eventId;

    // Shared helpers for resolving an Odds API event from a league's free,
    // 5-min-cached events list (0 quota credits).
    const fetchEvents = (key: string) =>
      readPropsCache<OddsEventRow[]>(
        `odds-events:${cacheTier}:${key}`,
        5 * 60 * 1000,
        async () => {
          const url = `https://api.the-odds-api.com/v4/sports/${key}/events?apiKey=${apiKey}&dateFormat=iso`;
          const r = await oddsProviderFetch(url, caller);
          if (!r.ok) throw new Error(`events ${r.status}`);
          return (await r.json()) as OddsEventRow[];
        },
      );
    const resolveFromEvents = (events: OddsEventRow[]): string | null => {
      const m = resolveOddsEvent(events, { eventId, homeName, awayName, startsAt: startsAt || undefined });
      return m?.id ?? null;
    };

    let oddsKey: string;
    if (Array.isArray(oddsKeyRaw)) {
      // MULTI-KEY sport (soccer): the event lives in exactly ONE league, but the
      // client only says sport=soccer. The per-event props endpoint 404s under
      // the wrong league key, so locate the league whose events list claims this
      // event — by exact Odds API id when we have one, else by team name. FAIL
      // CLOSED to empty props if no league claims it (better than a wrong-game
      // 404). Lists are fetched in parallel; the array order decides ties.
      const lists = await Promise.all(
        oddsKeyRaw.map(async (key) => {
          try {
            return { key, events: await fetchEvents(key) };
          } catch {
            return { key, events: [] as Array<{ id: string; home_team: string; away_team: string }> };
          }
        }),
      );
      let resolvedKey: string | undefined;
      for (const { key, events } of lists) {
        const id = resolveFromEvents(events);
        if (id) {
          resolvedKey = key;
          effectiveEventId = id;
          break;
        }
      }
      if (!resolvedKey) {
        req.log.warn(
          { sport, eventId, homeName, awayName },
          "multi-key league resolution failed; returning empty props",
        );
        res.json({ home: null, away: null, props: [], propsAvailability: "not_loaded" });
        return;
      }
      oddsKey = resolvedKey;
    } else {
      // SINGLE-KEY sport: the per-event endpoint only accepts an Odds API id. If
      // the client's eventId came from an ESPN/Bovada fallback source it's a
      // different shape and would 404, so resolve the real id by name when we can.
      oddsKey = oddsKeyRaw;
      if (!looksLikeOddsApiId && homeName && awayName) {
        try {
          const id = resolveFromEvents(await fetchEvents(oddsKey));
          if (id) effectiveEventId = id;
          else
            req.log.warn(
              { sport, homeName, awayName, startsAt },
              "Odds API event-id resolution ambiguous/not-found",
            );
        } catch (err) {
          if (err instanceof OddsQuotaExhausted) throw err;
          req.log.warn({ err, sport, homeName, awayName, startsAt }, "Odds API event-id resolution failed");
        }
      }
    }

    // Never query the Odds API with an ESPN/Bovada id — it 422s and the mobile
    // client retries for tens of seconds. Try PrizePicks before returning empty.
    if (!looksLikeOddsApiId && effectiveEventId === eventId) {
      req.log.warn(
        { sport, eventId, homeName, awayName, startsAt },
        "unresolved ESPN event id; trying PrizePicks fallback",
      );
      if (homeName && awayName) {
        const earlyIdentity = await resolvePropEventTeamIdentity({
          sport,
          oddsEventId: eventId,
          homeTeam: homeName,
          awayTeam: awayName,
          startsAt: startsAt || null,
          callerHomeTeamId,
          callerAwayTeamId,
        }).catch(() => null);
        if (earlyIdentity?.ok) {
          homeTeamId = earlyIdentity.homeTeamId ?? "";
          awayTeamId = earlyIdentity.awayTeamId ?? "";
          identityDiag = earlyIdentity.diag;
        } else if (earlyIdentity) {
          identityDiag = earlyIdentity.diag;
        }
        const pp = await fetchPrizePicksPropsForGame(sport, homeName, awayName, {
          homeTeamId: homeTeamId || null,
          awayTeamId: awayTeamId || null,
        }).catch(
          () => [] as Awaited<ReturnType<typeof fetchPrizePicksPropsForGame>>,
        );
        if (pp.length > 0) {
          const gated = pp.filter((p) =>
            propBelongsToGameTeams(p.playerTeamId, homeTeamId, awayTeamId),
          );
          identityDiag = finalizePropIdentityDiag(
            identityDiag ?? {
              status: homeTeamId && awayTeamId ? "resolved" : "unresolved",
              reason: "prizepicks_fallback",
              sport,
              oddsEventId: eventId,
              espnEventId: null,
              homeTeam: homeName,
              awayTeam: awayName,
              homeTeamId: homeTeamId || null,
              awayTeamId: awayTeamId || null,
              callerHomeTeamId: callerHomeTeamId || null,
              callerAwayTeamId: callerAwayTeamId || null,
              source: homeTeamId ? "espn_scoreboard" : null,
              preGateCount: null,
              postGateCount: null,
              rejectedUnassignedOrForeign: null,
            },
            { preGateCount: pp.length, postGateCount: gated.length },
          );
          res.json(
            buildPropsResponsePayload({
              home: homeName,
              away: awayName,
              bookmaker: "PrizePicks",
              props: gated as unknown as Array<Record<string, unknown>>,
              sport,
              identity: identityDiag,
              source: "PrizePicks",
            }),
          );
          return;
        }
      }
      res.json({
        ...buildPropsResponsePayload({
          home: null,
          away: null,
          props: [],
          sport,
          identity: identityDiag,
        }),
        propsAvailability: "not_loaded",
      });
      return;
    }

    const fetchOdds = async (mkList: string[]) => {
      if (scopedMarkets.length) mkList = mkList.filter(market => scopedMarkets.includes(cleanMarket(market)));
      if (!mkList.length) return { bookmakers: [] } satisfies RawEventOdds;
      const url = `https://api.the-odds-api.com/v4/sports/${oddsKey}/events/${effectiveEventId}/odds?apiKey=${apiKey}&regions=us&markets=${mkList.join(",")}&oddsFormat=american`;
      const r = await oddsProviderFetch(url, caller);
      if (!r.ok) {
        const text = await r.text();
        throw Object.assign(new Error(`Upstream ${r.status}: ${text.slice(0, 200)}`), { status: r.status });
      }
      return (await r.json()) as RawEventOdds;
    };

    const coreMarkets = markets.slice(0, Math.min(coreOnly ? 3 : 4, markets.length));
    const loadBaseOdds = async () => {
      if (coreOnly) return readPropsCache<RawEventOdds>(`props-core3:${propCacheTier}:${oddsKey}:${effectiveEventId}`, 5 * 60_000, () => fetchOdds(coreMarkets));
      try {
        return await readPropsCache<RawEventOdds>(`props:${propCacheTier}:${oddsKey}:${effectiveEventId}`, 5 * 60 * 1000, () =>
          fetchOdds(markets),
        );
      } catch (err) {
        // A rejected market bundle can fall back to core markets. Rate limits,
        // outages, and a full local queue must not generate another attempt.
        if (!(err instanceof Error) || !("status" in err) || err.status !== 422 ||
            coreMarkets.length === markets.length) throw err;
        req.log.warn({ err, sport, effectiveEventId }, "full props fetch failed; retrying core markets only");
        return fetchOdds(coreMarkets);
      }
    };

    const qhMarkets = QH_MARKETS_BY_SPORT[sport] ?? [];
    const altMarkets = ALT_MARKETS_BY_SPORT[sport] ?? [];
    const altExtendedMarkets = ALT_MARKETS_EXTENDED_BY_SPORT[sport] ?? [];
    const includeFirstBasket = sport === "nba" && req.query["includeFirstBasket"] === "1";
    const extendedMainMarkets = includeFirstBasket
      ? ["player_first_basket"]
      : MARKETS_EXTENDED_BY_SPORT[sport] ?? [];
    const dstMarkets = MARKETS_DST_BY_SPORT[sport] ?? [];
    const [data, qhData, altData, altExtendedData, extendedMainData, dstData] = await Promise.all([
      loadBaseOdds(),
      !coreOnly && qhMarkets.length
        ? readOptionalPropsCache<RawEventOdds>(`props-qh:${propCacheTier}:${oddsKey}:${effectiveEventId}:v2`, 5 * 60 * 1000, async () => {
            // Honest fallback: if a quarter/half segment 422s for this sport/event
            // (e.g. game not in-window for QH lines yet) we return null and keep
            // the base props rather than failing the whole request.
            try { return await fetchOdds(qhMarkets); } catch { return null; }
          })
        : Promise.resolve(null),
      !coreOnly && altMarkets.length
        ? readOptionalPropsCache<RawEventOdds>(`props-alt:${propCacheTier}:${oddsKey}:${effectiveEventId}:v1`, 5 * 60 * 1000, async () => {
            // Same honest fallback as QH: the alternate-ladder batch is all-or-
            // nothing on the Odds API, so a 422 (bad/unsupported key, game not in
            // window) returns null and the base + QH props stand on their own.
            try { return await fetchOdds(altMarkets); } catch { return null; }
          })
        : Promise.resolve(null),
      !coreOnly && altExtendedMarkets.length
        ? readOptionalPropsCache<RawEventOdds>(
            `props-alt-ext:${propCacheTier}:${oddsKey}:${effectiveEventId}:v2`,
            5 * 60 * 1000,
            async () => {
              try {
                return await fetchOdds(altExtendedMarkets);
              } catch {
                return null;
              }
            },
          )
        : Promise.resolve(null),
      !coreOnly && extendedMainMarkets.length
        ? readOptionalPropsCache<RawEventOdds>(
            `props-ext:${propCacheTier}:${oddsKey}:${effectiveEventId}:v1`,
            5 * 60 * 1000,
            async () => {
              try {
                return await fetchOdds(extendedMainMarkets);
              } catch {
                return null;
              }
            },
          )
        : Promise.resolve(null),
      !coreOnly && dstMarkets.length
        ? readOptionalPropsCache<RawEventOdds>(
            `props-dst:${propCacheTier}:${oddsKey}:${effectiveEventId}:v1`,
            5 * 60 * 1000,
            async () => {
              // Isolated D/ST batch — 422 must not wipe skill extended mains.
              try {
                return await fetchOdds(dstMarkets);
              } catch {
                return null;
              }
            },
          )
        : Promise.resolve(null),
    ]);

    // Union player markets across ALL bookmakers (base + quarter/half),
    // keeping the BEST price per (player, market, line, side). Earlier this
    // only scanned bookmakers[0], which silently dropped entire prop markets
    // (e.g. HRs) whenever the first-listed book didn't post that market for a
    // given game even though another book did. Best-price aggregation is also
    // what a sharp user expects — show the most beatable line available
    // across the US books. Best = higher American number when both positive,
    // less-negative when both negative; sign change always favors the
    // positive (plus money).
    const americanToProb = (a: number) => (a > 0 ? 100 / (a + 100) : -a / (-a + 100));
    const americanToDecimal = (a: number) => (a > 0 ? a / 100 + 1 : 100 / -a + 1);
    const betterAmerican = (a: number, b: number) => (americanToProb(a) < americanToProb(b) ? a : b);
    type PropRow = {
      player: string;
      market: string;
      line: number | null;
      overPrice: number | null;
      underPrice: number | null;
      // The sportsbook behind the best price on each side (for "where to bet"
      // arbitrage). Tracked in lockstep with overPrice/underPrice below.
      overSourceUpdatedAt?: string | null;
      underSourceUpdatedAt?: string | null;
      overBook: string | null;
      underBook: string | null;
      alt: boolean;
      // Cross-book +EV / "mispriced" signal (MAIN lines only, computed below).
      // ev = expected value % of the best posted price vs the no-vig consensus
      // fair value across books; evSide = the side that carries that edge;
      // fairProb = consensus fair win prob (0-1) of that side; edge = fairProb -
      // best-price implied prob, in percentage points; books = # of two-sided
      // books used for the consensus. All null when coverage is too thin (honest).
      ev?: number | null;
      evSide?: "Over" | "Under" | null;
      fairProb?: number | null;
      edge?: number | null;
      books?: number;
      // Line-shopping spread (pct points) per side: median implied prob across
      // books MINUS the best (lowest) implied prob. Higher = more dispersion to
      // exploit. Needs >= 2 books posting that side; null otherwise (honest).
      overSpread?: number | null;
      underSpread?: number | null;
    };
    const byKey = new Map<string, PropRow>();
    // Per-book two-sided prices for MAIN lines, used to compute the no-vig
    // consensus fair value. Keyed the same as byKey (player|market|line), then by
    // book title → { over, under }. Only a book that posts BOTH sides can be
    // de-vigged, so we keep them per book and require a minimum count below.
    type SideBook = { over?: number; under?: number };
    const bookByKey = new Map<string, Map<string, SideBook>>();
    // Ingest a source's outcomes. Alternate-ladder sources strip the
    // "_alternate" suffix so each rung folds into the SAME (player, stat) bucket
    // as the main line; a rung that also exists as a real MAIN line is treated
    // as main (alt=false), never as an alt rung.
    const ingest = (src: RawEventOdds | null, isAlt: boolean) => {
      if (!src) return;
      for (const book of src.bookmakers ?? []) {
        for (const m of book.markets ?? []) {
          if (coachCacheOnly && scopedMarkets.length && !scopedMarkets.includes(cleanMarket(m.key))) continue;
          const rawKey = isAlt ? m.key.replace(/_alternate$/, "") : m.key;
          const marketKey = canonicalizePropMarketKey(rawKey);
          for (const o of m.outcomes ?? []) {
            const player = o.description ?? "—";
            const line = o.point ?? null;
            const k = `${player}|${marketKey}|${line ?? "_"}`;
            const row = byKey.get(k) ?? { player, market: marketKey, line, overPrice: null, underPrice: null, overBook: null, underBook: null, alt: isAlt };
            if (!isAlt) row.alt = false;
            const price = Math.round(o.price);
            const side = o.name.toLowerCase();
            const isOver = side === "over" || side === "yes";
            const isUnder = side === "under" || side === "no";
            const title = book.title ?? "?";
            const sourceTime = m.last_update ?? book.last_update;
            const sourceUpdatedAt = typeof sourceTime === "string" && Number.isFinite(Date.parse(sourceTime)) ? sourceTime : null;
            // Keep the BEST price per side AND the book that posts it. A new book
            // wins the slot whenever betterAmerican prefers its price (ties go to
            // the newer book, matching betterAmerican's bias).
            if (isOver) {
              if (row.overPrice == null) { row.overPrice = price; row.overBook = title; row.overSourceUpdatedAt = sourceUpdatedAt; }
              else { const b = betterAmerican(row.overPrice, price); if (b !== row.overPrice) { row.overPrice = b; row.overBook = title; row.overSourceUpdatedAt = sourceUpdatedAt; } }
            } else if (isUnder) {
              if (row.underPrice == null) { row.underPrice = price; row.underBook = title; row.underSourceUpdatedAt = sourceUpdatedAt; }
              else { const b = betterAmerican(row.underPrice, price); if (b !== row.underPrice) { row.underPrice = b; row.underBook = title; row.underSourceUpdatedAt = sourceUpdatedAt; } }
            }
            byKey.set(k, row);
            // Record this book's posted price per side (MAIN lines only) so we can
            // de-vig each book individually and form a consensus fair value. Alt
            // rungs are excluded — they have sparse, lopsided coverage that would
            // produce an unreliable "fair" line.
            if (!isAlt && (isOver || isUnder)) {
              let bm = bookByKey.get(k);
              if (!bm) { bm = new Map(); bookByKey.set(k, bm); }
              const sb = bm.get(title) ?? {};
              if (isOver) sb.over = price; else sb.under = price;
              bm.set(title, sb);
            }
          }
        }
      }
    };
    // Mains first (so a shared line stays main), then alternate ladders.
    ingest(data, false);
    ingest(extendedMainData, false);
    ingest(dstData, false);
    ingest(qhData, false);
    ingest(altData, true);
    ingest(altExtendedData, true);

    // Trim alternate rungs: default keeps nearest cushion/value rungs per player.
    // fullBoard=1 (Coach scan only) also keeps milestone yard/attempt numbers
    // too far from main for the default cap (150 / 175 / …).
    const allRows = Array.from(byKey.values());
    if (coachCacheOnly) {
      res.set("x-coach-props-cache", "hit");
      if (!allRows.some(row => row.overPrice != null || row.underPrice != null) && sport !== "soccer") {
        res.json({
          ...buildPropsResponsePayload({
            home: data.home_team ?? (homeName || null),
            away: data.away_team ?? (awayName || null),
            props: [],
            sport,
            identity: null,
          }),
          propsAvailability: "no_props_posted",
        });
        return;
      }
    }
    const aggregatedRows = aggregatePropRowsWithAltTrim(allRows, { fullBoard });
    const mains = allRows.filter((r) => !r.alt);

    // ---- Cross-book +EV ("mispriced prop") detection (MAIN lines only) -------
    // For each main line we de-vig EVERY book that posted BOTH sides
    // (fairOver = oImpl / (oImpl + uImpl)), take the MEDIAN across books as the
    // consensus fair win probability, then compare the BEST posted price on each
    // side to that fair value. EV% = fair * decimalOdds(best) - 1 (>0 means the
    // best price pays more than the consensus says it should = a value/+EV spot).
    // We require >= MIN_DEVIG_BOOKS two-sided books so a single off-market book
    // can't manufacture a phantom edge; thinner coverage stays unflagged (null),
    // never guessed. The outlier book is intentionally LEFT IN the consensus,
    // which only ever SHRINKS the measured edge — a deliberately conservative,
    // honesty-first choice (we'd rather understate value than invent it).
    const MIN_DEVIG_BOOKS = 3;
    const median = (arr: number[]) => {
      const s = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    for (const r of mains) {
      const k = `${r.player}|${r.market}|${r.line ?? "_"}`;
      const bm = bookByKey.get(k);
      if (!bm) continue;
      const fairOvers: number[] = [];
      const fairUnders: number[] = [];
      for (const sb of bm.values()) {
        if (sb.over == null || sb.under == null) continue;
        const oi = americanToProb(sb.over);
        const ui = americanToProb(sb.under);
        const tot = oi + ui;
        if (tot <= 0) continue;
        fairOvers.push(oi / tot);
        fairUnders.push(ui / tot);
      }
      if (fairOvers.length < MIN_DEVIG_BOOKS) continue;
      const fairOver = median(fairOvers);
      const fairUnder = median(fairUnders);
      const evOver = r.overPrice != null ? fairOver * americanToDecimal(r.overPrice) - 1 : -Infinity;
      const evUnder = r.underPrice != null ? fairUnder * americanToDecimal(r.underPrice) - 1 : -Infinity;
      if (evOver === -Infinity && evUnder === -Infinity) continue;
      const pickOver = evOver >= evUnder;
      const ev = pickOver ? evOver : evUnder;
      const fair = pickOver ? fairOver : fairUnder;
      const best = (pickOver ? r.overPrice : r.underPrice) as number;
      r.ev = Math.round(ev * 1000) / 10; // EV as a percentage, 1 decimal
      r.evSide = pickOver ? "Over" : "Under";
      r.fairProb = Math.round(fair * 1000) / 1000;
      r.edge = Math.round((fair - americanToProb(best)) * 1000) / 10; // pct points
      r.books = fairOvers.length;
    }

    // ---- Line-shopping spread per side (MAIN lines only) -------------------
    // Independent of the +EV de-vig (needs only 2+ books on a side): how much
    // the BEST price beats the cross-book median, in implied-prob pct points.
    // Lets a prop pick ground its line-shopping sub-score honestly; thin sides
    // stay null (never guessed).
    for (const r of mains) {
      const k = `${r.player}|${r.market}|${r.line ?? "_"}`;
      const bm = bookByKey.get(k);
      if (!bm) continue;
      const sideSpread = (pick: (sb: SideBook) => number | undefined): number | null => {
        const implied = [...bm.values()]
          .map(pick)
          .filter((p): p is number => p != null)
          .map((p) => americanToProb(p));
        if (implied.length < 2) return null;
        const best = Math.min(...implied);
        return Math.round((median(implied) - best) * 1000) / 10; // pct points
      };
      r.overSpread = sideSpread((sb) => sb.over);
      r.underSpread = sideSpread((sb) => sb.under);
    }

    // Authoritative ESPN matchup ids from the validated Odds event + scoreboard.
    // Caller query ids are accepted only when they match this resolve.
    const oddsHome = String(data.home_team ?? homeName ?? "").trim();
    const oddsAway = String(data.away_team ?? awayName ?? "").trim();
    const identity = await resolvePropEventTeamIdentity({
      sport,
      oddsEventId: effectiveEventId,
      homeTeam: oddsHome,
      awayTeam: oddsAway,
      startsAt: startsAt || null,
      callerHomeTeamId,
      callerAwayTeamId,
    });
    identityDiag = identity.diag;
    if (!identity.ok) {
      identityDiag = stampIdentityFailDiag(
        identity.diag,
        aggregatedRows.length,
      );
      req.log.warn(
        {
          sport,
          eventId: effectiveEventId,
          status: identityDiag.status,
          reason: identityDiag.reason,
          preGateCount: aggregatedRows.length,
          callerHomeTeamId: callerHomeTeamId || null,
          callerAwayTeamId: callerAwayTeamId || null,
        },
        "props team identity resolve failed; returning empty props",
      );
      res.json(
        buildPropsResponsePayload({
          home: data.home_team ?? null,
          away: data.away_team ?? null,
          bookmaker:
            Array.from(
              new Set((data.bookmakers ?? []).map((b) => b.title).filter(Boolean)),
            ).join(", ") || null,
          props: [],
          sport,
          identity: identityDiag,
        }),
      );
      return;
    }
    homeTeamId = identity.homeTeamId ?? "";
    awayTeamId = identity.awayTeamId ?? "";

    // Enrich with player headshot + ESPN athleteId + their team id from
    // each team's roster. athleteId/playerTeamId let the client fetch each
    // player's real game log for prop-analytics in the parlay builder.
    let rosterMap: Map<string, RosterEntry> | null = null;
    const espnPath = ESPN_SPORT_PATHS[sport];
    if (espnPath && (homeTeamId || awayTeamId)) {
      const maps = await Promise.all(
        [homeTeamId, awayTeamId].filter(Boolean).map((tid) =>
          fetchRosterMap(espnPath, tid).catch(() => new Map<string, RosterEntry>()),
        ),
      );
      // Merge home+away rosters, but FAIL CLOSED on cross-team name collisions
      // (same normalizeName on both clubs). Last-write-wins previously assigned
      // the wrong playerTeamId so the team gate kept mislabeled props.
      rosterMap = new Map<string, RosterEntry>();
      const ambiguous = new Set<string>();
      for (const m of maps) {
        for (const [k, v] of m) {
          if (ambiguous.has(k)) continue;
          const existing = rosterMap.get(k);
          if (existing && existing.teamId !== v.teamId) {
            rosterMap.delete(k);
            ambiguous.add(k);
            continue;
          }
          if (
            existing?.athleteId &&
            v.athleteId &&
            existing.athleteId !== v.athleteId
          ) {
            rosterMap.delete(k);
            ambiguous.add(k);
            continue;
          }
          rosterMap.set(k, v);
        }
      }
    }

    // World Cup soccer: attach the national-team crest (+ a real headshot when
    // ESPN has one) the only way the data allows — by resolving both nations
    // from their NAMES and attributing each player via roster. Fail-closed: any
    // player we can't confidently place keeps a null crest (client shows
    // initials) rather than guessing a flag.
    let wcMap: Map<string, WcRosterEntry> | null = null;
    if (sport === "soccer") {
      const [homeTeam, awayTeam] = await Promise.all([
        resolveWorldCupTeam(data.home_team ?? "").catch(() => null),
        resolveWorldCupTeam(data.away_team ?? "").catch(() => null),
      ]);
      const rosters = await Promise.all(
        [homeTeam, awayTeam]
          .filter((t): t is WcTeamRef => !!t)
          .map((t) => fetchWorldCupRosterMap(t).catch(() => new Map<string, WcRosterEntry>())),
      );
      if (rosters.length) {
        // Merge both rosters, but FAIL CLOSED on cross-nation name collisions:
        // if the same tokenized name appears on BOTH teams we can't tell which
        // player the prop means, so suppress the crest (initials) rather than
        // overwrite-and-guess.
        wcMap = new Map<string, WcRosterEntry>();
        const ambiguous = new Set<string>();
        for (const m of rosters) {
          for (const [k, v] of m) {
            if (ambiguous.has(k)) continue;
            const existing = wcMap.get(k);
            if (existing && existing.teamId !== v.teamId) {
              wcMap.delete(k);
              ambiguous.add(k);
              continue;
            }
            wcMap.set(k, v);
          }
        }
      }
    }

    const enriched = aggregatedRows.map((p) => {
      const r = lookupRosterEntry(rosterMap, p.player);
      const w = wcMap?.get(nameTokenKey(p.player));
      return {
        ...p,
        headshot: w?.headshot ?? r?.headshot ?? null,
        athleteId: w?.athleteId ?? r?.athleteId ?? null,
        playerTeamId: w?.teamId ?? r?.teamId ?? null,
        // Verified ESPN roster role only — never invent from market.
        position: r?.position ?? null,
        teamLogo: w?.teamLogo ?? null,
      };
    });
    // Mirror PrizePicks: when ESPN home/away ids are known, drop orphans and
    // foreign-team players so clients never stamp this event's matchup onto them.
    const props = enriched.filter((p) =>
      propBelongsToGameTeams(p.playerTeamId, homeTeamId, awayTeamId),
    );
    identityDiag = finalizePropIdentityDiag(identityDiag ?? identity.diag, {
      preGateCount: enriched.length,
      postGateCount: props.length,
    });

    if (props.length === 0 && homeName && awayName) {
      const pp = await fetchPrizePicksPropsForGame(sport, homeName, awayName, {
        homeTeamId: homeTeamId || null,
        awayTeamId: awayTeamId || null,
      }).catch(
        () => [] as Awaited<ReturnType<typeof fetchPrizePicksPropsForGame>>,
      );
      if (pp.length > 0) {
        const gated = pp.filter((p) =>
          propBelongsToGameTeams(p.playerTeamId, homeTeamId, awayTeamId),
        );
        identityDiag = finalizePropIdentityDiag(identityDiag, {
          preGateCount: pp.length,
          postGateCount: gated.length,
        });
        res.json(
          buildPropsResponsePayload({
            home: homeName,
            away: awayName,
            bookmaker: "PrizePicks",
            props: gated as unknown as Array<Record<string, unknown>>,
            sport,
            identity: identityDiag,
            source: "PrizePicks",
          }),
        );
        return;
      }
    }

    res.json(
      buildPropsResponsePayload({
        home: data.home_team ?? null,
        away: data.away_team ?? null,
        bookmaker:
          Array.from(
            new Set((data.bookmakers ?? []).map((b) => b.title).filter(Boolean)),
          ).join(", ") || null,
        props: props as unknown as Array<Record<string, unknown>>,
        sport,
        identity: identityDiag,
      }),
    );
  } catch (err) {
    if (err instanceof CoachOddsCacheMiss) {
      res.set("x-coach-props-cache", "miss").status(409).json({
        code: "COACH_PROPS_CACHE_MISS",
        sport,
        eventId,
        props: [],
        propsAvailability: "cache_miss",
      });
      return;
    }
    if (err instanceof OddsQuotaExhausted) {
      res.status(429).json({ code: ODDS_QUOTA_EXHAUSTED, resetAt: err.resetAt });
      return;
    }
    req.log.error({ err, sport, homeName, awayName }, "Failed to fetch player props; trying PrizePicks fallback");
    if (homeName && awayName) {
      try {
        if (!homeTeamId || !awayTeamId) {
          const fallbackIdentity = await resolvePropEventTeamIdentity({
            sport,
            oddsEventId: eventId,
            homeTeam: homeName,
            awayTeam: awayName,
            startsAt: startsAt || null,
            callerHomeTeamId,
            callerAwayTeamId,
          }).catch(() => null);
          if (fallbackIdentity?.ok) {
            homeTeamId = fallbackIdentity.homeTeamId ?? "";
            awayTeamId = fallbackIdentity.awayTeamId ?? "";
            identityDiag = fallbackIdentity.diag;
          } else if (fallbackIdentity) {
            identityDiag = fallbackIdentity.diag;
          }
        }
        const pp = await fetchPrizePicksPropsForGame(sport, homeName, awayName, {
          homeTeamId: homeTeamId || null,
          awayTeamId: awayTeamId || null,
        });
        if (pp.length > 0) {
          const gated = pp.filter((p) =>
            propBelongsToGameTeams(p.playerTeamId, homeTeamId, awayTeamId),
          );
          identityDiag = finalizePropIdentityDiag(
            identityDiag ?? {
              status: homeTeamId && awayTeamId ? "resolved" : "unresolved",
              reason: "prizepicks_error_fallback",
              sport,
              oddsEventId: eventId,
              espnEventId: null,
              homeTeam: homeName,
              awayTeam: awayName,
              homeTeamId: homeTeamId || null,
              awayTeamId: awayTeamId || null,
              callerHomeTeamId: callerHomeTeamId || null,
              callerAwayTeamId: callerAwayTeamId || null,
              source: homeTeamId ? "espn_scoreboard" : null,
              preGateCount: null,
              postGateCount: null,
              rejectedUnassignedOrForeign: null,
            },
            { preGateCount: pp.length, postGateCount: gated.length },
          );
          res.json(
            buildPropsResponsePayload({
              home: homeName,
              away: awayName,
              bookmaker: "PrizePicks",
              props: gated as unknown as Array<Record<string, unknown>>,
              sport,
              identity: identityDiag,
              source: "PrizePicks",
            }),
          );
          return;
        }
      } catch (ppErr) {
        req.log.warn({ err: ppErr, sport, homeName, awayName }, "PrizePicks props fallback also failed");
      }
    }
    res
      .status(502)
      .json({
        error: err instanceof Error ? err.message : "Upstream error",
        identity: identityDiag,
        propsAvailability: "not_loaded",
      });
  }
});

// ---------------------------------------------------------------------------
// PrizePicks fallback: when the paid odds-API has no player-prop data for a
// game (quota out, off-market, live-game blip, etc.), we fall back to
// PrizePicks' public projections endpoint. IMPORTANT: PrizePicks is a DFS
// pick'em product, so each projection has a real LINE but NO per-leg American
// odds — the upstream payout is parlay-only. We surface the line + stat type
// honestly and the client renders the leg with "PrizePicks line" instead of
// fabricating a price. The leg cannot contribute to combined-odds math.
// ---------------------------------------------------------------------------
// PrizePicks projection league ids — used ONLY as a last-resort fallback when
// the paid Odds API has no player props for an event. WNBA is intentionally
// omitted: its real props come through the Odds API (verified working), and we
// have no VERIFIED PrizePicks league id for it. Guessing one would silently
// fetch a different sport's projections — a fabrication the no-fake-data rule
// forbids — so WNBA simply has no PP fallback rather than a wrong one.
const PRIZEPICKS_LEAGUE_BY_SPORT: Record<string, number> = {
  nba: 7, nfl: 9, mlb: 2, nhl: 8, ncaaf: 15, ncaab: 20,
};

function ppStatToMarketKey(sport: string, stat: string): string {
  const s = stat.toLowerCase().replace(/[^a-z0-9+]/g, " ").trim();
  const MLB: Record<string, string> = {
    hits: "batter_hits",
    "home runs": "batter_home_runs",
    hr: "batter_home_runs",
    hrs: "batter_home_runs",
    strikeouts: "pitcher_strikeouts",
    ks: "pitcher_strikeouts",
    "pitcher strikeouts": "pitcher_strikeouts",
    "hitter strikeouts": "batter_strikeouts",
    "stolen bases": "batter_stolen_bases",
    sbs: "batter_stolen_bases",
    "total bases": "batter_total_bases",
    "hits runs rbis": "batter_hits_runs_rbis",
    "hits+runs+rbis": "batter_hits_runs_rbis",
  };
  const NBA: Record<string, string> = {
    points: "player_points",
    rebounds: "player_rebounds",
    assists: "player_assists",
    "3pt made": "player_threes",
    threes: "player_threes",
    "pts+rebs+asts": "player_points_rebounds_assists",
  };
  const map =
    sport === "mlb" ? MLB : sport === "nba" || sport === "wnba" ? NBA : sport === "nhl" ? {
      points: "player_points",
      goals: "player_goals",
      assists: "player_assists",
      "shots on goal": "player_shots_on_goal",
    } : {};
  return map[s] ?? stat;
}

type PPProjection = {
  id: string;
  attributes?: {
    line_score?: number;
    stat_type?: string;
    description?: string;
    is_live?: boolean;
    status?: string;
    start_time?: string;
  };
  relationships?: { new_player?: { data?: { id?: string } } };
};
type PPIncluded = {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
};

async function fetchPrizePicksPropsForGame(
  sport: string,
  home: string,
  away: string,
  opts?: { homeTeamId?: string | null; awayTeamId?: string | null },
): Promise<
  Array<{
    player: string;
    market: string;
    line: number | null;
    overPrice: number | null;
    underPrice: number | null;
    overBook: string | null;
    underBook: string | null;
    alt: boolean;
    headshot: string | null;
    athleteId: string | null;
    playerTeamId: string | null;
    priceSource: "PrizePicks";
  }>
> {
  const leagueId = PRIZEPICKS_LEAGUE_BY_SPORT[sport];
  if (!leagueId) return [];

  type PPPayload = { data?: PPProjection[]; included?: PPIncluded[] };
  const data = await cachedJson<PPPayload>(
    `pp:${leagueId}`,
    90 * 1000,
    async () => {
      const url = `https://api.prizepicks.com/projections?league_id=${leagueId}&per_page=250&single_stat=true`;
      const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; stadium-edge/1.0)" } });
      if (!r.ok) throw new Error(`PrizePicks ${r.status}`);
      return (await r.json()) as PPPayload;
    },
  );

  const teamFullByAbbr = new Map<string, string>();
  const playerById = new Map<string, { name: string; teamAbbr: string; teamFull: string; image: string | null }>();
  for (const inc of data.included ?? []) {
    if (inc.type === "team") {
      const a = inc.attributes ?? {};
      const abbr = String(a["abbreviation"] ?? "");
      const market = String(a["market"] ?? "");
      const name = String(a["name"] ?? "");
      if (abbr && market && name) teamFullByAbbr.set(abbr, `${market} ${name}`);
    }
  }
  for (const inc of data.included ?? []) {
    if (inc.type === "new_player") {
      const a = inc.attributes ?? {};
      const teamAbbr = String(a["team"] ?? "");
      const teamFull =
        teamFullByAbbr.get(teamAbbr) ||
        `${String(a["market"] ?? "")} ${String(a["team_name"] ?? "")}`.trim();
      playerById.set(inc.id, {
        name: String(a["display_name"] ?? a["name"] ?? ""),
        teamAbbr,
        teamFull,
        image: typeof a["image_url"] === "string" ? (a["image_url"] as string) : null,
      });
    }
  }

  const wantedFull = new Set([home, away]);
  const normTeam = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const wantedNorm = new Set([home, away].map(normTeam));

  // ESPN rosters are authoritative — PrizePicks team tags are often wrong
  // (e.g. Juan Soto listed on NYM). When we have team ids, only keep roster players.
  let rosterMap: Map<string, RosterEntry> | null = null;
  const espnPath = ESPN_SPORT_PATHS[sport];
  const homeTeamId = opts?.homeTeamId?.trim() || "";
  const awayTeamId = opts?.awayTeamId?.trim() || "";
  if (espnPath && (homeTeamId || awayTeamId)) {
    const maps = await Promise.all(
      [homeTeamId, awayTeamId].filter(Boolean).map((tid) =>
        fetchRosterMap(espnPath, tid).catch(() => new Map<string, RosterEntry>()),
      ),
    );
    rosterMap = new Map<string, RosterEntry>();
    // Fail closed on cross-team / cross-athlete collisions (mirror Odds path).
    const ambiguous = new Set<string>();
    for (const m of maps) {
      for (const [k, v] of m) {
        if (ambiguous.has(k)) continue;
        const existing = rosterMap.get(k);
        if (existing && existing.teamId !== v.teamId) {
          rosterMap.delete(k);
          ambiguous.add(k);
          continue;
        }
        if (
          existing?.athleteId &&
          v.athleteId &&
          existing.athleteId !== v.athleteId
        ) {
          rosterMap.delete(k);
          ambiguous.add(k);
          continue;
        }
        rosterMap.set(k, v);
      }
    }
  }

  const props: Array<{
    player: string;
    market: string;
    line: number | null;
    overPrice: number | null;
    underPrice: number | null;
    overBook: string | null;
    underBook: string | null;
    alt: boolean;
    headshot: string | null;
    athleteId: string | null;
    playerTeamId: string | null;
    position: string | null;
    priceSource: "PrizePicks";
  }> = [];
  const seen = new Set<string>();

  for (const p of data.data ?? []) {
    const playerId = p.relationships?.new_player?.data?.id;
    if (!playerId) continue;
    const pl = playerById.get(playerId);
    if (!pl) continue;

    const roster = lookupRosterEntry(rosterMap, pl.name);
    if (rosterMap) {
      // Roster-filtered: drop anyone not on either team's ESPN roster.
      if (!roster) continue;
    } else {
      // No roster ids — strict full-name match only (no substring "newyork" leaks).
      const teamOk =
        wantedFull.has(pl.teamFull) || wantedNorm.has(normTeam(pl.teamFull));
      if (!teamOk) continue;
    }

    const a = p.attributes ?? {};
    const line = typeof a.line_score === "number" ? a.line_score : null;
    const stat = a.stat_type ?? null;
    if (!stat || line == null) continue;
    const market = ppStatToMarketKey(sport, String(stat));
    const key = `${pl.name}|${market}|${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    props.push({
      player: pl.name,
      market,
      line,
      overPrice: null,
      underPrice: null,
      overBook: "PrizePicks",
      underBook: null,
      alt: false,
      headshot: roster?.headshot ?? pl.image,
      athleteId: roster?.athleteId ?? null,
      playerTeamId: roster?.teamId ?? null,
      position: roster?.position ?? null,
      priceSource: "PrizePicks",
    });
  }
  return props;
}

router.use("/sports/prizepicks-props", rateLimit({ windowMs: 60_000, max: 30, name: "prizepicks-props" }));

router.get("/sports/prizepicks-props", async (req, res): Promise<void> => {
  const sport = String(req.query["sport"] || "").toLowerCase();
  const home = String(req.query["home"] || "").trim();
  const away = String(req.query["away"] || "").trim();
  const homeTeamId = String(req.query["homeTeamId"] || "").trim();
  const awayTeamId = String(req.query["awayTeamId"] || "").trim();
  if (!sport || !home || !away) {
    res.status(400).json({ error: "sport, home, and away are required" });
    return;
  }

  try {
    const props = await fetchPrizePicksPropsForGame(sport, home, away, {
      homeTeamId: homeTeamId || null,
      awayTeamId: awayTeamId || null,
    });
    res.json({ source: "PrizePicks", home, away, props });
  } catch (err) {
    req.log.error({ err }, "Failed to fetch PrizePicks props");
    // Honest empty response — client treats as "no PrizePicks lines available".
    res.json({ source: "PrizePicks", home, away, props: [] });
  }
});

export default router;
