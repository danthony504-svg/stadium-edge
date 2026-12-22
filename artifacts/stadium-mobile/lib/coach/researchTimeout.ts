import type { CoachRequestTiming } from "./coachRequestDeadline.ts";

/** Both the phase deadline and the enclosing deadline can win the race.
 * Report their user-visible result identically, using the recorded phase.
 */
export function researchTimeoutDetails(input: {
  timing?: CoachRequestTiming;
  loadedLines: number;
  requested: number;
  propsOnly: boolean;
  intro: string;
}): { note: string; deliveryStatus: string } {
  const timing = input.timing;
  const phase = timing?.timeoutReason === "load_deadline" || timing?.pendingOperation === "load"
    ? "loading odds and schedule"
    : timing?.timeoutReason === "context_deadline" || timing?.pendingOperation === "context"
      ? "preparing matchup context"
      : timing?.loadMs == null
        ? "loading odds and schedule"
        : "checking research evidence";
  const moneylinesNotReached = phase !== "checking research evidence" && !input.propsOnly
    ? " Moneylines not reached." : "";
  return {
    deliveryStatus: `${input.loadedLines.toLocaleString()} lines loaded · 0 legs delivered.\nPhase at cutoff: ${phase}.`,
    note: `${input.intro}\n\nReturned 0 of ${input.requested} requested legs.\nWhy it came up short:\n- Stopped at time budget while ${phase}.${moneylinesNotReached}`,
  };
}
