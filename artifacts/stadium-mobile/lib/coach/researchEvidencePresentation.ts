/** Display-only research evidence. No model score or availability is inferred. */
export type ResearchEvidence = { used: string[]; thin: string[] };
type HistoryRoleRow = { stats: Record<string, unknown>; minutes: number | null };
type EvidencePick = { pick: string; researchEvidence?: ResearchEvidence };

export function researchEvidenceParagraph(pick: EvidencePick): string {
  const evidence = pick.researchEvidence;
  return evidence ? `${pick.pick}\nEvidence used: ${evidence.used.join(" · ")}.${evidence.thin.length ? ` Thin evidence: ${evidence.thin.join(", ")}.` : ""}` : "";
}

/** Only remove the exact, complete evidence suffix when it is on the cards. */
export function researchSummaryForCards(note: string, picks: readonly EvidencePick[]): string {
  if (!picks.length || picks.some(pick => !pick.researchEvidence)) return note;
  const suffix = picks.map(researchEvidenceParagraph).join("\n\n");
  return note.endsWith("\n\n" + suffix) ? note.slice(0, -suffix.length - 2) : note;
}

export function researchAltBadgeCaption(isAlt: boolean) {
  return isAlt ? "Alternate posted line · verified research evidence" : "Verified research evidence";
}

function count(value: unknown): number | null {
  if (typeof value === "string" && !/^\d+$/.test(value.trim())) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function average(values: number[], label: string): string | null {
  return values.length >= 3 ? `recent role ${(values.reduce((sum, n) => sum + n, 0) / values.length).toFixed(1)} ${label}/game (${values.length} games)` : null;
}
function statAverage(rows: readonly HistoryRoleRow[], keys: string[], label: string, ambiguous: ReadonlySet<string>) {
  const values = rows.flatMap(row => {
    for (const key of keys) {
      if (ambiguous.has(key)) continue;
      const n = count(row.stats[key]);
      if (n !== null) return [n];
    }
    return [];
  });
  return average(values, label);
}

/** Use only explicitly named observed columns, never infer snaps from touches. */
export function researchRoleEvidence(sport: string, market: string, rows: readonly HistoryRoleRow[], ambiguous: ReadonlySet<string>): ResearchEvidence {
  const used: string[] = [], thin: string[] = [];
  const add = (s: string | null) => { if (s) used.push(s); };
  if (sport === "nfl" || sport === "ncaaf") {
    const nflverse = sport === "nfl" ? statAverage(rows, ["nflverseOffenseSnaps"], "offensive snaps", ambiguous) : null;
    const snaps = nflverse ?? statAverage(rows, ["offenseSnapCount","offensiveSnaps","offenseSnaps"], "offensive snaps", ambiguous) ??
      statAverage(rows, ["snapCount", "totalSnaps", "SNAPS"], "snaps", ambiguous);
    add(nflverse ? nflverse + " · nflverse / Pro Football Reference historical snap counts (CC BY 4.0)" : snaps);
    if (!snaps) {
      if (market.startsWith("player_reception")) add(statAverage(rows, ["receivingTargets", "TGTS"], "receiving targets", ambiguous));
      if (market.startsWith("player_rush")) add(statAverage(rows, ["rushingAttempts", "CAR"], "rushing attempts", ambiguous));
      if (market.startsWith("player_pass")) add(statAverage(rows, ["passingAttempts"], "passing attempts", ambiguous));
      if (!used.length) thin.push("verified football snap or opportunity counts unavailable");
      else thin.push("verified snap counts unavailable");
    }
  } else if (sport === "mlb") {
    add(market.startsWith("pitcher_")
      ? statAverage(rows, ["battersFaced", "BF"], "batters faced", ambiguous)
      : statAverage(rows, ["plateAppearances", "PA"], "plate appearances", ambiguous));
    if (!used.length) thin.push("verified baseball participation counts unavailable");
  } else if (["nba", "wnba", "ncaab", "ncaaw", "nhl", "soccer"].includes(sport)) {
    const minutes = rows.flatMap(row => {
      if (!ambiguous.has("MIN") && row.minutes !== null && row.minutes > 0) return [row.minutes];
      const toi = sport === "nhl" && !ambiguous.has("TOI") && typeof row.stats.TOI === "string" ? /^(\d+):([0-5]\d)$/.exec(row.stats.TOI) : null;
      return toi ? [Number(toi[1]) + Number(toi[2]) / 60] : [];
    });
    add(average(minutes, "minutes"));
    if (!used.length) thin.push("recent minutes unavailable");
  } else {
    thin.push("verified sport-specific role data unavailable");
  }
  return { used, thin };
}
