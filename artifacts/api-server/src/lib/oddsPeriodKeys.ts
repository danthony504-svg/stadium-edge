/** Men's NCAA basketball uses halves. Do not reserve credits for quarter keys. */
export function filterGamePeriodOddsKeys(sportKey: string, keys: readonly string[]): string[] {
  return sportKey === "basketball_ncaab" ? keys.filter(key => !/_q[1-4]$/.test(key)) : [...keys];
}
