# NCAAB official school evidence fallback

Audited December 27, 2026, for season ending 2027. This fallback does not call a
paid odds provider or the simulator. It is independent of the ESPN evidence pack;
user requests only read the alternate shared cache. The scheduled warmer is the
only caller that reads school sites.

The 19 approved school schedule sources and their observed official opponent
links are recorded in `coachNcaabSchoolSources.ts`. They are specific to the
2026–27 season and must be reviewed for a subsequent season. No arbitrary URL
from a client, cross-domain redirect, future/exhibition game, or prior-season
roster is accepted. School data is parsed into small normalized packs; raw HTML
is not stored in the shared cache. The warmer limits school reads to four
concurrent requests, 12 scheduled games per school, four roster URL attempts
per opponent, a two-minute per-school read-start deadline, seven-second request
timeouts and 2.5 MB per response. Verified ready packs cache for six hours;
incomplete packs retry after one hour.

A school pack does not mix games with an ESPN pack; the independent position
cohort must contain five distinct completed games. A school position is taken
from an official same-season roster only when name and jersey match uniquely
and the complete opposing player box reconciles to the official totals. A broad
G or F is not converted to a PG, SG, SF or PF. School roster positions describe
listed roles, not necessarily the actual lineup position for every possession.
Failed or incomplete records are not used as position samples.

## Audit

The production check at 6:44 AM Central found 44 position gaps on an 80-team
board, 27 of which had fewer than five completed ESPN records. The initial
official-source audit located team-level samples for all 19 registered schools
(147 most-recent verified completed boxes across those teams). On the corrected
final parser a replay of the real official Johns Hopkins schedule, box scores
and rosters recovered eight team samples, five fully matched position games,
ten team markets and 20 verified broad G/F market cohorts. The other 18 teams
were probed before the final parser correction; final full-position coverage for
those teams has not been confirmed. Do not mark the full-board gate green on
the basis of this audit.

Eight ESPN-short teams could not be connected to a usable official schedule
and box-score feed in this environment (403/404/503 or no validated source):
Cleary, Columbia (SC), Southern New Orleans, Brescia, Our Lady of the Lake,
Northwest Indian, Morris, and Pacific Union. These need a different verified
official or appropriately licensed historical-data source.

To explicitly re-probe the approved public sources from the API directory:

```sh
RUN_LIVE_SCHOOL_PROBE=1 node --import ./test/register-hooks.mjs test/probeNcaabSchoolEvidence.mjs 118
```

Pass an approved team ID, or omit the ID for all sources (many public reads).
The offline suite never contacts these sites. The existing five-game position
threshold and scheduled full-board verification gate remain unchanged.
