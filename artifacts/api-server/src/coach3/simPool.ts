// Coach v3, phase 2a: simulated rung pool.
//
// One entry per posted rung (event, player, market, side, line) holding the
// simulation result and the exact quote it was simulated against. A rung is
// stale for grading when the price moved or the sim is older than its allowed
// age. Grading itself is phase 2b and reads from here.

export type GradeRecord = {
  status: "qualified" | "rejected";
  /** Named reason from the mobile qualification rules. "ok" when qualified. */
  reason: string;
  grade: string | null;
  confidencePct: number | null;
  edgePct: number | null;
  simHit: number | null;
  composite: number | null;
  gradedAt: number;
  /** Quote price the grade was computed at. */
  gradedPrice: number;
  /** Which simulation the grade used. */
  simulatedAt: number;
};

export type SimEntry = {
  sport: string;
  gameId: string;
  player: string;
  athleteId: string | null;
  marketKey: string;
  side: "Over" | "Under";
  line: number;
  /** Price the sim was run against. */
  simulatedPrice: number;
  simulatedAt: number;
  hitProbability: number | null;
  /** Draws behind the hit probability. The exact-market rule needs 10,000. */
  simulations: number | null;
  /** The sim's full result row, kept so the grader can read provenance and context. */
  raw: Record<string, unknown>;
  /** Set by the grading step. Absent means not graded yet. */
  graded?: GradeRecord;
};

export const rungKey = (e: { sport: string; gameId: string; athleteId: string | null; player: string; marketKey: string; side: string; line: number }) =>
  `${e.sport}:${e.gameId}:${e.athleteId ?? e.player}:${e.marketKey}:${e.side}:${e.line}`;

export class SimPool {
  private entries = new Map<string, SimEntry>();
  private lastSimAt = new Map<string, number>();
  private readonly maxEntries: number;
  constructor(maxEntries = 20_000) { this.maxEntries = maxEntries; }

  set(entry: SimEntry): void {
    // A fresh simulation replaces the entry and clears the old grade.
    this.entries.set(rungKey(entry), { ...entry, graded: undefined });
    if (this.entries.size > this.maxEntries) {
      const oldest = [...this.entries.entries()].sort((a, b) => a[1].simulatedAt - b[1].simulatedAt);
      for (const [key] of oldest.slice(0, this.entries.size - this.maxEntries)) this.entries.delete(key);
    }
  }

  setGrade(key: string, record: GradeRecord): boolean {
    const e = this.entries.get(key);
    if (!e || e.simulatedAt !== record.simulatedAt) return false;
    e.graded = record;
    return true;
  }
  get(key: string): SimEntry | undefined { return this.entries.get(key); }
  forEvent(sport: string, gameId: string): SimEntry[] {
    return [...this.entries.values()].filter(e => e.sport === sport && e.gameId === gameId);
  }
  markGameSimulated(sport: string, gameId: string, at: number): void { this.lastSimAt.set(`${sport}:${gameId}`, at); }
  lastGameSimAt(sport: string, gameId: string): number | undefined { return this.lastSimAt.get(`${sport}:${gameId}`); }

  dropEvent(sport: string, gameId: string): void {
    for (const [key, e] of this.entries) if (e.sport === sport && e.gameId === gameId) this.entries.delete(key);
    this.lastSimAt.delete(`${sport}:${gameId}`);
  }

  stats(now: number): { rungs: number; withHit: number; ageMinutes: { p50: number | null; max: number | null }; bySport: Record<string, number>;
    graded: { graded: number; ungraded: number; qualified: number; rejected: number; byReason: Record<string, number>; bySport: Record<string, { qualified: number; rejected: number }> } } {
    const ages: number[] = [];
    const bySport: Record<string, number> = {};
    const graded = { graded: 0, ungraded: 0, qualified: 0, rejected: 0, byReason: {} as Record<string, number>, bySport: {} as Record<string, { qualified: number; rejected: number }> };
    let withHit = 0;
    for (const e of this.entries.values()) {
      if (e.hitProbability != null) withHit++;
      bySport[e.sport] = (bySport[e.sport] ?? 0) + 1;
      ages.push(Math.max(0, now - e.simulatedAt) / 60_000);
      if (!e.graded) { graded.ungraded++; continue; }
      graded.graded++;
      graded[e.graded.status]++;
      graded.byReason[e.graded.reason] = (graded.byReason[e.graded.reason] ?? 0) + 1;
      const s = (graded.bySport[e.sport] ??= { qualified: 0, rejected: 0 });
      s[e.graded.status]++;
    }
    ages.sort((a, b) => a - b);
    const r = (v: number | undefined) => (v === undefined ? null : Math.round(v * 10) / 10);
    return { rungs: this.entries.size, withHit, ageMinutes: { p50: r(ages[Math.floor(ages.length / 2)]), max: r(ages[ages.length - 1]) }, bySport, graded };
  }
}
