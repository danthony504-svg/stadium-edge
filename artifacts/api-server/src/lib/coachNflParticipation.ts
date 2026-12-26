// Historical PFR snap counts via nflverse (CC BY 4.0; https://github.com/nflverse/nflverse-data).
// Exact ESPN athlete and event crosswalks only. No name matching or inferred snaps.
// Optional, bounded background load; never fetch from an interactive Coach request.
export type NflParticipation = { position: string; offenseSnaps: number };
type Row = Record<string, string>;
const BASE = "https://github.com/nflverse/nflverse-data/releases/download/";
const TTL = 6 * 60 * 60_000;
const MAX_BYTES = 16 * 1024 * 1024;
export const NFL_PARTICIPATION_SOURCE = "nflverse / Pro Football Reference historical snap counts (CC BY 4.0)";

function csv(input: string, required: string[]): Row[] {
  const lines: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const endField = () => { row.push(field); field = ""; };
  const endRow = () => { endField(); if (row.some(Boolean)) lines.push(row); row = []; };
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (c === '"') {
      if (quoted && input[i+1] === '"') { field += '"'; i++; }
      else if (quoted || !field) quoted = !quoted;
      else throw Error("invalid CSV quote");
    } else if (!quoted && c === ",") endField();
    else if (!quoted && c === "\n") endRow();
    else if (!quoted && c === "\r") { if (input[i+1] !== "\n") endRow(); }
    else field += c;
  }
  if (quoted) throw Error("unterminated CSV quote");
  if (field || row.length) endRow();
  const header = lines.shift()?.map(s => s.replace(/^\uFEFF/, "")) ?? [];
  if (new Set(header).size !== header.length || required.some(k => !header.includes(k))) throw Error("NFL participation schema mismatch");
  return lines.map(values => {
    if (values.length !== header.length) throw Error("NFL participation row width mismatch");
    return Object.fromEntries(header.map((h,i)=>[h,values[i]!]));
  });
}
function uniquePairs(rows: Row[], left: string, right: string, validLeft: RegExp, validRight: RegExp) {
  const forward = new Map<string, Set<string>>(), reverse = new Map<string, Set<string>>();
  for (const row of rows) {
    const a = row[left] ?? "", b = row[right] ?? "";
    if (!validLeft.test(a) || !validRight.test(b) || b === "NA") continue;
    const f = forward.get(a) ?? new Set<string>(); f.add(b); forward.set(a,f);
    const r = reverse.get(b) ?? new Set<string>(); r.add(a); reverse.set(b,r);
  }
  const result = new Map<string,string>();
  for (const [a, set] of forward) if (set.size === 1) {
    const b = [...set][0]!; if (reverse.get(b)?.size === 1) result.set(b,a);
  }
  return result;
}

export function buildNflParticipationIndex(playersCsv: string, gamesCsv: string, snapsCsv: string, season: number) {
  const players = csv(playersCsv, ["espn_id","pfr_id"]);
  const games = csv(gamesCsv, ["espn","game_id","season","home_team","away_team","home_score","away_score"]);
  const snaps = csv(snapsCsv, ["game_id","season","pfr_player_id","position","team","opponent","offense_snaps"]);
  const player = uniquePairs(players, "espn_id", "pfr_id", /^\d+$/, /^[A-Za-z0-9]+$/);
  const counts = new Map<string,number>();
  for (const g of games) counts.set(g.game_id ?? "", (counts.get(g.game_id ?? "") ?? 0)+1);
  const completed = games.filter(g => counts.get(g.game_id ?? "") === 1 && g.season === String(season) && /^\d+$/.test(g.home_score ?? "") &&
    /^\d+$/.test(g.away_score ?? "") && g.home_team && g.away_team && g.home_team !== g.away_team);
  const event = uniquePairs(completed, "espn", "game_id", /^\d+$/, /^\d{4}_\d{2}_[A-Z]+_[A-Z]+$/);
  const byGame = new Map(completed.map(g=>[g.game_id,g]));
  const index = new Map<string,NflParticipation>();
  const seen = new Set<string>();
  for (const row of snaps) {
    const athlete = player.get(row.pfr_player_id ?? ""), eventId = event.get(row.game_id ?? ""), game = byGame.get(row.game_id);
    if (!athlete || !eventId || !game || row.season !== String(season)) continue;
    const key = eventId + "#" + athlete;
    if (seen.has(key)) { index.delete(key); continue; }
    seen.add(key);
    if (!((row.team === game.home_team && row.opponent === game.away_team) || (row.team === game.away_team && row.opponent === game.home_team))) continue;
    if (!/^[A-Z]{1,3}$/.test(row.position ?? "") || !/^\d+$/.test(row.offense_snaps ?? "")) continue;
    const offenseSnaps = Number(row.offense_snaps);
    if (!Number.isSafeInteger(offenseSnaps) || offenseSnaps > 200) continue;
    index.set(key,{position: row.position!, offenseSnaps});
  }
  return index;
}

let current: { index: Map<string,NflParticipation>; expires: number; season: number } | undefined;
let inflight: Promise<boolean> | undefined;
async function download(path: string): Promise<string> {
  const response = await fetch(BASE + path, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok || !response.body) throw Error("NFL historical participation source unavailable");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) { await reader.cancel(); throw Error("NFL participation source too large"); }
      text += decoder.decode(value,{stream:true});
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}
/** The same bounded, public-source download and exact join used by the background warmer. */
export async function loadNflParticipationIndex(season: number) {
  if (!Number.isInteger(season) || season < 1999 || season > 2100) throw Error("invalid NFL season");
  const [players,games,snaps] = await Promise.all([download("players/players.csv"),download("schedules/games.csv"),download("snap_counts/snap_counts_" + season + ".csv")]);
  return buildNflParticipationIndex(players,games,snaps,season);
}
export async function warmNflParticipation(now = Date.now()): Promise<boolean> {
  // Explicit rollout flag: validate the source's coverage before enabling.
  if (process.env.COACH_NFLVERSE_EVIDENCE !== "1") return false;
  const d = new Date(now), season = d.getUTCFullYear() - (d.getUTCMonth() < 7 ? 1 : 0);
  if (current && current.season === season && current.expires > now) return true;
  if (!inflight) inflight = (async () => {
    try {
      const index = await loadNflParticipationIndex(season);
      if (!index.size) return false;
      current = {index,season,expires:Date.now()+TTL};
      return true;
    } catch { return false; }
    finally { inflight = undefined; }
  })();
  return inflight;
}
export function peekNflParticipation(eventId: string, athleteId: string, now = Date.now()): NflParticipation | undefined {
  if (process.env.COACH_NFLVERSE_EVIDENCE !== "1" || !current || current.expires <= now) return undefined;
  return current.index.get(eventId + "#" + athleteId);
}

/** Only the history wire payload is enriched; simulation inputs stay unchanged. */
export function withNflSnapStats(sport: string, eventId: string, athleteId: string, date: string | null, stats: Record<string,string>, now = Date.now(), lookup = peekNflParticipation) {
  if (sport !== "nfl" || !date || !(Date.parse(date) < now)) return stats;
  const observed = lookup(eventId,athleteId,now);
  return observed ? {...stats,nflverseOffenseSnaps:String(observed.offenseSnaps)} : stats;
}
export function hasWarmNflParticipation(now = Date.now()) {
  return process.env.COACH_NFLVERSE_EVIDENCE === "1" && Boolean(current && current.expires > now);
}
