/**
 * Loads the bundled mobile grader (dist/coach3Grader.mjs). The bundle is built
 * from the mobile Coach modules, so the quality floors have one source of truth.
 * If the bundle is missing, Coach v3 reports grader_unavailable and grades nothing.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type Coach3Event = {
  sport: string;
  home: string;
  away: string;
  startsAt: string;
  homeTeamId?: string | null;
  awayTeamId?: string | null;
  homeAbbr?: string | null;
  awayAbbr?: string | null;
};

export type Coach3Rung = {
  player: string;
  athleteId: string | null;
  marketKey: string;
  side: "Over" | "Under";
  line: number;
  price: number;
  book: string | null;
  alt: boolean;
  eventId: string | null;
  providerUpdatedAt: string | null;
  playerTeamId?: string | null;
  position?: string | null;
  edge?: number | null;
  bookSpread?: number | null;
};

export type Coach3GradeLeg = {
  rung: Coach3Rung;
  sim: { hitProbability: number | null; simulations: number | null; nullReason?: string | null };
};

export type Coach3GradeRequest = {
  event: Coach3Event;
  legs: Coach3GradeLeg[];
  playerHistory?: Record<string, unknown>;
  teamDefenses?: Array<{ teamId: string; teamName?: string | null; def: unknown }>;
  realOdds?: unknown[];
  injuryTeams?: unknown[];
  mlbPlatoon?: Record<string, unknown>;
  mlbGameEnv?: Record<string, unknown>;
  matchupHistory?: Record<string, unknown>;
  matchupInjuries?: Record<string, unknown>;
};

export type Coach3GradeResult = {
  index: number;
  status: "qualified" | "rejected";
  reason: string;
  grade: string | null;
  confidencePct: number | null;
  edgePct: number | null;
  simHit: number | null;
  composite: number | null;
  pick: Record<string, unknown> | null;
};

export type Coach3Grader = {
  gradePropBatch(req: Coach3GradeRequest): Coach3GradeResult[];
  COACH3_GRADER_FLOORS: { pipelineVersion: string; minConfidence: number; minGrade: string };
};

let cached: Promise<Coach3Grader | null> | null = null;

export function defaultGraderPath(): string {
  if (process.env.COACH3_GRADER_PATH) return process.env.COACH3_GRADER_PATH;
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Bundled: dist/index.mjs sits next to dist/coach3Grader.mjs. Source: src/coach3 to dist.
  const sibling = path.join(here, "coach3Grader.mjs");
  if (existsSync(sibling)) return sibling;
  return path.resolve(here, "../../dist/coach3Grader.mjs");
}

export function loadCoach3Grader(file = defaultGraderPath()): Promise<Coach3Grader | null> {
  if (cached && file === defaultGraderPath()) return cached;
  const p = (async () => {
    if (!existsSync(file)) return null;
    try {
      const mod = (await import(pathToFileURL(file).href)) as Coach3Grader;
      return typeof mod.gradePropBatch === "function" ? mod : null;
    } catch {
      return null;
    }
  })();
  if (file === defaultGraderPath()) cached = p;
  return p;
}

export function resetCoach3GraderForTests(): void {
  cached = null;
}
