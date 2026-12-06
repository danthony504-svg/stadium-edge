export type CoachWorkPhase = "oddsFetchMs" | "simulationMs" | "scoringMs" | "optimizerMs" | "responseMs";
export type CoachWorkPhaseTimes = Partial<Record<CoachWorkPhase, number>>;

/** Measure active wall time per phase. Concurrent spans of the same phase count once. */
export function createCoachWorkPhases(now: () => number = () => performance.now()) {
  const phases = new Map<CoachWorkPhase, { active: number; started: number; elapsed: number }>();
  const begin = (phase: CoachWorkPhase) => {
    const entry = phases.get(phase) ?? { active: 0, started: 0, elapsed: 0 };
    phases.set(phase, entry);
    if (entry.active++ === 0) entry.started = now();
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      if (--entry.active === 0) entry.elapsed += Math.max(0, now() - entry.started);
    };
  };
  return {
    begin,
    measure<T>(phase: CoachWorkPhase, work: () => T): T {
      const end = begin(phase);
      try { return work(); } finally { end(); }
    },
    async measureAsync<T>(phase: CoachWorkPhase, work: () => Promise<T>): Promise<T> {
      const end = begin(phase);
      try { return await work(); } finally { end(); }
    },
    snapshot(): CoachWorkPhaseTimes {
      const at = now();
      return Object.fromEntries([...phases].map(([phase, entry]) => [
        phase, Math.round(entry.elapsed + (entry.active ? Math.max(0, at - entry.started) : 0)),
      ]));
    },
  };
}
export type CoachWorkPhases = ReturnType<typeof createCoachWorkPhases>;
