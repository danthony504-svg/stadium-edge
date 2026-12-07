import type { ParsedPick } from "../../components/PickCard.tsx";

export function coachTicketProbability(picks: readonly ParsedPick[]) {
  const rows = picks.map((pick, index) => {
    const p = pick.finalAiScore?.simHit;
    return { index, p: p != null && Number.isFinite(p) && p >= 0 && p <= 1 ? p : null, pick };
  });
  const independent = rows.length && rows.every(row => row.p != null)
    ? rows.reduce((product, row) => product * row.p!, 1)
    : null;
  const pairs = rows.flatMap((first, i) => rows.slice(i + 1).flatMap(second => {
    if (first.pick.sport !== second.pick.sport) return [];
    const a = first.pick;
    const b = second.pick;
    const sameEvent = a.espnEventId && b.espnEventId
      ? a.espnEventId === b.espnEventId
      : a.eventId && a.eventId === b.eventId;
    if (!sameEvent) return [];
    const bounds = first.p == null || second.p == null ? null : {
      low: Math.max(0, first.p + second.p - 1),
      high: Math.min(first.p, second.p),
    };
    return [{ first: first.index + 1, second: second.index + 1, bounds }];
  }));
  return { independent, pairs };
}
