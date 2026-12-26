import type { ParsedPick } from "../pickCardModel.ts";
import type { InjuryTeam, PlayerHistory } from "../api.ts";
import { findPlayerInjury, injuriesForMatchup } from "../injuries.ts";

/** A research status view is identity-bound; no name-search fallback or simulation. */
export function coachPlayerStatusIdentity(pick: ParsedPick) {
  if (!pick.isProp || !pick.player?.trim() || !pick.sport ||
      !pick.athleteId || !/^\d+$/.test(pick.athleteId)) return null;
  return { sport: pick.sport, athleteId: pick.athleteId, player: pick.player };
}
export function verifiedStatusHistory(pick: ParsedPick, history: PlayerHistory | undefined) {
  const id = coachPlayerStatusIdentity(pick);
  return id && history?.sport === id.sport && history.athleteId === id.athleteId ? history : null;
}
export function coachStatusInjury(pick: ParsedPick, reports: InjuryTeam[] | undefined) {
  const id = coachPlayerStatusIdentity(pick);
  if (!id) return { status:"none" } as const;
  const exact = reports?.flatMap(team => team.entries).filter(entry=>entry.athleteId === id.athleteId) ?? [];
  if (exact.length === 1) return { status:"found", entry:exact[0]! } as const;
  if (exact.length > 1) return { status:"ambiguous" } as const;
  // Old server responses may not have athlete IDs. Never match by league-wide name.
  return pick.teamAbbr ? findPlayerInjury(injuriesForMatchup(reports,[pick.teamAbbr]),id.player,id.athleteId) : {status:"none"} as const;
}
