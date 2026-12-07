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

The history mean uses disjoint windows, 70% latest five and 30% preceding five. With five or fewer valid recent games it uses their mean. This preserves the effective full-ten weighting and removes the duplicated last-ten calculation. For NHL goals, assists and points, the review model uses an empirical-Bayes Gamma–Poisson predictive distribution when verified prior inputs are present. The season likelihood uses the actual current-season total and game count. Other markets continue to use the explicit recent-form weights and the corrected count distributions. NHL shots remain count-only because the ESPN career stats feed labels its SOG column as shootout goals. Its league fit is available for review when an authoritative shots history can be bound.

The **15 percentage-point Coach prop edge cutoff is an interim guard**. Keep it until an untouched chronological holdout passes by sport, market and posted threshold. Freeze the code, settlement rules, thresholds and bins in advance. Use the saved pregame exact quote and verified final outcomes. Compare observed frequencies, Brier score and log loss with the no-vig closing quote at the same line and side. Report pushes separately, missing closing-quote coverage, sample counts, and intervals clustered by game. Do not use retrained or reconstructed in-sample predictions as promotion evidence.

## Empirical-Bayes fit and Lehkonen reconciliation

The fit used all 940 skaters in the NHL 2025–26 regular season, comprising 615 forwards and 325 defensemen. The predictors were the prior season (2024–25) and the two earlier seasons (2022–23 and 2023–24). Deduplicate by official NHL player ID and use games played as exposure. Fit by position and stat with maximum marginal Gamma–Poisson likelihood. The earlier career component at runtime uses verified regular-season rows before the prior season and excludes duplicate team-split rows. The fitted data are development data.

For a training athlete let the smoothed previous-season and earlier-career rates be `(goals + k * leagueRate) / (games + k)`. The personal prior center `m` is their mixture with fitted prior-season weight `w`. Fit `w`, the smoothing exposure `k`, and the Gamma rate `b` jointly. With `Y` current goals in `N` games, the posterior is Gamma(shape=`b*m + Y`, rate=`b + N`). Its predictive zero-goal probability is `((b+N)/(b+N+1))^(b*m+Y)` before matchup adjustments.

| Position and stat | Prior game-equivalents b | Prior season weight w | Smoothing games k |
| --- | ---: | ---: | ---: |
| Forward goals | 45.986 | 0.620 | 10.246 |
| Defense goals | 64.515 | 0.457 | 20.975 |
| Forward assists | 42.358 | 0.626 | 6.336 |
| Defense assists | 42.042 | 0.525 | 9.936 |
| Forward points | 24.000 | 0.694 | 4.756 |
| Defense points | 30.408 | 0.540 | 7.511 |
| Forward shots, research fit | 11.686 | 0.869 | 2.882 |
| Defense shots, research fit | 12.692 | 0.709 | 2.518 |

The earlier 50.8% estimate used the Poisson plug-in mean `(10*0.74 + 12*(13/19))/22`. The 38.9% sensitivity replaced `13/19` with `0.75*(21/70)+0.25*(144/590)` and kept the same 10-game weighted form input. The resulting pseudo-count was 7.4 goals. Using all 20 goals in 29 games with that hand-set prior instead gives 43.5% with a plug-in Poisson and 43.1% with the Gamma–Poisson predictive distribution. The fitted review model gives a center of 0.272164, posterior shape 32.515669, rate 74.985750, and an unadjusted predictive hit rate of 35.0%.

Source: the official NHL skater-summary endpoint at `https://api.nhle.com/stats/rest/en/skater/summary`, regular-season `gameTypeId=2` and the four season IDs above, sorted by player ID. Sourced regular-season athlete forecasts use `count-distribution-v4` in responses and logs. Version fields on older payloads may be absent.

## Dec 7 captured board check

The terminal NHL capture contained four posted games and 207 prop quote rows. It retained 68 forecasts matched to an exact timestamped price, covering one event. The paired count-only sensitivity replay used the same posted quotes, retained simulation payloads and mobile grading rules. It inferred each untruncated normal mean from the reported clamped mean and standard deviation before recomputing the count probability. This does not replay the new career prior. Across 26 output rows and 106 side/threshold values, 100 rounded probabilities changed. The original one-leg C+ ticket became two different C+ legs, so no identical returned leg changed letter grade, one dropped and two entered. Nine ancillary history lookups were unavailable on both replay arms. The result keeps the release audit open for the full empirical-Bayes change with complete histories, multiple sports, and closing and settlement records.

## Chronological prior validation and role-change warning

The held-out research run refit on 2024–25 and predicted 2025–26 games chronologically after each athlete's first ten games. On 2,309 forecasts per market across 1,008 games, fitted, unshrunk and legacy-distribution log losses were 0.3662, 0.4326 and 0.4074 for goals, 0.4975, 0.5623 and 0.5525 for assists, and 0.5811, 0.6257 and 0.6398 for points. The legacy distribution is reconstructed from pregame form and does not reconstruct historical matchup or odds inputs. This test does not have closing quotes and does not qualify for promotion.

When five valid recent games and a verified prior-season average are available, mark an NHL prop's ice-time change at the greater of two minutes per game or 15% of its prior-season average. This evidence label does not alter model probabilities. Playing-time adjustment is research-only. Power-play usage and line changes need verified historical deployment inputs and a chronological validation pass. Use the official NHL regular-season player game log's `shots` field, cross-checked against the NHL boxscore and bound to ESPN by verified player identity, for the future shots prior. Until then the Coach card flags shots as having an unverified shots prior.
