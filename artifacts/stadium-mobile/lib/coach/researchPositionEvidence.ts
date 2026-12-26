import type { FootballOppDefenseSlice } from "../footballRushDefense.ts";

const basketball = new Set(["nba", "wnba", "ncaab"]);
const football = new Set(["nfl", "ncaaf"]);
const labels: Record<string,string> = {
  PG: "point guards", SG: "shooting guards", SF: "small forwards", PF: "power forwards", C: "centers",
  G: "guards (G/PG/SG grouped)", F: "forwards", QB: "quarterbacks", RB: "running backs", FB: "fullbacks",
  WR: "wide receivers", TE: "tight ends", LW: "left wings", RW: "right wings", W: "wings", D: "defensemen",
};
function positionFor(sport: string, raw: string | null | undefined): string | null {
  const p = raw?.trim().toUpperCase() ?? "";
  if (basketball.has(sport)) return /^(PG|SG|SF|PF|C|G|F)$/.test(p) ? p : null;
  if (football.has(sport)) return p === "HB" ? "RB" : /^(QB|RB|FB|WR|TE)$/.test(p) ? p : null;
  if (sport === "nhl") return /^(C|LW|RW|W|F|D)$/.test(p) ? p : null;
  if (sport === "soccer") {
    const aliases: Record<string,string> = { DF: "D", MF: "M", FW: "F" };
    return aliases[p] ?? (/^(GK|D|CB|LB|RB|WB|M|CM|DM|AM|LM|RM|F|ST|CF|LW|RW)$/.test(p) ? p : null);
  }
  return null;
}
type Evidence = { used: string[]; thin: string[]; rankAdjustment: number; conflicts?: boolean };
const absent = (why: string): Evidence => ({ used: [], thin: [why], rankAdjustment: 0 });
const fmt = (n: number) => Number(n.toFixed(2)).toString();

/** Observed positional context, not an individual forecast. A verified adverse
 * completed game sample can hold a candidate. Never substitute another position/market/league.
 */
export function researchPositionEvidence(opts: {
  sport: string; opponentId: string; position?: string | null; market: string;
  line: number; side: "Over" | "Under"; defense?: FootballOppDefenseSlice | null;
  cutoff: number; minimumGames: number;
}): Evidence {
  const { sport, opponentId, defense, cutoff, minimumGames, line, side } = opts;
  if (sport === "mlb") return absent("verified batter/pitcher handedness matchup splits unavailable; team-wide context only");
  const position = positionFor(sport, opts.position);
  if (!position) return absent("verified position-specific matchup unavailable (position unresolved or unsupported)");
  const bound = defense?.positionEvidence;
  if (!bound || bound.sport !== sport || bound.teamId !== opponentId) return absent("verified position-specific matchup unavailable");
  if (bound.state === "pending") return absent("position-specific matchup still loading; team-wide context only");
  const pack = bound.pack;
  if (!pack?.source || !Number.isFinite(Date.parse(pack.receivedAt)) || Date.parse(pack.receivedAt) > cutoff ||
      !Number.isFinite(line)) return absent("verified position-specific matchup unavailable");
  const market = opts.market.replace(/_alternate$/, "");
  const rows = pack.thresholds?.filter(row => row.market === market && row.position === position) ?? [];
  const starterCohort = sport === "soccer" && pack.source === "ESPN completed opposing starting lineups; starters only (substitutes excluded)";
  const posName = sport === "soccer" ? (starterCohort ? ({ GK: "starting goalkeepers", D: "starting defenders", M: "starting midfielders", F: "starting forwards" } as Record<string,string>)[position] ?? position : position) : sport === "nhl" && position === "F" ? "forwards"
    : basketball.has(sport) && position === "F" ? "forwards (F/SF/PF grouped)" : labels[position] ?? position;
  const stat = market.replace(/^player_/, "").replaceAll("_", " ").replace("rush yds", "rushing yards")
    .replace("pass yds", "passing yards").replace("reception yds", "receiving yards");
  const used: string[] = [];
  let gamesCount = 0;
  let rankAdjustment = 0;
  let conflicts = false;
  if (rows.length === 1) {
    const games = rows[0]!.games;
    const signed = football.has(sport) && ["player_pass_yds","player_rush_yds","player_reception_yds"].includes(market);
    if (Array.isArray(games) && new Set(games.map(g => g.eventId)).size === games.length &&
        games.every(g => typeof g.eventId === "string" && g.eventId.trim() && Date.parse(g.date) < cutoff &&
          Array.isArray(g.values) && g.values.every(v => Number.isFinite(v) && (signed || v >= 0)))) {
      // Empty position groups are not zero performances or a defensive stop.
      const observed = games.filter(g => g.values.length > 0);
      gamesCount = observed.length;
      const values = observed.flatMap(g => g.values);
      if (gamesCount >= minimumGames && values.length) {
        const clears = values.filter(v => side === "Over" ? v > line : v < line).length;
        const pushes = values.filter(v => v === line).length;
        // Equal weight per completed game, not per player entry. Pushes are
        // neutral. Shrink the bounded descriptive tie-break toward zero for
        // small samples; never reinterpret it as EV, probability. A negative observed support is adverse evidence.
        const support = observed.reduce((sum, game) => sum + game.values.reduce((n, value) =>
          n + (value === line ? 0 : (side === "Over" ? value > line : value < line) ? 1 : -1), 0) / game.values.length, 0) / gamesCount;
        rankAdjustment = starterCohort ? 0 : 2 * support * gamesCount / (gamesCount + 5);
        conflicts = !starterCohort && support < 0;

        used.push(`opponent vs ${posName}: ${fmt(values.reduce((sum,v)=>sum+v,0)/values.length)} ${stat} per recorded player entry (${gamesCount} games, ${values.length} entries; ${pack.source})`);
        used.push(`${clears}/${values.length} opposing ${posName} entries were ${side} ${line} ${stat}${pushes ? ` (${pushes} equal to line)` : ""}; historical sample, not this player's win probability`);
      }
    }
  }
  // A pooled per-36 rate is a separate statistic. Only exact primary positions
  // have such rows; broad G/F groups must not borrow PG/SG/SF/PF rates.
  const rateRows = (pack.rows ?? []).filter(r => basketball.has(sport) && !["G","F"].includes(position) &&
    r.position === position && r.market === market && Number.isSafeInteger(r.games) && r.games >= minimumGames &&
    Number.isSafeInteger(r.appearances) && r.appearances >= r.games &&
    Number.isFinite(r.minutes) && r.minutes > 0 && Number.isFinite(r.per36) && r.per36 >= 0 &&
    Date.parse(r.firstGame) <= Date.parse(r.lastGame) && Date.parse(r.lastGame) < cutoff);
  if (rateRows.length === 1) {
    const r = rateRows[0]!;
    used.push(`opponent vs ${posName}: ${fmt(r.per36)} ${stat} per 36 pooled minutes (${r.games} games, ${r.appearances} appearances; ${pack.source})`);
  }
  return used.length ? { used, thin: [], rankAdjustment, ...(conflicts ? { conflicts: true } : {}) } : absent(gamesCount > 0
    ? `position-specific matchup sample: ${gamesCount}/${minimumGames} required games; team-wide context only`
    : "verified position-specific matchup unavailable for this market; team-wide context only");
}
