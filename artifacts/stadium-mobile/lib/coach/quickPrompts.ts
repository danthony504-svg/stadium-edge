/** Editable starters for the empty Coach chat; these never submit a request. */
export const COACH_WELCOME_TEXT =
  "Ask for a parlay, player props, or a game matchup. Include a sport, team, player, or number of picks to narrow your request.";

export const COACH_QUICK_PROMPTS = [
  { id: "five-leg", label: "5-Leg Parlay", ask: "Build me a 5-leg parlay" },
  { id: "seven-players", label: "7 Player Picks", ask: "Give me 7 different player props only" },
  { id: "best-props", label: "Best Player Props", ask: "Show me 5 player props only, ranked by verified research" },
  { id: "hot-picks", label: "Hot Picks", ask: "Show me 5 picks for today, ranked by verified research" },
  { id: "game-matchup", label: "Game Matchup", ask: "Analyze the matchup between " },
  { id: "seven-leg", label: "7-Leg Parlay", ask: "Build me a 7-leg parlay" },
  // Research-only Coach rankings do not measure value or price. This is a Q&A
  // starter, not a promise to optimize a ticket for payout or win probability.
  { id: "longshot", label: "Longshot Parlay", ask: "Explain longshot odds, potential payouts, and the risks of a higher-payout ticket" },
] as const;

export function shouldShowCoachQuickPrompts(opts: {
  showComposer: boolean;
  welcomeOnly: boolean;
  draft: string;
  busy: boolean;
  attachmentCount: number;
  pickingImage: boolean;
}): boolean {
  return opts.showComposer && opts.welcomeOnly && !opts.draft.trim() &&
    !opts.busy && opts.attachmentCount === 0 && !opts.pickingImage;
}
