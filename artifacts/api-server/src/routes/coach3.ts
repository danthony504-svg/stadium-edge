import { Router, type IRouter } from "express";
import { coach3QuoteStoreEnabled, coach3Store, lastQuoteTick } from "../coach3/quoteLoop.js";

const router: IRouter = Router();

// Aggregate counts and age percentiles only. No player, line or price leaves here.
router.get("/coach3/quotes/health", (_req, res): void => {
  if (!coach3QuoteStoreEnabled()) { res.status(404).json({ code: "COACH3_QUOTE_STORE_DISABLED" }); return; }
  res.json({ stats: coach3Store.stats(Date.now()), lastTick: lastQuoteTick() });
});

export default router;
