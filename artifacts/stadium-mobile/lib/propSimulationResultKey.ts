/** Scope bound Coach prop results to the ESPN event that produced them. */
export function propSimulationResultKey(key: string, espnEventId?: string | null): string {
  return espnEventId ? `espn:${espnEventId}|${key}` : key;
}
