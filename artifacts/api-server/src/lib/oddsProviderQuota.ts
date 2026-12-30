import { countOddsOperationalEvent } from "./oddsOperationalSummary.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { rateLimitHit, reserveDailyOddsCredits } from "./store.js";
import { oddsRequestTelemetry } from "./oddsRequestTelemetry.js";
import { paceOddsProvider, type PaceTiming } from "./oddsProviderPacing.js";
import { logger } from "./logger.js";
import { sendTelegramMessage } from "./telegramAlert.js";

export const ODDS_QUOTA_EXHAUSTED = "ODDS_PROVIDER_QUOTA_EXHAUSTED";

export function nextOddsQuotaReset(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

export class OddsQuotaExhausted extends Error {
  readonly resetAt: string;
  constructor(resetAt: string) {
    super(ODDS_QUOTA_EXHAUSTED);
    this.resetAt = resetAt;
  }
}

export type OddsCaller = "scheduled_refresh" | "coach_build" | "first_basket_collection" |
  "admin_test" | "live_probe" | "app_browse" | "unattributed" | "odds_cache_bootstrap" | "odds_cache_fallback" | "coach_jit_refresh";

let notifiedPeriod = "";
const notifiedThresholds = new Set<number>();
const pausedKeys = new Map<string, string>();

function headerInteger(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  return raw != null && /^\d+$/.test(raw) ? Number(raw) : null;
}

export async function sendOddsCreditAlert(text: string, env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const destination = env.ODDS_CREDIT_ALERT_WEBHOOK_URL?.trim();
  if (!destination) {
    const result = await sendTelegramMessage(text, env, fetchFn);
    return result.ok && !result.skipped;
  }
  try {
    if (new URL(destination).protocol !== "https:") return false;
    const result = await fetchFn(destination, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }), signal: AbortSignal.timeout(3000), redirect: "error",
    });
    return result.ok;
  } catch { return false; }
}

export function reportOddsOperationalAlert(kind: string, message: string): void {
  void (async () => {
    if (await rateLimitHit(`odds-ops-alert:${kind}`, 15 * 60_000, 1)) return;
    if (!await sendOddsCreditAlert(message)) logger.warn({ kind }, "odds operational alert delivery unavailable");
    else logger.info({ kind }, "odds operational alert delivered");
  })().catch(() => logger.warn({ kind }, "odds operational alert failed"));
}

export async function oddsProviderFetch(url: string, caller: OddsCaller = "unattributed", init?: RequestInit): Promise<Response> {
  const endpoint = new URL(url);
  const trace = oddsRequestTelemetry();
  return paceOddsProvider(timing => fetchMeteredOdds(url, endpoint, caller, timing, trace, init), init?.signal);
}

async function fetchMeteredOdds(url: string, endpoint: URL, caller: OddsCaller, timing: PaceTiming, trace: ReturnType<typeof oddsRequestTelemetry>, init?: RequestInit) {
  init?.signal?.throwIfAborted();
  const day = new Date().toISOString().slice(0, 10);
  const suppliedKey = endpoint.searchParams.get("apiKey");
  const isTestKey = Boolean(process.env.ODDS_TEST_API_KEY) &&
    suppliedKey === process.env.ODDS_TEST_API_KEY;
  if (isTestKey && (suppliedKey === process.env.ODDS_API_KEY ||
      (caller !== "live_probe" && caller !== "admin_test"))) {
    return Response.json({ error_code: "ODDS_TEST_KEY_ISOLATION" }, { status: 503 });
  }
  const fixedCap = caller === "odds_cache_bootstrap" ? 20 : caller === "odds_cache_fallback" ? 60 : undefined;
  const budget = process.env[`ODDS_DAILY_BUDGET_${caller.toUpperCase()}`];
  const jitCap = caller === "coach_jit_refresh" ? (budget != null && /^\d+$/.test(budget) ? Number(budget) : 500) : undefined;
  const key = createHash("sha256").update(endpoint.searchParams.get("apiKey") ?? "").digest("hex");
  const paused = pausedKeys.get(key);
  if (paused && Date.parse(paused) > Date.now()) throw new OddsQuotaExhausted(paused);
  if (isTestKey || fixedCap != null || jitCap != null || (budget != null && /^\d+$/.test(budget))) {
    const markets = endpoint.searchParams.get("markets")?.split(",").length ?? 0;
    const regions = endpoint.searchParams.get("regions")?.split(",").length ?? 1;
    const reserved = markets * regions;
    const cap = fixedCap ?? jitCap ?? (budget != null && /^\d+$/.test(budget) ? Number(budget) : 25);
    if (!await reserveDailyOddsCredits(isTestKey ? "test_key" : caller, reserved, isTestKey ? Math.min(25, cap) : cap, isTestKey)) {
      logger.warn({ ...trace, caller, day, reserved, cap }, "odds provider daily budget reached");
      if (!isTestKey) countOddsOperationalEvent("budgetBlocks");
      if (!isTestKey) reportOddsOperationalAlert(`budget-${caller}`, `Stadium Edge odds daily budget blocked ${caller} (cap ${cap} reserved credits, UTC day ${day}).`);
      return Response.json({ error_code: "LOCAL_DAILY_CREDIT_BUDGET" }, { status: 403 });
    }
  }
  const keyTier = isTestKey ? "test" : "production";
  const timeout = AbortSignal.timeout(12_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const networkStarted = performance.now();
  const response = await fetch(url, { ...init, signal }).catch((error: unknown) => {
    logger.warn({ ...trace, ...timing, networkMs: performance.now() - networkStarted, caller, keyTier, endpoint: endpoint.pathname, status: null, remaining: null, cost: null }, "odds provider request failed");
    throw error;
  });
  const remaining = headerInteger(response.headers, "x-requests-remaining");
  const cost = headerInteger(response.headers, "x-requests-last");
  const used = headerInteger(response.headers, "x-requests-used");
  const monthly = Number(process.env.ODDS_MONTHLY_CREDIT_LIMIT ?? 0);
  logger.info({ ...trace, ...timing, networkMs: performance.now() - networkStarted, caller, keyTier, endpoint: endpoint.pathname, status: response.status, remaining, cost, used }, "odds provider usage");
  if (!isTestKey && monthly > 0 && used != null) {
    const period = day.slice(0, 7);
    if (period !== notifiedPeriod) { notifiedPeriod = period; notifiedThresholds.clear(); }
    for (const percent of [70, 90]) {
      if (used * 100 < monthly * percent || notifiedThresholds.has(percent)) continue;
      notifiedThresholds.add(percent);
      logger.warn({ caller, percent, used, remaining, monthly, period }, "odds provider credit threshold");
      void sendOddsCreditAlert(`Stadium Edge Odds API usage reached ${percent}% for ${period}. ${used} of ${monthly} credits used.`).then(sent => {
        if (!sent) {
          if (notifiedPeriod === period) notifiedThresholds.delete(percent);
          logger.warn({ percent, period }, "odds credit alert delivery unavailable");
        }
      });
    }
  }
  if (response.status === 401) {
    const payload: unknown = await response.clone().json().catch(() => null);
    if (payload && typeof payload === "object" && "error_code" in payload &&
        payload.error_code === "OUT_OF_USAGE_CREDITS") {
      const resetAt = nextOddsQuotaReset();
      pausedKeys.set(key, resetAt);
      throw new OddsQuotaExhausted(resetAt);
    }
  }
  return response;
}


/** Only a server-authenticated diagnostics call may select the small-cap key. */
export function oddsDiagnosticCaller(token: string | undefined, label: string | undefined): "admin_test" | "live_probe" | null {
  const configured = process.env.ODDS_DIAGNOSTIC_TOKEN;
  if (!configured || !token || (label !== "admin_test" && label !== "live_probe")) return null;
  const provided = Buffer.from(token), expected = Buffer.from(configured);
  return provided.length === expected.length && timingSafeEqual(provided, expected) ? label : null;
}
