import { TennisCalendarUnavailable, SoccerCalendarUnavailable } from "../lib/activeTennisOddsKeys.js";
import { countOddsOperationalEvent } from "../lib/oddsOperationalSummary.js";
import { oddsRequestTelemetry, withOddsRequestTelemetry } from "../lib/oddsRequestTelemetry.js";
import { readCoachOddsCache, rememberCoachOddsSource } from "../lib/coachOddsCache.js";
import { oddsProviderFetch, type OddsCaller } from "../lib/oddsProviderQuota.js";
import { bulkOddsCacheKey, warmBulkOdds, recoverBulkOdds } from "../lib/oddsColdStart.js";
import { Router, type IRouter } from "express";
import { GetOddsQueryParams, GetOddsResponse } from "@workspace/api-zod";
import { ODDS_SPORT_KEYS, resolveOddsKeys, cachedJson, rateLimit } from "../lib/sports";
import { filterGamePeriodOddsKeys } from "../lib/oddsPeriodKeys.js";
import { mergeAltPeriodMarkets } from "../lib/oddsAltDevig";
import { resolveWorldCupTeam } from "./props";

const router: IRouter = Router();

// Paid Odds API — cap at 60 req/min/IP (cache absorbs most).
const coachOddsLimit = rateLimit({ windowMs: 60_000, max: 60, name: "odds" });
const browseOddsLimit = rateLimit({
  windowMs: 60_000, max: 30, name: "odds-browse",
  onLimited: req => req.log.info({ ...oddsRequestTelemetry(), limit: 30, windowMs: 60_000 }, "browse odds rate limited"),
});

type RawOddsGame = {
  id: string;
  sport_key: string;
  home_team: string;
  away_team: string;
  commence_time: string;
  bookmakers?: Array<{
    key?: string;
    title?: string;
    last_update?: string;
    markets?: Array<{
      key: string;
      last_update?: string;
      outcomes?: Array<{
        name: string;
        price: number;
        point?: number;
        description?: string;
      }>;
    }>;
  }>;
};

router.get("/sports/odds", withOddsRequestTelemetry, (req, res, next) =>
  (req.query["coach"] === "1" ? coachOddsLimit : browseOddsLimit)(req, res, next),
async (req, res): Promise<void> => {
  const parsed = GetOddsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const sportId = parsed.data.sport.toLowerCase();
  const scheduled = req.get("x-internal-call") === "1" &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
  const coachBoard = req.query["coach"] === "1";
  const caller: OddsCaller = scheduled ? "scheduled_refresh" : coachBoard ? "coach_build" : "app_browse";
  const coachCacheOnly = !scheduled && coachBoard;
  const browseCacheOnly = !scheduled && !coachBoard;
  const openedEvent = req.query["eventId"];
  if (openedEvent !== undefined && (typeof openedEvent !== "string" || !/^[a-f0-9]{32}$/i.test(openedEvent))) {
    res.status(400).json({ error: "Invalid odds event id" });
    return;
  }
  const regions = "us";
  if (ODDS_SPORT_KEYS[sportId] === undefined) {
    res.status(400).json({ error: `Unsupported sport: ${sportId}` });
    return;
  }
  // Some app sports fan out to MULTIPLE Odds API keys (soccer = several
  // leagues, tennis = the active ATP + WTA tournaments) which are fetched and
  // merged. Tennis keys are resolved dynamically from the live Odds API calendar
  // (the per-tournament keys change week to week); everything else is static.
  let oddsKeys: string[];
  try {
    oddsKeys = await resolveOddsKeys(sportId, coachCacheOnly || browseCacheOnly, caller);
  } catch (err) {
    if (!(err instanceof TennisCalendarUnavailable) && !(err instanceof SoccerCalendarUnavailable)) throw err;
    req.log.warn({ caller, sportId, cacheOnly: coachCacheOnly || browseCacheOnly }, `${sportId} odds calendar unavailable`);
    res.status(coachCacheOnly || browseCacheOnly ? 409 : 503).json({
      code: coachCacheOnly || browseCacheOnly ? "COACH_ODDS_CACHE_MISS" : "ODDS_CALENDAR_UNAVAILABLE",
    });
    return;
  }
  // Table Tennis is winner-odds (moneyline) ONLY — it has no Odds API keys and
  // comes from the Bovada fallback, which lists only the match moneyline.
  // Tennis carries the match winner (h2h), game spread (handicap), and Total
  // Match Games (totals) — all REAL from the Odds API bulk feed — but it has no
  // halves/quarters, so it skips the per-event alt/period fetch (skipAltPeriod)
  // and serves mains only. We never request set betting / set winners: the Odds
  // API doesn't carry them (INVALID_MARKET), so they'd have to be fabricated.
  const moneylineOnly = sportId === "tabletennis";
  // UFC/MMA: Odds API featured markets are h2h + totals (round O/U). Spreads
  // are not a standard US MMA market; skip them to save quota. No period alts.
  const skipAltPeriod =
    moneylineOnly ||
    sportId === "tennis" ||
    sportId === "cricket" ||
    sportId === "ufc";
  const bulkMarkets = moneylineOnly
    ? "h2h"
    : sportId === "ufc"
      ? "h2h,totals"
      : "h2h,spreads,totals";
  const apiKey = process.env["ODDS_API_KEY"];
  if (!apiKey) {
    res.status(502).json({ error: "ODDS_API_KEY not configured" });
    return;
  }

  try {
    // The Odds API only supports h2h/spreads/totals on the bulk /odds
    // endpoint. alternate_spreads and alternate_totals are per-event:
    // /sports/{sport}/events/{eventId}/odds. So we fetch mains in bulk,
    // then fan out to the per-event endpoint for alts, cached separately
    // with a longer TTL to keep credit usage sane.
    // Fetch each underlying Odds API key (cached per key) and merge. Each key
    // is best-effort: one dead/empty league (common late-season) must not wipe
    // out the others, so a per-key failure resolves to [] rather than throwing.
    let unavailableCacheKeys = 0;
    const perKey = await Promise.all(
      oddsKeys.map(async (key, keyIndex) => {
        const cacheKey = bulkOddsCacheKey(key);
        try {
          if (coachCacheOnly || browseCacheOnly) {
            countOddsOperationalEvent("cacheLookups");
            try {
              const rows = await readCoachOddsCache<RawOddsGame[]>(cacheKey);
              req.log.info({ caller, sportKey: key, outcome: "hit" }, "bulk odds cache lookup");
              return rows;
            } catch {
              countOddsOperationalEvent("cacheMisses");
              req.log.info({ caller, sportKey: key, outcome: "miss" }, "bulk odds cache lookup");
              try {
                const preferredSoccerIndex = oddsKeys.indexOf("soccer_uefa_champs_league");
                const providerIndex = sportId === "soccer" && preferredSoccerIndex >= 0 ? preferredSoccerIndex : 0;
                const rows = await recoverBulkOdds<RawOddsGame>(key, bulkMarkets, keyIndex === providerIndex);
                req.log.info({ caller, sportKey: key, recovery: "fresh" }, "bulk odds cache recovery");
                return rows;
              } catch (err) {
                if (!coachCacheOnly) throw err;
                const rows = await readCoachOddsCache<RawOddsGame[]>(cacheKey, undefined, true);
                req.log.info({ caller, sportKey: key, recovery: "retained_or_fresh" }, "bulk odds cache recovery");
                return rows;
              }
            }
          }
          return await warmBulkOdds<RawOddsGame>(key, bulkMarkets, caller);
        } catch {
          if (coachCacheOnly || browseCacheOnly) {
            req.log.warn({ caller, sportKey: key, recovery: "unavailable" }, "bulk odds cache recovery");
          }
          unavailableCacheKeys++;
          return [] as RawOddsGame[];
        }
      }),
    );
    let games = perKey.flat();
    if (scheduled && unavailableCacheKeys > 0 && unavailableCacheKeys === oddsKeys.length) {
      res.status(503).json({ code: "ODDS_SCHEDULED_FILL_UNAVAILABLE" });
      return;
    }
    if (coachCacheOnly && unavailableCacheKeys > 0 && unavailableCacheKeys === oddsKeys.length) {
      res.status(409).json({ code: "COACH_ODDS_CACHE_MISS" });
      return;
    }

    if (openedEvent) {
      games = games.filter(g => g.id === openedEvent);
      if (!games.length) { res.json([]); return; }
    }

    // ── Finished World Cup game suppression ──────────────────────────────
    // The Odds API keeps a match in its feed during play and for a while
    // AFTER the final whistle — the line just freezes at lopsided in-play
    // numbers (e.g. -2500 / +250000), so a game that has clearly ended still
    // looks bettable. WC national-team games are NOT in ESPN's club soccer
    // feed, so the generic in-progress window can't tell a finished match
    // from a live one. Use ESPN's FIFA World Cup scoreboard — the
    // authoritative status source — to drop matches it marks completed.
    // Real status only; on any scoreboard error we keep the games as-is
    // (fail-open — never hide a genuinely live match on a transient hiccup).
    if (sportId === "soccer" && games.some((g) => g.sport_key === "soccer_fifa_world_cup")) {
      try {
        const finished = await cachedJson(
          "wc:finished:v2",
          2 * 60 * 1000,
          async (): Promise<Array<[string, string]>> => {
            const r = await fetch(
              "https://site.api.espn.com/apis/site/v2/sports/soccer/fifa.world/scoreboard",
            );
            if (!r.ok) return [];
            const j = (await r.json()) as {
              events?: Array<{
                status?: { type?: { completed?: boolean } };
                competitions?: Array<{ competitors?: Array<{ team?: { id?: string | number } }> }>;
              }>;
            };
            const pairs: Array<[string, string]> = [];
            for (const e of j.events ?? []) {
              if (!e.status?.type?.completed) continue;
              const ids = (e.competitions?.[0]?.competitors ?? [])
                .map((c) => (c.team?.id != null ? String(c.team.id) : ""))
                .filter(Boolean);
              if (ids.length === 2) pairs.push([ids[0]!, ids[1]!]);
            }
            return pairs;
          },
        );
        if (finished.length) {
          // Match finished events to odds games by ESPN team ID, NOT by name.
          // ESPN and the Odds API spell several nations differently ("Czechia"
          // vs "Czech Republic", "Congo DR" vs "DR Congo", "Türkiye" vs
          // "Turkey"), so any name compare needs an ever-growing alias list and
          // still silently misses teams. Instead resolve each odds team to its
          // ESPN World Cup team ID with the SAME uniqueness-guarded resolver
          // that powers the WC crests, and read the scoreboard side's real
          // team.id — an exact, drift-proof key.
          const wcGames = games.filter((g) => g.sport_key === "soccer_fifa_world_cup");
          const idByGame = new Map<string, { home: string | null; away: string | null }>();
          await Promise.all(
            wcGames.map(async (g) => {
              const [h, a] = await Promise.all([
                resolveWorldCupTeam(g.home_team).catch(() => null),
                resolveWorldCupTeam(g.away_team).catch(() => null),
              ]);
              idByGame.set(g.id, { home: h?.id ?? null, away: a?.id ?? null });
            }),
          );
          // A WC game is finished when its two team IDs match a completed
          // event's two team IDs (either order) and EXACTLY ONE finished event
          // matches. Unresolved teams (null id) or any ambiguity fail OPEN so we
          // never drop a still-upcoming or live fixture.
          const isFinishedWc = (gameId: string): boolean => {
            const ids = idByGame.get(gameId);
            if (!ids || !ids.home || !ids.away) return false;
            return (
              finished.filter(
                ([a, b]) =>
                  (a === ids.home && b === ids.away) || (a === ids.away && b === ids.home),
              ).length === 1
            );
          };
          games = games.filter(
            (g) => g.sport_key !== "soccer_fifa_world_cup" || !isFinishedWc(g.id),
          );
        }
      } catch {
        // Fail-open: scoreboard unreachable → keep the games as-is.
      }
    }

    // Fan out alt fetches in parallel for each event that hasn't kicked
    // off yet and starts within the next 48h. Cap concurrency by
    // limiting how many games we even try per request. Per-event cache
    // is 10 min — alt markets are 5x credit cost so we don't want to
    // re-hit them on every poll.
    const americanToProb = (a: number) => (a < 0 ? -a / (-a + 100) : 100 / (a + 100));
    const median = (arr: number[]) => {
      const s = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
    };
    // Min two-sided books to trust a cross-book no-vig fair value (mirrors props.ts).
    const MIN_DEVIG_BOOKS = 3;
    const now = Date.now();
    const WINDOW_MS = (scheduled ? 6 : 48) * 60 * 60 * 1000;
    // Sports without halves/quarters (table tennis, tennis) skip the per-event
    // alt/period fetch entirely — those endpoints serve period ladders that
    // don't exist for them. Tennis still gets its main spreads/totals from the
    // bulk call above; it just has no per-event alt/period markets to add.
    const upcoming = skipAltPeriod || (browseCacheOnly && !openedEvent) ? [] : games.filter((g) => {
      const t = new Date(g.commence_time).getTime();
      return !isNaN(t) && t > (scheduled ? now : now - 30 * 60 * 1000) && t < now + WINDOW_MS;
    }).sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time)).slice(0, 20); // cap credit spend — raised for full-board period/alt coverage
    // Per-event extra markets: alternate ladders PLUS period markets
    // (game-level halves/quarters: h2h/spreads/totals for h1, h2, q1-q4,
    // plus alternate_spreads_h1 and alternate_totals_h1 — the "half lines"
    // and "half margin" ladders). The Odds API rejects per-player Q2/Q3/Q4/H2
    // for NBA, so player props for those periods are not available; the
    // game-level period markets ARE supported across all bookmakers.
    // NFL/NCAAF support is similar; the same key set is requested for all
    // sports — the API ignores unsupported keys per sport, no global reject
    // since these are all "valid" keys (only the per-player Q2+/H2 set is
    // invalid, and that's handled in props.ts).
    // Period markets are SPORT-AWARE: basketball/football trade in
    // halves/quarters; baseball trades in INNINGS (First 5 Innings "F5" plus
    // the 1st-inning total). The Odds API uses entirely different keys for
    // each, so we pick the right set per game by its sport_key — requesting
    // quarter keys for an MLB game (or inning keys for an NBA game) just
    // returns nothing and wastes the per-event credit.
    const PERIOD_MARKETS_DEFAULT = [
      "alternate_spreads", "alternate_totals",
      "spreads_h1", "totals_h1", "h2h_h1",
      "spreads_h2", "totals_h2", "h2h_h2",
      "spreads_q1", "totals_q1", "h2h_q1",
      "spreads_q2", "totals_q2", "h2h_q2",
      "spreads_q3", "totals_q3", "h2h_q3",
      "spreads_q4", "totals_q4", "h2h_q4",
      "alternate_spreads_h1", "alternate_totals_h1",
      "alternate_spreads_h2", "alternate_totals_h2",
      "alternate_spreads_q1", "alternate_totals_q1",
      "alternate_spreads_q2", "alternate_totals_q2",
      "alternate_spreads_q3", "alternate_totals_q3",
      "alternate_spreads_q4", "alternate_totals_q4",
      // Team totals = team props (points). College books lean on these + period
      // spreads — not player yards (FanDuel Team Yards are book-proprietary).
      "team_totals", "alternate_team_totals",
      "team_totals_h1", "team_totals_h2",
      "team_totals_q1", "team_totals_q2", "team_totals_q3", "team_totals_q4",
      "alternate_team_totals_h1", "alternate_team_totals_h2",
      "alternate_team_totals_q1", "alternate_team_totals_q2",
      "alternate_team_totals_q3", "alternate_team_totals_q4",
    ];
    const PERIOD_MARKETS_BASEBALL = [
      "alternate_spreads", "alternate_totals",
      "h2h_1st_5_innings", "spreads_1st_5_innings", "totals_1st_5_innings",
      "totals_1st_1_innings",
      "team_totals", "alternate_team_totals",
    ];
    // Soccer: halves exist; quarters do not. Pull BTTS / DNB / double chance
    // from the Odds API when books post them (US region coverage varies).
    const PERIOD_MARKETS_SOCCER = [
      "alternate_spreads", "alternate_totals",
      "spreads_h1", "totals_h1", "h2h_h1",
      "spreads_h2", "totals_h2", "h2h_h2",
      "alternate_spreads_h1", "alternate_totals_h1",
      "alternate_spreads_h2", "alternate_totals_h2",
      "team_totals", "alternate_team_totals",
      "btts", "draw_no_bet", "double_chance",
    ];
    const periodMarketsFor = (sportKey: string) => {
      if (sportKey.startsWith("baseball")) return PERIOD_MARKETS_BASEBALL;
      if (sportKey.startsWith("soccer")) return PERIOD_MARKETS_SOCCER;
      // The men's NCAA basketball feed is played in halves, not quarters.
      // Keep every actual game/half/team-total market, avoiding unsupported
      // quarter reservations (no change to NBA/WNBA/football).
      return filterGamePeriodOddsKeys(sportKey, PERIOD_MARKETS_DEFAULT);
    };
    // Alt/period outcomes retain per-book prices + honest no-vig (exact
    // event/market/period/side/point identity; never synthesize opposing sides).
    // v7: books[] + cross-book no-vig (replaces best-price-only collapse).
    type AltOutcomes = ReturnType<typeof mergeAltPeriodMarkets> extends Map<string, infer V> ? V : never;
    const altByEvent = new Map<string, Map<string, AltOutcomes>>();
    await Promise.all(
      upcoming.map(async (g) => {
        try {
          const gamePeriodMarkets = periodMarketsFor(g.sport_key);
          const altCacheKey = `odds:${g.sport_key}:${regions}:alt:${g.id}:v8`;
          const evGame = coachCacheOnly ? await readCoachOddsCache<RawOddsGame | null>(altCacheKey, undefined, true) : await cachedJson(
            // Key the per-event alt/period fetch by the event's OWN sport_key
            // (which league/tour it belongs to) so merged multi-key sports hit
            // the correct endpoint and cache bucket. v7 preserves cross-book
            // prices for Steals (us+us2 regions, books[] + no-vig).
            altCacheKey,
            10 * 60 * 1000,
            () => rememberCoachOddsSource(altCacheKey, async () => {
              const url = `https://api.the-odds-api.com/v4/sports/${g.sport_key}/events/${g.id}/odds/?apiKey=${apiKey}&regions=${regions}&markets=${gamePeriodMarkets.join(",")}&oddsFormat=american`;
              const r = await oddsProviderFetch(url, caller);
              if (!r.ok) return null;
              return (await r.json()) as RawOddsGame;
            }),
          );
          if (!evGame) return;
          const byMarket = mergeAltPeriodMarkets(evGame.bookmakers ?? [], gamePeriodMarkets);
          if (byMarket.size) altByEvent.set(g.id, byMarket);
        } catch {
          // Best-effort — failure just means no alt/period ladder for this game.
        }
      }),
    );

    const MAIN_MARKETS = ["h2h", "spreads", "totals"];
    const out = games.map((g) => {
      // Merge main markets across ALL bookmakers so we can both pick the
      // best price AND expose every book's price for line shopping. Group
      // by market key -> outcome (name|point) -> list of {book, price}.
      const mainByMarket = new Map<
        string,
        Map<string, { name: string; point: number | null; books: Array<{ book: string; price: number; point: number | null; sourceUpdatedAt?: string }> }>
      >();
      for (const b of g.bookmakers ?? []) {
        const bookName = b.title || b.key || "Book";
        for (const m of b.markets ?? []) {
          if (!MAIN_MARKETS.includes(m.key)) continue;
          let bucket = mainByMarket.get(m.key);
          if (!bucket) { bucket = new Map(); mainByMarket.set(m.key, bucket); }
          for (const o of m.outcomes ?? []) {
            const point = o.point ?? null;
            const k = `${o.name}|${point ?? ""}`;
            let entry = bucket.get(k);
            if (!entry) { entry = { name: o.name, point, books: [] }; bucket.set(k, entry); }
            entry.books.push({ book: bookName, price: Math.round(o.price), point, sourceUpdatedAt: m.last_update ?? b.last_update });
          }
        }
      }
      const mainMarkets = MAIN_MARKETS.filter((key) => mainByMarket.get(key)?.size).map((key) => {
        const entries = Array.from(mainByMarket.get(key)!.values());
        // De-vig (no-vig fair) only makes sense for a clean two-sided market
        // (h2h home/away, spreads ±, totals Over/Under). Anything else stays
        // null rather than guessed.
        const twoSided = entries.length === 2;
        const outcomes = entries.map((o, idx) => {
          // Best price for the bettor = lowest implied probability. Sort
          // books best-first and surface that as the headline price.
          const books = o.books
            .slice()
            .sort((a, b) => americanToProb(a.price) - americanToProb(b.price))
            .slice(0, 10);
          const best = books[0];

          // Line-shopping advantage (pct points): how far the BEST price beats
          // the median price across all books posting this exact outcome.
          // Needs >= 2 books or there is nothing to shop. Real or null.
          let bookSpread: number | null = null;
          if (best && o.books.length >= 2) {
            const impls = o.books.map((b) => americanToProb(b.price));
            bookSpread = Math.round((median(impls) - americanToProb(best.price)) * 1000) / 10;
          }

          // Cross-book no-vig fair value + value edge. De-vig EVERY book that
          // posted BOTH sides of this two-way market (fair = thisImpl / (this +
          // other)), take the MEDIAN as the consensus fair win prob, then edge =
          // fair - best-price implied. Requires >= MIN_DEVIG_BOOKS two-sided
          // books so one off-market book can't manufacture a phantom edge;
          // thinner coverage stays null (honest), never guessed.
          let noVigFair: number | null = null;
          let edge: number | null = null;
          if (twoSided && best) {
            const other = entries[idx === 0 ? 1 : 0]!;
            const otherByBook = new Map(other.books.map((b) => [b.book, b.price]));
            const fairs: number[] = [];
            for (const b of o.books) {
              const op = otherByBook.get(b.book);
              if (op == null) continue;
              const ti = americanToProb(b.price);
              const oi = americanToProb(op);
              const tot = ti + oi;
              if (tot <= 0) continue;
              fairs.push(ti / tot);
            }
            if (fairs.length >= MIN_DEVIG_BOOKS) {
              const fair = median(fairs);
              edge = Math.round((fair - americanToProb(best.price)) * 1000) / 10;
              noVigFair = Math.round(fair * 1000) / 1000;
            }
          }

          return {
            name: o.name,
            price: best ? best.price : 0,
            sourceUpdatedAt: best?.sourceUpdatedAt,
            point: o.point,
            books,
            noVigFair,
            edge,
            bookSpread,
          };
        });
        return { key, outcomes };
      });
      const alt = altByEvent.get(g.id);
      const altMarkets: Array<{
        key: string;
        outcomes: Array<{
          name: string;
          price: number;
          point: number | null;
          books?: Array<{ book: string; price: number; point: number | null }>;
          noVigFair?: number | null;
          edge?: number | null;
          bookSpread?: number | null;
        }>;
      }> = [];
      if (alt) {
        // Emit each period/alt market in a stable order so downstream
        // consumers (and the chat AI) see them grouped predictably.
        for (const key of periodMarketsFor(g.sport_key)) {
          const outcomes = alt.get(key);
          if (outcomes?.length) altMarkets.push({ key, outcomes });
        }
      }
      return {
        id: g.id,
        sport: sportId,
        homeTeam: g.home_team,
        awayTeam: g.away_team,
        commenceTime: g.commence_time,
        markets: [...mainMarkets, ...altMarkets],
      };
    });

    // ── Real-odds fallback chain ─────────────────────────────────────────
    // When The Odds API returns nothing usable (out of monthly credits / 401
    // OUT_OF_USAGE_CREDITS / upstream error), every odds-driven surface — the
    // home "Upcoming" rail, the parlay builder, the chat Coach — would go
    // empty even though real games are on today. Fall back to ESPN pickcenter
    // lines, then Bovada; BOTH expose real bookmaker odds in this exact shape
    // (mains only — alt/period ladders are unavailable during the outage,
    // which is acceptable). Done SERVER-side so the web app AND the already-
    // installed mobile app recover transparently without a client release.
    // Sports outside the fallbacks' coverage (e.g. tennis) just stay empty.
    if (out.length === 0) {
      const selfPort = process.env["PORT"] || "8080";
      const selfBase = `http://127.0.0.1:${selfPort}`;
      const tryFallback = async (pathname: string): Promise<unknown[] | null> => {
        try {
          const r = await fetch(`${selfBase}${pathname}?sport=${encodeURIComponent(sportId)}`, {
            headers: { "x-internal-call": "1" },
          });
          if (!r.ok) return null;
          const list = (await r.json()) as unknown[];
          return Array.isArray(list) && list.length > 0 ? list : null;
        } catch {
          return null;
        }
      };
      const fallback =
        (await tryFallback("/api/sports/odds-espn")) ??
        (await tryFallback("/api/sports/odds-bovada"));
      if (fallback) {
        res.json(GetOddsResponse.parse(fallback));
        return;
      }
    }

    res.json(GetOddsResponse.parse(out));
  } catch (err) {
    req.log.error({ err }, "Failed to fetch odds");
    res
      .status(502)
      .json({ error: err instanceof Error ? err.message : "Upstream error" });
  }
});

export default router;
