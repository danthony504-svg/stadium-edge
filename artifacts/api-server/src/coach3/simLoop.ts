import { logger } from "../lib/logger.js";
import { coach3Store } from "./quoteLoop.js";
import type { EventMeta, QuoteStore } from "./quoteStore.js";
import { planEventSim, pickSimEvents, type SimJob } from "./simPlanner.js";
import { SimPool } from "./simPool.js";
import { runGradeTick, type GradeTickResult } from "./gradeStep.js";
import { defaultInputDeps } from "./graderInputs.js";
import { loadCoach3Grader } from "./graderLoader.js";

// In-process simulation loop for the Coach v3 rung pool. Off unless
// COACH3_SIM_POOL=1 (and it only has work when the quote store is on). Bounded
// per tick so it cannot starve request handling: one event per tick by default.

export const coach3SimPool = new SimPool();

export type SimRunner = (job: SimJob) => Promise<Array<Record<string, unknown>> | null>;
export type SimTickResult = { events: number; rungsSent: number; rungsStored: number; failed: number; ms: number };

export async function runSimTick(deps: { store: QuoteStore; pool: SimPool; simulate: SimRunner; now: () => number; maxEvents: number }): Promise<SimTickResult> {
  const started = deps.now();
  const result: SimTickResult = { events: 0, rungsSent: 0, rungsStored: 0, failed: 0, ms: 0 };
  const events = pickSimEvents(deps.store.allEvents(), deps.pool, started, deps.maxEvents);
  for (const meta of events) {
    const job = planEventSim(meta, deps.store.ladders(meta.sport, meta.gameId), deps.pool, deps.now());
    if (!job) { deps.pool.markGameSimulated(meta.sport, meta.gameId, deps.now()); continue; }
    result.events++;
    result.rungsSent += job.rungs.length;
    try {
      const rows = await deps.simulate(job);
      if (!rows) { result.failed++; continue; }
      const sent = new Map(job.rungs.map(r => [`${r.player}|${r.marketKey}|${r.line}|${r.side}`, r]));
      const at = deps.now();
      for (const row of rows) {
        const hit = typeof row.hitProbability === "number" && Number.isFinite(row.hitProbability) ? row.hitProbability : null;
        const r = sent.get(`${row.player}|${row.market}|${row.line}|${row.side}`);
        if (!r) continue;
        deps.pool.set({ sport: meta.sport, gameId: meta.gameId, player: r.player, athleteId: r.athleteId, marketKey: r.marketKey,
          side: r.side, line: r.line, simulatedPrice: r.price, simulatedAt: at, hitProbability: hit,
          simulations: typeof row.simulations === "number" && Number.isFinite(row.simulations) ? row.simulations : null, raw: row });
        result.rungsStored++;
      }
      deps.pool.markGameSimulated(meta.sport, meta.gameId, at);
    } catch { result.failed++; }
  }
  result.ms = deps.now() - started;
  return result;
}

async function simulateWithServerEngine(job: SimJob): Promise<Array<Record<string, unknown>> | null> {
  const { runPropSimsInProcess } = await import("../lib/coachSlateInProcessSims.js");
  // Deep is the default: the quick tier runs 1,000 draws and can never meet the
  // 10,000-draw exact-market rule the grader enforces. Quick is opt-in for debugging.
  const tier = process.env.COACH3_SIM_TIER === "quick" ? "quick" : "deep";
  const out = await runPropSimsInProcess({
    sport: job.meta.sport, startsAt: job.meta.startsAt, tier, homeTeam: job.meta.home, awayTeam: job.meta.away,
    homeTeamId: job.meta.homeTeamId ?? undefined, awayTeamId: job.meta.awayTeamId ?? undefined,
    props: job.rungs.map(r => ({ player: r.player, market: r.marketKey, line: r.line, side: r.side, athleteId: r.athleteId })),
  });
  return out?.rawRows ?? null;
}

export function coach3SimPoolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COACH3_SIM_POOL === "1" && env.COACH3_QUOTE_STORE === "1";
}

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;
let running = false;
let lastTick: (SimTickResult & { at: number }) | null = null;
let lastGrade: (GradeTickResult & { at: number }) | null = null;
export function lastGradeTick() { return lastGrade; }
export function coach3GradePoolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.COACH3_GRADE_POOL === "1" && coach3SimPoolEnabled(env);
}
export function lastSimTick() { return lastTick; }

export function startSimLoop(overrides: { simulate?: SimRunner } = {}): void {
  if (timer || !coach3SimPoolEnabled()) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runSimTick({ store: coach3Store, pool: coach3SimPool, simulate: overrides.simulate ?? simulateWithServerEngine, now: Date.now, maxEvents: 1 });
      lastTick = { ...result, at: Date.now() };
      if (result.events) logger.info({ result }, "coach3 sim tick");
      if (coach3GradePoolEnabled()) {
        const g = await runGradeTick({ store: coach3Store, pool: coach3SimPool, now: Date.now, maxEvents: 1,
          getGrader: () => loadCoach3Grader(), inputs: defaultInputDeps() });
        lastGrade = { ...g, at: Date.now() };
        if (g.events) logger.info({ result: g }, "coach3 grade tick");
      }
    } catch (err) { logger.warn({ err }, "coach3 sim tick failed"); }
    finally { running = false; }
  };
  first = setTimeout(() => { void tick(); }, 150_000);
  first.unref();
  timer = setInterval(() => { void tick(); }, 45_000);
  timer.unref();
  logger.info("coach3 sim loop started");
}

export function stopSimLoop(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = null; timer = null;
}

export type { EventMeta };
