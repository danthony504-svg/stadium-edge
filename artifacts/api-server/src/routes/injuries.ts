import { Router, type IRouter } from "express";
import {
  GetInjuriesQueryParams,
  GetInjuriesResponse,
} from "@workspace/api-zod";
import { ESPN_SPORT_PATHS, cachedJson } from "../lib/sports";

const router: IRouter = Router();

type RawInjuries = {
  injuries?: Array<{
    displayName?: string;
    abbreviation?: string;
    injuries?: Array<{
      date?: string;
      athlete?: { id?: string | number; displayName?: string; position?: { abbreviation?: string } };
      status?: string;
      details?: { detail?: string; type?: string; returnDate?: string };
      shortComment?: string;
      longComment?: string;
    }>;
  }>;
};

router.get("/sports/injuries", async (req, res): Promise<void> => {
  const parsed = GetInjuriesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const sportId = parsed.data.sport.toLowerCase();
  const path = ESPN_SPORT_PATHS[sportId];
  if (!path) {
    res.status(400).json({ error: `Unsupported sport: ${sportId}` });
    return;
  }

  try {
    const data = await cachedJson(
      `injuries:${path}`,
      10 * 60 * 1000,
      async () => {
        const url = `https://site.api.espn.com/apis/site/v2/sports/${path}/injuries`;
        const r = await fetch(url);
        if (!r.ok) throw new Error(`ESPN ${r.status}`);
        return (await r.json()) as RawInjuries;
      },
    );

    const out = (data.injuries ?? []).map((team) => ({
      team: team.displayName ?? "Unknown",
      teamAbbr: team.abbreviation ?? "",
      entries: (team.injuries ?? []).map((i) => ({
        player: i.athlete?.displayName ?? "Unknown",
        athleteId: i.athlete?.id != null && /^\d+$/.test(String(i.athlete.id)) ? String(i.athlete.id) : null,
        reportedAt: i.date && Number.isFinite(Date.parse(i.date)) ? i.date : null,
        position: i.athlete?.position?.abbreviation ?? null,
        status: i.status?.trim() || "Unknown",
        description:
          i.shortComment ??
          i.details?.detail ??
          i.details?.type ??
          "No description",
      })),
    }));

    // Validate the existing response contract; preserve optional verified identity metadata.
    const validated = GetInjuriesResponse.parse(out);
    res.json(validated.map((team, ti) => ({ ...team, entries: team.entries.map((entry, ei) => ({
      ...entry, athleteId: out[ti]?.entries[ei]?.athleteId ?? null, reportedAt: out[ti]?.entries[ei]?.reportedAt ?? null,
    })) })));
  } catch (err) {
    req.log.error({ err }, "Failed to fetch injuries");
    res.json([]);
  }
});

export default router;
