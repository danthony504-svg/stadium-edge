# Player-prop simulator distribution audit

The simulator uses discrete outcomes for mapped count markets. Below a projected mean of four it draws from a Poisson distribution. At higher means it rounds the nonnegative normal approximation to whole units. Sacks use half-unit outcomes. Alternate lines use the same distribution as the base market. The client’s local empirical-history fallback and sport game simulators are separate paths.

| Sport | Count and binary markets | Continuous approximation or separate handling |
| --- | --- | --- |
| NBA and WNBA | Points, rebounds, assists, threes, points/rebounds/assists, points/rebounds, points/assists, rebounds/assists, blocks, steals, blocks/steals, turnovers. Double-double and triple-double use binary draws. | First basket needs scoring-order evidence. Quarter quotes need verified quarter stats. |
| NCAAB | Points, rebounds, assists. Double-double and triple-double use binary draws. | Existing research and delivery gates still apply. |
| NFL and NCAAF | Pass attempts, completions, passing TDs, interceptions, longest completion, rush attempts, longest rush, receptions, longest reception, targets, rushing TDs, receiving TDs, combined pass/rush/receiving TDs, sacks, tackles, defensive interceptions, kicking points and field goals. Anytime TD uses its existing binary-rate model. | Passing, rushing, receiving, and combined yardage volumes use continuous draws. First TD needs scoring-order evidence. Period props need verified period stats. |
| MLB | Hits, total bases, home runs, strikeouts, stolen bases, hits/runs/RBIs, RBIs, runs, pitcher outs. | Pitching innings are converted to outs when the source supplies valid innings notation. |
| NHL | Points, goals, assists, shots on goal and mapped saves if a verified save count and quote are supplied. | This change adds save mapping only. It does not request a new market from the odds provider. |
| Soccer | Anytime goal scorer, shots and shots on target. | First goalscorer needs scoring-order evidence. |
| Tennis, MMA, cricket, table tennis and golf | No mapped player-count markets in this simulator catalog. | Sport-specific game, fight and outright models are outside this distribution change. |

The history mean uses disjoint windows, 70% latest five and 30% preceding five. With five or fewer valid recent games it uses their mean. This preserves the effective full-ten weighting and removes the duplicated last-ten calculation. The interim low-count model shrinks toward verified older current-season games if at least ten are present, with a maximum prior weight of 12 game-equivalents. Prior season and career estimates are offline sensitivity checks until those inputs are available with verified provenance at runtime.

The **15 percentage-point Coach prop edge cutoff is an interim guard**. Keep it until an untouched chronological holdout passes by sport, market and posted threshold. Freeze the code, settlement rules, thresholds and bins in advance. Use the saved pregame exact quote and verified final outcomes. Compare observed frequencies, Brier score and log loss with the no-vig closing quote at the same line and side. Report pushes separately, missing closing-quote coverage, sample counts, and intervals clustered by game. Do not use retrained or reconstructed in-sample predictions as promotion evidence.
