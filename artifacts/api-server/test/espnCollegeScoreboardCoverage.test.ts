import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fetchEspnScoreboardDays } from "../src/lib/espnScoreboardFetch.js";
import { espnScoreboardDayKeys } from "../src/lib/espnScoreboardWindow.js";

const fixture = JSON.parse(readFileSync(new URL(
  "../src/lib/fixtures/espn-college-scoreboards-2026-12-05.json",
  import.meta.url,
), "utf8"));

for (const [sport, path] of [
  ["mbb", "basketball/mens-college-basketball"],
  ["wbb", "basketball/womens-college-basketball"],
] as const) {
  test(`requests the grouped ${sport} scoreboard`, async () => {
    const data = fixture[sport];
    const events = await fetchEspnScoreboardDays(path, ["20261205"], async url => {
      assert.equal(url, data.grouped.url);
      return data.grouped;
    });
    assert.equal(events.length, data.grouped.events.length);
    assert.ok(events.length > data.default.events.length);
  });
}

test("fetches the next UTC date for an 8 PM Central tip", async () => {
  const now = Date.parse("2026-12-05T12:00:00-06:00");
  const tip = { id: "overnight-tip", date: "2026-12-06T02:00:00Z" };
  const days = espnScoreboardDayKeys(now);
  const events = await fetchEspnScoreboardDays<typeof tip>(
    "basketball/mens-college-basketball", days, async url => ({
      events: new URL(url).searchParams.get("dates") === "20261206" ? [tip] : [],
    }),
  );
  assert.deepEqual(events, [tip]);
});
