import { logger } from "./logger.js";

// GitHub Actions schedules are best-effort and in this repo fire only a few
// times a day, so they cannot keep the props cache fresh. The Render web
// service is a single long-lived process, so it can run the existing prebuild
// job on its own timer. Off unless PREBUILD_IN_PROCESS=1. Spend stays inside the
// existing scheduled_refresh budget and ODDS_SCHEDULED_REFRESH_DISABLED=1 still
// pauses odds calls.

const MIN_INTERVAL_MS = 5 * 60_000;
const DEFAULT_INTERVAL_MS = 15 * 60_000;

export function prebuildIntervalMs(raw = process.env.PREBUILD_INTERVAL_MS): number {
  const value = raw && /^\d+$/.test(raw) ? Number(raw) : DEFAULT_INTERVAL_MS;
  return Math.max(MIN_INTERVAL_MS, value);
}

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;
let running = false;

export function startPrebuildScheduler(
  run: () => Promise<unknown> = () => import("./prebuildJobs.js").then(m => m.runPrebuildJobs()),
): void {
  if (timer || process.env.PREBUILD_IN_PROCESS !== "1") return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await run();
      logger.info("in-process prebuild completed");
    } catch (err) {
      logger.warn({ err }, "in-process prebuild failed");
    } finally {
      running = false;
    }
  };
  const interval = prebuildIntervalMs();
  first = setTimeout(() => { void tick(); }, 60_000);
  first.unref();
  timer = setInterval(() => { void tick(); }, interval);
  timer.unref();
  logger.info({ intervalMs: interval }, "in-process prebuild scheduler started");
}

export function stopPrebuildScheduler(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = null;
  timer = null;
}
