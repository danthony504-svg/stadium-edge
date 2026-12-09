// Coach v3, phase 2b-3: grades simulated rungs with the bundled mobile grader.
//
// Every simulated rung gets a stored verdict: qualified, or rejected with the
// mobile rules' own reason. Rungs are never filled in or skipped. If the grader
// bundle is not available, nothing is graded and the pool says so.

import type { EventMeta, QuoteStore, StoredQuote } from "./quoteStore.js";
import type { Coach3Grader } from "./graderLoader.js";
import { gradeEventLegs, type InputDeps, type InputStats } from "./graderInputs.js";
import { rungKey, type SimEntry, type SimPool } from "./simPool.js";

/** Evidence (history, defense) moves slowly, so a grade is good for a few hours. */
export const MAX_GRADE_AGE_MS = 3 * 3_600_000;
export const MAX_RUNGS_PER_GRADE_CALL = 250;

export type GradeTickResult = { events: number; rungsGraded: number; qualified: number; rejected: number; failed: number;
  graderUnavailable: boolean; inputs: InputStats | null; ms: number };

export function needsGrade(entry: SimEntry, quotePrice: number, now: number): boolean {
  const g = entry.graded;
  if (!g) return true;
  return g.simulatedAt !== entry.simulatedAt || g.gradedPrice !== quotePrice || now - g.gradedAt > MAX_GRADE_AGE_MS;
}

type Pending = { quote: StoredQuote; entry: SimEntry };

function pendingForEvent(meta: EventMeta, store: QuoteStore, pool: SimPool, now: number): Pending[] {
  const out: Pending[] = [];
  for (const quote of store.quotes(meta.sport, meta.gameId)) {
    const entry = pool.get(rungKey(quote));
    if (entry && needsGrade(entry, quote.price, now)) out.push({ quote, entry });
  }
  return out;
}

export async function runGradeTick(deps: {
  store: QuoteStore; pool: SimPool; now: () => number; maxEvents: number;
  getGrader: () => Promise<Coach3Grader | null>; inputs: InputDeps;
}): Promise<GradeTickResult> {
  const started = deps.now();
  const result: GradeTickResult = { events: 0, rungsGraded: 0, qualified: 0, rejected: 0, failed: 0, graderUnavailable: false, inputs: null, ms: 0 };
  const candidates = deps.store.allEvents()
    .filter(m => Date.parse(m.startsAt) > started)
    .map(meta => ({ meta, pending: pendingForEvent(meta, deps.store, deps.pool, started) }))
    .filter(c => c.pending.length)
    .sort((a, b) => Date.parse(a.meta.startsAt) - Date.parse(b.meta.startsAt))
    .slice(0, deps.maxEvents);
  if (!candidates.length) return result;
  const grader = await deps.getGrader();
  if (!grader) { result.graderUnavailable = true; result.ms = deps.now() - started; return result; }

  for (const { meta, pending } of candidates) {
    result.events++;
    try {
      for (let i = 0; i < pending.length; i += MAX_RUNGS_PER_GRADE_CALL) {
        const chunk = pending.slice(i, i + MAX_RUNGS_PER_GRADE_CALL);
        const { results, stats } = await gradeEventLegs(grader, meta,
          chunk.map(p => ({ quote: p.quote, sim: { hitProbability: p.entry.hitProbability, simulations: p.entry.simulations, raw: p.entry.raw } })), deps.inputs);
        result.inputs = stats;
        const at = deps.now();
        for (const r of results) {
          const p = chunk[r.index];
          if (!p) continue;
          const ok = deps.pool.setGrade(rungKey(p.quote), { status: r.status, reason: r.reason, grade: r.grade, confidencePct: r.confidencePct,
            edgePct: r.edgePct, simHit: r.simHit, composite: r.composite, gradedAt: at, gradedPrice: p.quote.price, simulatedAt: p.entry.simulatedAt });
          if (!ok) continue;
          result.rungsGraded++;
          result[r.status]++;
        }
      }
    } catch { result.failed++; }
  }
  result.ms = deps.now() - started;
  return result;
}
