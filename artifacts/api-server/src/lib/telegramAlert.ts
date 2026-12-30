/**
 * Server-only Telegram alerts for reliability events.
 * Credentials never leave the API process.
 */

import { logger } from "./logger.js";

export type TelegramSendResult =
  | { ok: true; skipped?: false }
  | { ok: true; skipped: true; reason: string }
  | { ok: false; error: string };

export function telegramConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if ((env.RELIABILITY_TELEGRAM_ENABLED ?? "1").trim() === "0") return false;
  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chat = (env.TELEGRAM_CHAT_ID ?? "").trim();
  return token.length > 10 && chat.length > 0;
}

export function formatCriticalCrashAlert(event: {
  fingerprint: string;
  errorMessage: string;
  updateId: string;
  runtimeVersion: string;
  channel: string;
  appVersion: string;
  platform: string;
  occurrenceCount?: number;
}): string {
  const n = event.occurrenceCount ?? 1;
  return [
    "🚨 Stadium Edge critical crash",
    `msg: ${event.errorMessage}`,
    `fp: ${event.fingerprint}`,
    `update: ${event.updateId}`,
    `runtime: ${event.runtimeVersion} · channel: ${event.channel}`,
    `app: ${event.appVersion} · platform: ${event.platform}`,
    n > 1 ? `occurrences: ${n} (deduped)` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export type CoachDigestTelegramStats = {
  totalRequests: number;
  requestStartEvents?: number;
  unidentifiedEvents?: number;
  cancelledEvents?: number;
  observedParlayTerminals?: number;
  successfulRequests: number;
  fulfillmentPct: number | null;
  underfillCount: number;
  legitimateUnderfillCount?: number;
  zeroResultCount: number;
  questionFailureCount: number;
  groundingFailureCount?: number;
  altMarketFailureCount?: number;
  simulationFailureCount?: number;
  scanFreezeCount?: number;
  p50Ms: number | null;
  p95Ms: number | null;
  topFailureReasons: Array<{ reason: string; count: number }>;
};

export function formatCoachReliabilityAlert(event: {
  eventType: string;
  summary: string;
  sportCategory: string;
  requestedLegCount: number | null;
  returnedLegCount: number | null;
  durationMs: number | null;
  failureReason: string;
  failureCategory?: string | null;
  realOddsAvailable: boolean | null;
  qualificationFiltersEliminated: boolean | null;
  requestId?: string | null;
  affectedGame?: string | null;
  rootCause?: string | null;
  occurrenceCount?: number;
  updateId?: string | null;
  terminalStatus?: string | null;
  loadMs?: number | null;
  enrichmentMs?: number | null;
  propSimMs?: number | null;
  scanMs?: number | null;
  oddsFetchMs?: number | null;
  simulationMs?: number | null;
  scoringMs?: number | null;
  optimizerMs?: number | null;
  responseMs?: number | null;
  gameSimMs?: number | null;
  qualificationMs?: number | null;
  finalizationMs?: number | null;
  totalMs?: number | null;
  candidatesPoolBefore?: number | null;
  candidatesPoolAfter?: number | null;
  candidatesSelected?: number | null;
  deepSimRequested?: number | null;
  deepSimCompleted?: number | null;
  qualifiedCount?: number | null;
  lastCompletedPhase?: string | null;
  pendingOperation?: string | null;
  timeoutReason?: string | null;

}): string {
  const n = event.occurrenceCount ?? 1;
  const legs =
    event.requestedLegCount != null
      ? `${event.returnedLegCount ?? 0}/${event.requestedLegCount}`
      : "—";
  return [
    "⚠️ Stadium Edge Coach alert",
    `type: ${event.eventType}`,
    `category: ${event.failureCategory ?? "—"}`,
    `summary: ${event.summary}`,
    `sport: ${event.sportCategory}`,
    `legs: ${legs}`,
    `reason: ${event.failureReason}`,
    event.requestId ? `requestId: ${event.requestId}` : null,
    event.updateId ? `updateId: ${event.updateId}` : null,
    event.terminalStatus ? `terminalStatus: ${event.terminalStatus}` : null,
    event.affectedGame ? `game: ${event.affectedGame}` : null,
    event.rootCause ? `rootCause: ${event.rootCause}` : null,
    event.durationMs != null ? `durationMs: ${event.durationMs}` : null,
    event.loadMs != null ? `loadMs: ${event.loadMs}` : null,
    event.enrichmentMs != null ? `enrichmentMs: ${event.enrichmentMs}` : null,
    event.propSimMs != null ? `propSimMs: ${event.propSimMs}` : null,
    event.scanMs != null ? `scanMs: ${event.scanMs}` : null,
    event.oddsFetchMs != null ? `oddsFetchMs: ${event.oddsFetchMs}` : null,
    event.simulationMs != null ? `simulationMs: ${event.simulationMs}` : null,
    event.scoringMs != null ? `scoringMs: ${event.scoringMs}` : null,
    event.optimizerMs != null ? `optimizerMs: ${event.optimizerMs}` : null,
    event.responseMs != null ? `responseMs: ${event.responseMs}` : null,
    event.gameSimMs != null ? `gameSimMs: ${event.gameSimMs}` : null,
    event.qualificationMs != null ? `qualificationMs: ${event.qualificationMs}` : null,
    event.finalizationMs != null ? `finalizationMs: ${event.finalizationMs}` : null,
    event.totalMs != null ? `totalMs: ${event.totalMs}` : null,
    event.candidatesPoolBefore != null ? `candidatesPoolBefore: ${event.candidatesPoolBefore}` : null,
    event.candidatesPoolAfter != null ? `candidatesPoolAfter: ${event.candidatesPoolAfter}` : null,
    event.candidatesSelected != null ? `candidatesSelected: ${event.candidatesSelected}` : null,
    event.deepSimRequested != null ? `deepSimRequested: ${event.deepSimRequested}` : null,
    event.deepSimCompleted != null ? `deepSimCompleted: ${event.deepSimCompleted}` : null,
    event.qualifiedCount != null ? `qualifiedCount: ${event.qualifiedCount}` : null,
    event.lastCompletedPhase ? `lastCompletedPhase: ${event.lastCompletedPhase}` : null,
    event.pendingOperation ? `pendingOperation: ${event.pendingOperation}` : null,
    event.timeoutReason ? `timeoutReason: ${event.timeoutReason}` : null,
    event.eventType === "coach_scan_freeze"
      ? "diagnosis: deadline reached; underlying stalled operation not established by this alert"
      : null,

    event.realOddsAvailable != null
      ? `realOddsAvailable: ${event.realOddsAvailable}`
      : null,
    event.qualificationFiltersEliminated != null
      ? `qualificationFiltersEliminated: ${event.qualificationFiltersEliminated}`
      : null,
    n > 1 ? `occurrences: ${n} (deduped)` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatCoachDailyDigestSection(
  coach: CoachDigestTelegramStats,
): string {
  const top =
    coach.topFailureReasons.length > 0
      ? coach.topFailureReasons
          .map((r) => `${r.reason}:${r.count}`)
          .join(", ")
      : "—";
  const coverageNote =
    coach.totalRequests === 0
      ? "coverage: 0 identified requests ≠ verified zero Coach usage (tip-boot crash can block client; check server chat path separately)"
      : "coverage: counts are received reliability events only";
  return [
    "🤖 Coach activity (received events)",
    `identified requests observed: ${coach.totalRequests}`,
    coach.requestStartEvents != null ? `request-start events: ${coach.requestStartEvents}` : null,
    coach.unidentifiedEvents != null ? `events without recoverable request identity: ${coach.unidentifiedEvents}` : null,
    `fully filled ticket events: ${coach.successfulRequests}`,
    `full-ticket delivery rate: ${coach.fulfillmentPct == null ? "unavailable" : `${coach.fulfillmentPct}%`}` +
      (coach.observedParlayTerminals != null ? ` (${coach.observedParlayTerminals} identified terminal attempts; timeouts included)` : ""),
    "delivery rate is not betting win rate",
    coach.cancelledEvents != null ? `cancellation events: ${coach.cancelledEvents}` : null,
    "Coach-selected prop wins/losses: unavailable — no verified delivered-pick outcome ledger connected",
    `underfill: ${coach.underfillCount}` +
      (coach.legitimateUnderfillCount != null
        ? ` (legit ${coach.legitimateUnderfillCount})`
        : "") +
      ` · zero: ${coach.zeroResultCount}`,
    `question failures: ${coach.questionFailureCount}`,
    `grounding/alt/sim/freeze: ${coach.groundingFailureCount ?? 0}/${coach.altMarketFailureCount ?? 0}/${coach.simulationFailureCount ?? 0}/${coach.scanFreezeCount ?? 0}`,
    `p50/p95 ms: ${coach.p50Ms ?? "—"} / ${coach.p95Ms ?? "—"}`,
    `top failures: ${top}`,
    coverageNote,
  ].filter(line => line != null).join("\n");
}

export function formatHealthFailureAlert(event: {
  checkId: string;
  detail: string;
  latencyMs: number;
  httpStatus?: number;
  occurrenceCount?: number;
}): string {
  const n = event.occurrenceCount ?? 1;
  return [
    "🚨 Stadium Edge health check FAILED",
    `check: ${event.checkId}`,
    `detail: ${event.detail}`,
    `latencyMs: ${event.latencyMs}`,
    event.httpStatus != null ? `http: ${event.httpStatus}` : null,
    n > 1 ? `occurrences: ${n} (deduped)` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatHealthRecoveryAlert(event: {
  checkId: string;
  detail: string;
  latencyMs: number;
}): string {
  return [
    "✅ Stadium Edge health check RECOVERED",
    `check: ${event.checkId}`,
    `detail: ${event.detail}`,
    `latencyMs: ${event.latencyMs}`,
  ].join("\n");
}

export function formatDailyHealthySummary(stats: {
  windowHours: number;
  criticalCount: number;
  distinctFingerprints: number;
  lastCriticalAt: string | null;
  coach?: CoachDigestTelegramStats | null;
  healthOk?: boolean | null;
  healthFailed?: string[] | null;
}): string {
  const coachBlock = stats.coach
    ? ["", formatCoachDailyDigestSection(stats.coach)]
    : [];

  // Server health probes (website/api/db/odds/…) — independent of crash ingest.
  const healthBlock =
    stats.healthOk == null
      ? [
          "🩺 Server health (probes)",
          "status: probe unavailable this digest run",
          "note: probe failure ≠ device crash status",
        ]
      : stats.healthOk
        ? [
            "🩺 Server health (probes)",
            "status: all checks OK (last probe)",
            "note: server OK ≠ verified client health",
          ]
        : [
            "🩺 Server health (probes)",
            `status: FAILING ${(stats.healthFailed ?? []).join(", ") || "checks"}`,
          ];

  // Crash rows in PG — received JS/client reports only. Tip-boot / native Expo
  // ErrorRecovery fatals often never reach this path.
  const crashBlock =
    stats.criticalCount === 0
      ? [
          "📱 Device crash telemetry (JS ingest)",
          `Last ${stats.windowHours}h: 0 critical crash reports received`,
          "coverage: 0 received ≠ 0 actual crashes or verified app health",
          "gap: tip-boot / Expo ErrorRecovery fatals before JS handlers do not POST",
        ]
      : [
          "📱 Device crash telemetry (JS ingest)",
          `Last ${stats.windowHours}h: ${stats.criticalCount} critical report(s) received`,
          `Distinct fingerprints: ${stats.distinctFingerprints}`,
          `Last critical: ${stats.lastCriticalAt ?? "—"}`,
          "coverage: received client reports only — not a full crash census",
        ];

  const headline =
    stats.criticalCount === 0 && stats.healthOk === true
      ? "📋 Stadium Edge reliability — daily digest (received telemetry)"
      : stats.criticalCount > 0 || stats.healthOk === false
        ? "⚠️ Stadium Edge reliability — daily digest"
        : "📋 Stadium Edge reliability — daily digest (received telemetry)";

  return [
    headline,
    "",
    ...healthBlock,
    "",
    ...crashBlock,
    ...coachBlock,
  ]
    .filter((line, i, arr) => !(line === "" && arr[i - 1] === ""))
    .join("\n");
}

/** Pure helper: should we page Telegram for this fingerprint? */
export function shouldSendCriticalTelegram(opts: {
  lastAlertedAt: Date | null | undefined;
  nowMs: number;
  dedupeWindowMs: number;
}): boolean {
  if (!opts.lastAlertedAt) return true;
  return opts.nowMs - opts.lastAlertedAt.getTime() >= opts.dedupeWindowMs;
}

/**
 * POST to Telegram Bot API. Fail-soft — never throws to callers.
 */
export async function sendTelegramMessage(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<TelegramSendResult> {
  if (!telegramConfigured(env)) {
    return { ok: true, skipped: true, reason: "telegram not configured" };
  }
  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (env.TELEGRAM_CHAT_ID ?? "").trim();
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 3500),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, "telegram send failed");
      return { ok: false, error: `http ${res.status}` };
    }
    const result: unknown = await res.json().catch(() => null);
    if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
      logger.warn("telegram response did not acknowledge delivery");
      return { ok: false, error: "telegram delivery not acknowledged" };
    }
    return { ok: true };
  } catch {
    // Never log the request URL, token, chat ID, or response body.
    logger.warn("telegram send error");
    return { ok: false, error: "send failed" };
  }
}
