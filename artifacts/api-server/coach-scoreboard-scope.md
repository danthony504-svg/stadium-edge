# Coach odds-to-scoreboard scope

FCS is excluded from this grounding repair. Coach currently requests `americanfootball_ncaaf`, not `americanfootball_ncaaf_fcs`. ESPN's FCS group (81) therefore cannot explain an unbound label on the current odds board. Adding FCS later requires a separate odds scope and scoreboard group, explicit budget coverage, and binding regressions.

| Odds API key or scope | ESPN scoreboard path or identity source |
| --- | --- |
| americanfootball_nfl | football/nfl |
| basketball_nba | basketball/nba |
| basketball_wnba | basketball/wnba |
| baseball_mlb | baseball/mlb |
| icehockey_nhl | hockey/nhl |
| basketball_ncaab | basketball/mens-college-basketball, group 50 |
| americanfootball_ncaaf | football/college-football |
| mma_mixed_martial_arts | mma/ufc |
| soccer_fifa_world_cup | soccer/fifa.world |
| soccer_uefa_champs_league | soccer/uefa.champions |
| soccer_france_ligue_one | soccer/fra.1 |
| soccer_brazil_campeonato | soccer/bra.1 |
| soccer_japan_j_league | soccer/jpn.1 |
| soccer_italy_serie_b | soccer/ita.2 |
| soccer_spain_segunda_division | soccer/esp.2 |
| Dynamic ATP and WTA tournament keys | Grouped tennis scoreboard, tournament routing |
| Dynamic cricket tournament keys (IPL, international T20, ODI, Test, Big Bash, PSL, T20 World Cup, The Hundred) | Odds-derived identities, no ESPN scoreboard path in this app |
| Table tennis | Bovada fallback, no Odds API key or ESPN scoreboard path in this app |

The shared ESPN daily fetch uses a 300-event limit. Archived comparisons verified group coverage for college basketball and checked the FBS default against group 80. Other scopes above are a configuration inventory. Their live completeness remains unverified. The women's college basketball fetcher also requests group 50 when called, but there is no women's college basketball Odds API key in the current Coach mapping.

For the ordered grounding rollout, capture per-label failure reasons and per-sport totals first. Then cover exact-date and overnight team-pair disambiguation, continue scoring independently bound games, and record candidate and simulation counts. Compare a single post-release build with the historical 124/163 unbound result before enabling the daily alert. The alert destination needs confirmation.
