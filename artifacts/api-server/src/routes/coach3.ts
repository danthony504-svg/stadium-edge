import { Router, type IRouter } from "express";
import { coach3QuoteStoreEnabled, coach3Store, lastQuoteTick } from "../coach3/quoteLoop.js";
import { coach3GradePoolEnabled, coach3SimPool, coach3SimPoolEnabled, lastGradeTick, lastSimTick } from "../coach3/simLoop.js";

const router: IRouter = Router();

// Aggregate counts and age percentiles only. No player, line or price leaves here.
router.get("/coach3/quotes/health", (_req, res): void => {
  if (!coach3QuoteStoreEnabled()) { res.status(404).json({ code: "COACH3_QUOTE_STORE_DISABLED" }); return; }
  res.json({
    stats: coach3Store.stats(Date.now()), lastTick: lastQuoteTick(),
    ...(coach3SimPoolEnabled() ? { simPool: coach3SimPool.stats(Date.now()), lastSimTick: lastSimTick(), ...(coach3GradePoolEnabled() ? { lastGradeTick: lastGradeTick() } : {}) } : {}),
  });
});

export default router;
