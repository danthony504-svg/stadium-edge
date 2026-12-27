/** ESPN schedule provenance for Coach's college-basketball opponent packs.
 * The site endpoint can return a partial regular-season schedule (especially for
 * non-Division I opponents). A short returned history is NOT the team's actual
 * season total. Verify the exact team and year before using either response. */
export type CoachScheduleEvent = {
  id?: string;
  date?: string;
  competitions?: Array<{ status?: { type?: { completed?: boolean } } }>;
};
export type CoachSchedule = {
  season?: { year?: number; type?: number };
  team?: { id?: string; groups?: { id?: string } };
  events?: CoachScheduleEvent[];
};
export type VerifiedNcaabSchedule = {
  events: CoachScheduleEvent[];
  seasonYear: number;
  /** True only when the required identity-verified sources responded. */
  verified: boolean;
  sourceCount: number;
  groupId?: string;
};
function matches(s: CoachSchedule, teamId: string, year: number): boolean {
  return s?.team?.id === teamId && s.season?.year === year && Array.isArray(s.events);
}
export function completedCoachScheduleEvents(events: CoachScheduleEvent[], now: number): CoachScheduleEvent[] {
  const byId = new Map<string, CoachScheduleEvent>();
  for (const event of events) {
    if (typeof event?.id !== "string" || !event.id || typeof event.date !== "string" ||
        !Number.isFinite(Date.parse(event.date)) || Date.parse(event.date) >= now ||
        event.competitions?.[0]?.status?.type?.completed !== true) continue;
    if (!byId.has(event.id)) byId.set(event.id,event);
  }
  return [...byId.values()].sort((a,b)=>Date.parse(b.date!)-Date.parse(a.date!));
}

export async function resolveCoachNcaabSchedule(
  initial: CoachSchedule, teamId: string, now: number,
  readRegular: (year:number)=>Promise<CoachSchedule>,
): Promise<VerifiedNcaabSchedule> {
  // ESPN labels NCAA basketball seasons by the calendar year in which they end.
  // The supplied year must be from this exact team's verified response, not a
  // guessed prior-season lookup. Do not use an unbound or malformed schedule.
  const year=initial?.season?.year;
  const date=new Date(now);
  const expectedYear=date.getUTCFullYear()+(date.getUTCMonth()>=6?1:0);
  if (!Number.isSafeInteger(year) || year!==expectedYear || !matches(initial,teamId,year!)) throw Error("Unverified NCAAB team schedule");
  const recent=completedCoachScheduleEvents(initial.events!,now);
  const result:VerifiedNcaabSchedule={events:recent,seasonYear:year!,verified:true,sourceCount:1,
    ...(typeof initial.team?.groups?.id==="string"?{groupId:initial.team.groups.id}:{})};
  if (recent.length >= 5) return result;
  // Even a default response labelled regular season can be missing events.
  // Repeat once with the explicitly bound same-season regular schedule.
  try {
    const regular=await readRegular(year!);
    if (!matches(regular,teamId,year!) || regular.season?.type !== 2) return {...result,verified:false};
    return {...result,sourceCount:2,events:completedCoachScheduleEvents([...initial.events!,...regular.events!],now)};
  } catch {
    return {...result,verified:false};
  }
}
