import { Router, type IRouter, type Request } from "express";
import { getAuth } from "@clerk/express";
import { parseResearchIdentity, readCoachAiResearch, researchConfig } from "../lib/coachAiResearch.js";
import { getCoachAiResearchStatus } from "../lib/coachAiResearchScheduler.js";
import { rateLimit } from "../lib/sports.js";

type ResearchRouteDeps = {
  userId: (req: Request) => string | null;
  enabled: () => boolean;
  rankingEnabled?: () => boolean;
  premium: (userId: string | null) => Promise<boolean>;
  read: typeof readCoachAiResearch;
};
const defaults: ResearchRouteDeps = {
  userId: req => getAuth(req)?.userId ?? null,
  enabled: () => !!researchConfig(),
  rankingEnabled: () => process.env.COACH_AI_RESEARCH_RANKING_ENABLED === "1",
  premium: async userId => (await import("../lib/subscriptionAccess.js")).userHasCoachPremiumAccess(userId),
  read: readCoachAiResearch,
};
export function createCoachAiResearchRouter(deps: ResearchRouteDeps = defaults): IRouter {
  const router: IRouter = Router();
  // Public aggregate status (no identities, notes, secrets, or costs).
  router.get("/coach/ai-research/status", (_req, res) => {
    res.json(getCoachAiResearchStatus());
  });
  // Deliberately read-only: query input can never schedule web research or spend
  // API credits. Exact ESPN identity and kickoff required, not team-name search.
  router.get("/coach/ai-research", rateLimit({ name: "coach-ai-research-read", max: 30, windowMs: 60_000 }), async (req, res) => {
    const identity = parseResearchIdentity(req.query);
    if (!identity) { res.status(400).json({ status: "invalid_identity" }); return; }
    let userId: string | null = null;
    try { userId = deps.userId(req); } catch { /* fail closed */ }
    if (!userId) { res.status(401).json({ status: "sign_in_required" }); return; }
    if (!deps.enabled()) { res.json({ status: "disabled" }); return; }
    try {
      if (!await deps.premium(userId)) { res.status(403).json({ status: "premium_required" }); return; }
      const report = await deps.read(identity);
      if (!report) { res.json({ status: "not_available" }); return; }
      // Only context, never usage metrics or eligibility/probability claims.
      const { usage: _usage, ...context } = report;
      res.json({ status: "available", context });
    } catch { res.status(503).json({ status: "not_available" }); }
  });
  // One bounded cache-read batch, independent of paid research generation.
  router.post("/coach/ai-research/ranking", rateLimit({ name: "coach-ai-research-ranking-read", max: 12, windowMs: 60_000 }), async (req, res) => {
    const raw: unknown = req.body?.events;
    if (!Array.isArray(raw) || !raw.length || raw.length > 24) {
      res.status(400).json({ status: "invalid_identity" }); return;
    }
    const identities = raw.map(parseResearchIdentity);
    if (identities.some(i => !i)) { res.status(400).json({ status: "invalid_identity" }); return; }
    let userId: string | null = null;
    try { userId = deps.userId(req); } catch { /* fail closed */ }
    if (!userId) { res.status(401).json({ status: "sign_in_required" }); return; }
    if (!deps.enabled() || !deps.rankingEnabled?.()) { res.json({ status: "disabled", contexts: [] }); return; }
    try {
      if (!await deps.premium(userId)) { res.status(403).json({ status: "premium_required" }); return; }
      const unique = [...new Map(identities.map(i => [JSON.stringify(i), i!])).values()];
      const contexts = [];
      for (let i = 0; i < unique.length; i += 4) {
        const reports = await Promise.all(unique.slice(i, i + 4).map(identity => deps.read(identity).catch(() => undefined)));
        for (const report of reports) {
          if (!report?.notes.some(note => note.signal)) continue;
          const { usage: _usage, ...context } = report;
          contexts.push({ status: "available", context });
        }
      }
      res.json({ status: "available", contexts });
    } catch { res.status(503).json({ status: "not_available", contexts: [] }); }
  });
  return router;
}
export default createCoachAiResearchRouter();
