import { Router, type IRouter } from "express";
import { rateLimit } from "../lib/sports.js";
import {
  COACH_JIT_MAX_LEGS, coachJitRefreshEnabled, refreshCoachQuotes, type JitLegRequest,
} from "../lib/coachJitRefresh.js";

const router: IRouter = Router();
router.use("/sports/coach/refresh-quotes", rateLimit({ windowMs: 60_000, max: 12, name: "coach-jit-refresh" }));

function parseLegs(body: unknown): JitLegRequest[] | null {
  const legs = (body as { legs?: unknown } | null)?.legs;
  if (!Array.isArray(legs) || legs.length === 0 || legs.length > COACH_JIT_MAX_LEGS) return null;
  const out: JitLegRequest[] = [];
  for (const raw of legs) {
    const l = raw as Record<string, unknown>;
    if (typeof l.id !== "string" || typeof l.sport !== "string" || typeof l.eventId !== "string" ||
        typeof l.player !== "string" || typeof l.marketKey !== "string" || typeof l.side !== "string" ||
        typeof l.line !== "number" || !Number.isFinite(l.line) ||
        !/^[a-z0-9_]{1,64}$/.test(l.marketKey) || l.id.length > 80 || l.player.length > 80) return null;
    out.push({ id: l.id, sport: l.sport, eventId: l.eventId, player: l.player, marketKey: l.marketKey,
      line: l.line, side: l.side, alt: l.alt === true });
  }
  return out;
}

router.post("/sports/coach/refresh-quotes", async (req, res): Promise<void> => {
  if (!coachJitRefreshEnabled()) { res.status(404).json({ code: "COACH_JIT_REFRESH_DISABLED" }); return; }
  const legs = parseLegs(req.body);
  if (!legs) { res.status(400).json({ code: "INVALID_LEGS" }); return; }
  const apiKey = process.env.ODDS_API_KEY;
  if (!apiKey) { res.status(503).json({ code: "ODDS_API_KEY_UNAVAILABLE" }); return; }
  try {
    res.json(await refreshCoachQuotes(legs, { apiKey }));
  } catch (err) {
    req.log.warn({ err }, "coach jit refresh failed");
    res.status(502).json({ code: "COACH_JIT_REFRESH_FAILED" });
  }
});

export default router;
