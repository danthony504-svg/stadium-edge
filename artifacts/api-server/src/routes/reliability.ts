import { getAuth } from "@clerk/express";
import { mintCoachLedgerToken, verifyCoachLedgerToken } from "../lib/coachCandidateLedgerToken.js";
import { CoachLedgerMinuteLimit, CoachLedgerRequestLimit, persistCoachCandidateLedger, pruneCoachCandidateLedger } from "../lib/coachCandidateLedgerStore.js";
import { isCoachCandidateRequestId, parseCoachCandidateLedgerChunk } from "../lib/coachCandidateTracking.js";
import { coachBuildBreakdown } from "../lib/coachBuildBreakdown.js";
/**
 * Reliability Center — crash ingest, Coach events, daily digest, 90m health.
 * No owner dashboard in this phase. No secrets required from the mobile client.
 */

import { Router, type IRouter, type Request, type Response } from "express";
import { logger } from "../lib/logger";
import {
  CRASH_MAX_BODY_BYTES,
  parseAndSanitizeCrashBody,
} from "../lib/reliabilitySanitize";
import {
  COACH_EVENT_MAX_BODY_BYTES,
  isCoachReliabilityTestFixture,
  parseCoachReliabilityIngestBody,
  parseCoachRequestStart,
} from "../lib/coachReliabilityIngest";
import {
  coachReliabilityDigestStats,
  recordCoachReliabilityEvent,
} from "../lib/coachReliabilityStore";
import {
  ingestSanitizedCrash,
  pruneReliabilityEvents,
  reliabilityDigestStats,
} from "../lib/reliabilityCrashStore";
import {
  runReliabilityHealthChecks,
  summarizeHealthChecks,
} from "../lib/reliabilityHealthChecks";
import {
  runReliabilityHealthMonitor,
  runReliabilityTelegramProbe,
  type TelegramProbePhase,
} from "../lib/reliabilityHealthStore";
import {
  checkReliabilityHourlyBudget,
  crashIngestRateLimit,
} from "../lib/reliabilityIngestGuard";
import { reliabilitySecurityModelSummary } from "../lib/reliabilityPolicy";
import {
  formatDailyHealthySummary,
  sendTelegramMessage,
} from "../lib/telegramAlert";
import type { HealthCheckId } from "../lib/reliabilityHealthChecks";
import { recordCoachRequestStart } from "../lib/oddsOperationalSummary.js";
import { authorizeCronRequest } from "../lib/cronAuth";

const router: IRouter = Router();

const crashLimiter = crashIngestRateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  name: "reliability-crashes",
});

const crashHourlyLimiter = crashIngestRateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  name: "reliability-crashes-hour",
});

const coachEventLimiter = crashIngestRateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  name: "reliability-coach-events",
});

function rawBodyTooLarge(req: Request, maxBytes: number): boolean {
  const len = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(len) && len > maxBytes) return true;
  try {
    const encoded = JSON.stringify(req.body ?? {});
    return Buffer.byteLength(encoded, "utf8") > maxBytes;
  } catch {
    return true;
  }
}

/**
 * POST /api/reliability/crashes
 * Accepts sanitized crash envelopes from the mobile JS reporter.
 * Always responds quickly; never blocks product traffic on Telegram/DB issues.
 */
router.post(
  "/reliability/crashes",
  crashLimiter,
  crashHourlyLimiter,
  async (req: Request, res: Response) => {
    if (rawBodyTooLarge(req, CRASH_MAX_BODY_BYTES)) {
      res.status(413).json({ error: "payload too large" });
      return;
    }
    const event = parseAndSanitizeCrashBody(req.body);
    if (!event) {
      res.status(400).json({ error: "invalid crash payload" });
      return;
    }

    const budget = await checkReliabilityHourlyBudget();
    if (!budget.ok) {
      res.status(429).json({
        error: "ingest shed",
        reason: budget.reason,
        model: reliabilitySecurityModelSummary(),
      });
      return;
    }

    try {
      const outcome = await ingestSanitizedCrash(event);
      if (outcome.shed) {
        res.status(202).json({
          ok: true,
          accepted: false,
          deduped: false,
          shed: true,
        });
        return;
      }
      res.status(202).json({
        ok: true,
        accepted: outcome.accepted,
        deduped: outcome.deduped,
      });
    } catch (err) {
      logger.warn({ err }, "reliability crash route failed");
      // Fail soft — client must not retry-storm.
      res.status(202).json({ ok: true, accepted: false });
    }
  },
);

/**
 * POST /api/reliability/coach-events
 * Observe-only Coach integrity / fulfillment events from mobile scan path.
 * Never blocks Coach; fixtures are accepted but never Telegram-alerted.
 */
router.post(
  "/reliability/coach-events",
  coachEventLimiter,
  async (req: Request, res: Response) => {
    if (rawBodyTooLarge(req, COACH_EVENT_MAX_BODY_BYTES)) {
      res.status(413).json({ error: "payload too large" });
      return;
    }
    if (isCoachReliabilityTestFixture(req.body)) {
      res.status(202).json({
        ok: true,
        accepted: false,
        fixture: true,
        alerted: false,
      });
      return;
    }
    if (req.body?.eventType === "parlay_requested" && "startedAtMs" in req.body) {
      const start = parseCoachRequestStart(req.body);
      if (!start) {
        res.status(400).json({ error: "invalid coach request start" });
        return;
      }
      try {
        const signedIn = !!getAuth(req)?.userId;
        const accepted = await recordCoachRequestStart(start, signedIn);
        res.status(202).json({ ok: true, accepted, deduped: !accepted, alerted: false });
      } catch {
        logger.warn("Coach request start telemetry unavailable");
        res.status(202).json({ ok: true, accepted: false, alerted: false });
      }
      return;
    }
    const event = parseCoachReliabilityIngestBody(req.body);
    if (!event) {
      res.status(400).json({ error: "invalid coach reliability payload" });
      return;
    }
    try {
      // Fire-and-forget style response: await store but never throw to client.
      // Store logs [coach-rel-diag] with correlationId / Telegram / dedupe.
      const outcome = await recordCoachReliabilityEvent(event);
      logger.info(
        {
          correlationId: event.correlationId ?? null,
          requestId: event.requestId ?? null,
          eventType: event.eventType,
          updateId: event.updateId ?? null,
          appVersion: /^[a-zA-Z0-9.+_-]{1,40}$/.test(req.get("x-app-version") ?? "") ? req.get("x-app-version") : null,
          pendingOperation: event.pendingOperation ?? null,
          lastCompletedPhase: event.lastCompletedPhase ?? null,
          timeoutReason: event.timeoutReason ?? null,
          buildBreakdown: coachBuildBreakdown({ ...event }),
          failureReason: event.failureReason ?? null,
          failureCategory: event.failureCategory ?? null,
          affectedGame: event.affectedGame ?? null,
          accepted: outcome.accepted,
          alerted: outcome.alerted,
          deduped: outcome.deduped,
        },
        "[coach-rel-diag] coach-events route",
      );
      res.status(202).json({
        ok: true,
        accepted: outcome.accepted,
        deduped: outcome.deduped,
        alerted: outcome.alerted,
      });
    } catch (err) {
      logger.warn({ err }, "reliability coach-events route failed");
      res.status(202).json({ ok: true, accepted: false });
    }
  },
);

/** Signed, bounded per-candidate diagnostics. */
const candidateTrackingLimiter = crashIngestRateLimit({
  windowMs: 10 * 60 * 1000, max: 120, name: "reliability-coach-candidates",
});
const candidateStartLimiter = crashIngestRateLimit({
  windowMs: 60_000, max: 30, name: "reliability-coach-candidate-start",
});
router.post("/reliability/coach-candidates/start", candidateStartLimiter, (req, res) => {
  if (rawBodyTooLarge(req, 1024)) { res.status(413).json({ error: "payload too large" }); return; }
  let signedIn = false;
  try { signedIn = !!getAuth(req)?.userId; } catch { /* Require an authenticated Clerk session. */ }
  if (!signedIn) { res.status(401).json({ error: "Coach session required" }); return; }
  const requestId = req.body?.requestId;
  if (!isCoachCandidateRequestId(requestId)) { res.status(400).json({ error: "invalid request id" }); return; }
  const secret = process.env.COACH_LEDGER_HMAC_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) { res.status(503).json({ error: "candidate ledger unavailable" }); return; }
  res.set("Cache-Control", "no-store").json({ token: mintCoachLedgerToken(secret, requestId) });
});

router.post("/reliability/coach-candidates", candidateTrackingLimiter, async (req, res) => {
  if (rawBodyTooLarge(req, 100_000)) { res.status(413).json({ error: "payload too large" }); return; }
  const token = /^Bearer (\S+)$/i.exec(req.get("Authorization") ?? "")?.[1];
  const requestId = req.body?.requestId;
  const secret = process.env.COACH_LEDGER_HMAC_SECRET;
  if (!token || !isCoachCandidateRequestId(requestId) || !secret || Buffer.byteLength(secret) < 32
    || !verifyCoachLedgerToken(secret, requestId, token)) {
    res.status(401).json({ error: "invalid candidate ledger token" }); return;
  }
  const chunk = parseCoachCandidateLedgerChunk(req.body);
  if (!chunk) { res.status(400).json({ error: "invalid candidate ledger" }); return; }
  try {
    if (!await persistCoachCandidateLedger(chunk)) {
      res.status(409).json({ error: "candidate ledger conflict" }); return;
    }
    res.status(202).json({ accepted: true, chunkIndex: chunk.chunkIndex });
  } catch (error) {
    if (error instanceof CoachLedgerMinuteLimit) {
      res.set("Retry-After", "60").status(429).json({ error: "candidate ledger row rate limit" }); return;
    }
    if (error instanceof CoachLedgerRequestLimit) {
      res.status(400).json({ error: "candidate ledger request row limit" }); return;
    }
    logger.warn("Coach candidate ledger write failed");
    res.status(503).json({ error: "candidate ledger unavailable" });
  }
});

/**
 * POST /api/reliability/cron/digest
 * Daily healthy (or summary) Telegram + retention prune.
 * Guarded by NOTIFY_CRON_KEY (same as notifications cron).
 * Prune always runs even when Telegram is disabled / skipped.
 */
router.post("/reliability/cron/digest", async (req, res) => {
  const started = Date.now();
  if (!authorizeCronRequest(req, res)) return;
  try {
    // Prune first — retention must run even if Telegram is off.
    const pruned = await pruneReliabilityEvents();
    await pruneCoachCandidateLedger().catch(() => logger.warn("Coach candidate ledger prune failed"));
    const stats = await reliabilityDigestStats(24);
    const coach = await coachReliabilityDigestStats(24);
    // Snapshot only — individual fail/recovery pages come from the 90m monitor.
    let healthOk: boolean | null = null;
    let healthFailed: string[] | null = null;
    try {
      const checks = await runReliabilityHealthChecks({});
      const summary = summarizeHealthChecks(checks);
      healthOk = summary.ok;
      healthFailed = summary.failed;
    } catch {
      healthOk = null;
      healthFailed = null;
    }

    const text = formatDailyHealthySummary({
      ...stats,
      coach,
      healthOk,
      healthFailed,
    });
    const sent = await sendTelegramMessage(text);
    res.json({
      ok: true,
      pruned,
      stats,
      coach,
      healthOk,
      healthFailed,
      telegram: sent,
      durationMs: Date.now() - started,
      model: reliabilitySecurityModelSummary(),
    });
  } catch (err) {
    logger.error({ err }, "reliability digest cron failed");
    res.status(500).json({ error: "digest failed" });
  }
});

/**
 * POST /api/reliability/cron/health
 * 90-minute health monitor — Telegram only on failure / recovery.
 */
router.post("/reliability/cron/health", async (req, res) => {
  const started = Date.now();
  if (!authorizeCronRequest(req, res)) return;
  try {
    const synthetic =
      req.body &&
      typeof req.body === "object" &&
      (req.body as { syntheticFail?: unknown }).syntheticFail;
    const forceFail =
      synthetic && typeof synthetic === "object"
        ? (synthetic as Record<string, string>)
        : undefined;

    const outcome = await runReliabilityHealthMonitor({
      forceFail: forceFail as Partial<Record<HealthCheckId, string>> | undefined,
    });
    res.json({
      ok: true,
      healthy: outcome.ok,
      failed: outcome.failed,
      passed: outcome.passed,
      alerted: outcome.alerted,
      recovered: outcome.recovered,
      deduped: outcome.deduped,
      checks: outcome.checks,
      durationMs: Date.now() - started,
      model: reliabilitySecurityModelSummary(),
    });
  } catch (err) {
    logger.error({ err }, "reliability health cron failed");
    res.status(500).json({ error: "health cron failed" });
  }
});

/**
 * POST /api/reliability/cron/telegram-probe
 * Production-safe Telegram proof: fail → 30m dedupe → recovery for
 * check id `telegram_probe` only. Does not fail real health checks.
 * Guarded by NOTIFY_CRON_KEY. Prefer this over health `syntheticFail`.
 */
router.post("/reliability/cron/telegram-probe", async (req, res) => {
  const started = Date.now();
  if (!authorizeCronRequest(req, res)) return;
  try {
    const body =
      req.body && typeof req.body === "object"
        ? (req.body as { phases?: unknown; phase?: unknown })
        : {};
    let phases: TelegramProbePhase[] | undefined;
    if (typeof body.phase === "string") {
      const p = body.phase.trim().toLowerCase();
      if (p === "fail" || p === "dedupe" || p === "recover") {
        phases = [p];
      }
    } else if (Array.isArray(body.phases)) {
      const parsed = body.phases
        .map((p) => String(p).trim().toLowerCase())
        .filter(
          (p): p is TelegramProbePhase =>
            p === "fail" || p === "dedupe" || p === "recover",
        );
      if (parsed.length > 0) phases = parsed;
    }

    const outcome = await runReliabilityTelegramProbe({ phases });
    res.json({
      ok: true,
      probe: outcome,
      durationMs: Date.now() - started,
      model: reliabilitySecurityModelSummary(),
    });
  } catch (err) {
    logger.error({ err }, "reliability telegram probe failed");
    res.status(500).json({ error: "telegram probe failed" });
  }
});

export default router;
