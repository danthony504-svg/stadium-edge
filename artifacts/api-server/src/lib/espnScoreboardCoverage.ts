/** Pure bounded ESPN scoreboard read with coverage metadata. */
export async function readEspnScoreboardCoverage<T>(path: string, days: readonly string[],
  load: (url: string) => Promise<{ events?: T[] }>,
): Promise<{ events: T[]; verifiedDays: string[] }> {
  const group = path === "basketball/mens-college-basketball" ? "&groups=50" : "";
  const unique = [...new Set(days)];
  if (unique.some(day => !/^\d{8}$/.test(day))) throw Error("invalid_espn_scoreboard_day");
  const batches: T[][] = new Array(unique.length);
  let next = 0, successes = 0;
  const verifiedDays: string[] = [];
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= unique.length) return;
      const url = `https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard?dates=${unique[i]}&limit=300${group}`;
      try {
        const result = await load(url);
        batches[i] = result.events ?? [];
        if (Array.isArray(result.events)) verifiedDays.push(unique[i]!);
        successes++;
      }
      catch { batches[i] = []; }
    }
  }));
  if (unique.length && !successes) throw Error("espn_scoreboard_all_days_failed");
  // Do not dedupe tournaments here: tennis/golf events can contain different
  // daily competitions under the same tournament id. Callers dedupe games.
  return { events: batches.flat(), verifiedDays: verifiedDays.sort() };
}
