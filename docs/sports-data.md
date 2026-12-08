# Sports data (batch 1)

What the BFF serves for sports, where each figure comes from, how long it is kept, and what happens when a source breaks. Server and shared code only: `shared/sports*.ts`, `shared/odds*.ts`, `shared/models.ts`, `server/src/{espn*,weather,venues,source-health,sports-*}.ts`, `server/src/{models,open,sync}/`.

## Rules that hold everywhere

- **Kids profiles get no sports data.** Every route checks `sportsOk` (not a kids profile). Routes answer 403 (or an empty body for lists); no new route skips it.
- **Odds and win probability are two separate switches** per profile (`?odds=1`, `?prob=1`), off by default, hidden together with hide-scores, labelled "Informational only". `gateMarket` (shared/odds.ts) strips `odds`, `matchup.odds`, `winProb*`, `models` and `matchup.prob` according to the two switches.
- **Models are estimates.** Every model figure carries `est: true`, a `method` (one line) and `n` (what it was checked on). Exact arithmetic (basketball scoring runs) is not a model and has no `est`.
- **Free sources only, no keys.** Polite `User-Agent` (`evsiu-media/1.0 (household sports app)`), about 2 requests per second to ESPN (token bucket, 6 concurrent), disk cache by TTL class.
- **Sources the NAS cannot reach are not used:** NBA cdn / stats, F1 livetiming, ClubElo, tennis-data, Sackmann, Understat.

## De-vigged odds (shared/odds-math.ts, shared/odds.ts)

- Two outcomes: multiplicative. Three outcomes (soccer 1X2): Shin (1993), solved by bisection.
- **No fair numbers without a draw price** for a three-way sport: a two-way line for a three-outcome sport is wrong, so `fair` is absent and `fairMethod` says why. `mlDraw` is carried on `odds`, `draw` on `matchup.prob`.
- Property tests: fair probabilities sum to 1, Shin never gives the favourite less than multiplicative does, round trips American <-> decimal.

## Routes (all `GET`, adult profiles only)

| Route | Query | Payload |
|---|---|---|
| `/api/sports/player/career` | `league`, `id` | `PlayerCareer` `{tables:[{key,label,columns,rows:[{label,season,team,values}]}], asOf, source}` |
| `/api/sports/player/splits` | `league`, `id`, `season?` | `PlayerSplits` `{columns, groups:[{key,label,rows}]}` |
| `/api/sports/player/gamelog` | `league`, `id`, `season?` | `PlayerGameLog` `{season, seasons, columns, types:[{...rows}]}` |
| `/api/sports/team/depth` | `league`, `id` | `TeamDepth` `{formations:[{name, positions:[{label, athletes}]}]}` |
| `/api/sports/team/injuries` | `league`, `id` | `TeamInjuries` `{items:[{athlete, status, type, side, returnDate, comment}]}` |
| `/api/sports/league/team-stats` | `league` | `LeagueTeamStats` (every team, every stat, ranked where ESPN ranks) |
| `/api/sports/ratings` | `league` | Elo `{shipped, use, est, ratings}`: NBA and NFL rank only, NHL not shipped, soccer and MLB with a caveat |
| `/api/sports/source-health` | none | `SourceHealthReport` `{asOf, sources:[{id,label,state,enabled,killSwitch,credit,lastOk,ageSec,consecutiveFail,note}]}` |
| `/api/sports/open` | `kind=...` | see "Open-data modules" |

Existing routes gained fields:

- `/api/sports/game`: `venue` (`VenueInfo`: `name, city, state, indoor, grass, roof, capacity, attendance, officials, weather, weatherAttribution`), `broadcasts` (`[{market, names}]`), `models` (`GameModels`, only with `prob=1`), `odds.mlDraw`, `matchup.prob.draw`.
- `/api/sports/team`: `teamStats` (now ranked, `rankNum`, `perGame`), `teamStatsAll`, `teamStatsSource: 'core'|'site'`, `injuries`, `results` (last games with margins, streak, home / road record, average margin).
- `/api/sports/standings`: `moreColumns` plus `more` on each row (home / road, vs division, points for / against, streak, playoff chance where the feed has them).

## ESPN data fixes

- Team statistics come from the core API (`seasons/{y}/types/{1|2}/teams/{id}/statistics`) because only it carries ranks; the site API is the fallback (`teamStatsSource`). Season keys: NBA and NHL are named by the year they end (Nov 2026 = 2027), NFL and MLB by start year, European soccer by start year from July.
- Per-game values are total / games played (ESPN's own per-game fields round).
- Soccer team statistics (possession, shots, passes, tackles) are read from the soccer summary.
- NBA score glitches: scores are smoothed with a running maximum; NHL count-up clocks are converted to time remaining.
- MLB OPS = round(OBP, 3) + round(SLG, 3), as MLB prints it.
- Player career / splits / game log use `site.web.api` athlete routes (`/stats`, `/splits`, `/gamelog?season=`) and `statistics/byteam`.

## Models (shared/models.ts, server/src/models/)

Pure functions; fitted parameters live in `server/src/models/params/*.json` and are passed in. Output only for adult profiles with `prob=1`. With Odds off, the pregame spread / line is **not** an input (variant `lead-only`); with Odds on it is (`spread` / `pregame`).

| Model | Inputs | Notes |
|---|---|---|
| NBA win probability | lead (running max score), minutes left, optional spread | normal model of the remaining margin; checked on 620 games |
| NHL win probability | lead, minutes left, optional pregame chance | Poisson goals; hidden in OT and shootouts; limited to 5%-95% |
| MLB win probability | inning, half, outs, runners, run difference | logistic plus base-out state; extra-innings ghost runner |
| Soccer in-play | minute, goal difference | Poisson, league-average scoring, no team strength; regulation only |
| Soccer pregame | Elo from past results | only for games not started |
| Soccer xG | ESPN shot position (x*1.2, y*0.8 to the StatsBomb frame), header, penalty, free kick, corner, counter | logistic fitted on 8,288 StatsBomb shots; mapping checked on 1,393 ESPN shots: AUC 0.76, xG 124.6 vs 122 goals. Blocked shots excluded |
| Recent chances | time-decayed xG difference, last 15 min | descriptive, weak signal |
| Basketball runs | play-by-play | exact arithmetic, no `est` |
| Elo | past results | NBA / NFL rank only; MLB and soccer carry a caveat; NHL not shipped |

Not shipped: NFL win probability (ESPN's own series is used), NHL xG from ESPN plays (ESPN has shots on goal only, so the sample is miscalibrated; use api-web / MoneyPuck), NHL Elo.

## Weather (server/src/sports/weather.ts, venues.ts, data/venues.json)

- Open-Meteo `current` + `daily`, Fahrenheit / mph / inch, 15 minute cache per venue (coordinates to 3 dp). The last good reading is served flagged `stale` when the source fails.
- 28 documented WMO codes -> 7 conditions (`clear partly cloudy rain storm snow fog`) with `intensity` 1-3 and `icy`; an unknown code is `cloudy`.
- Venue coordinates: NFL (ESPN venue ids + Wikidata), MLB (statsapi venues), EPL and MLS entered by hand. Entries flagged `needsReview` are approximate. Resolution: ESPN id, then name, then a unique city in the league.
- `venue.weather` only for **open-air** venues in a game that is not finished: domes and retractable roofs (roof state unknown) never get it. The string "Weather data by Open-Meteo.com" travels as `venue.weatherAttribution` and must be shown.
- Kill switch `SRC_OPEN_METEO=off`.

## Open-data modules (`/api/sports/open?kind=`)

Answer shape: `{kind, available, source, credit, stale?, asOf, data}`. `available:false` (switched off, hidden, or not synced yet) means "leave the panel out". Bad ids answer 400 before any request.

| kind | Query | Source | Notes |
|---|---|---|---|
| `mlb-player` | `player`, `season?` | statsapi.mlb.com | season + career lines, hitting and pitching |
| `statcast` | `player`, `season?`, `type=batter|pitcher` | Baseball Savant | **one** expected-statistics CSV per season and type (24 h), picked per player: no crawl. `est:true` |
| `nhl-player` | `player` | api-web.nhle.com | season, career, last 5 |
| `nhl-xg` | `season?` | MoneyPuck | team xG for / against / share, all situations. `est:true` |
| `f1-results` | `season?`, `round=last|n` | Jolpica | classification, grid, status, fastest lap |
| `f1-standings` | `season?` | Jolpica | driver standings |
| `f1-stints` | `session` | OpenF1 | tyre strategy per driver |
| `cricket-recent` | none | Cricsheet | match summaries from the daily "recently added" zip (innings totals computed from the ball-by-ball) |
| `cricket-live` | none | ESPN scoreboard header feed | live, stumps, scheduled and just-finished cricket across every series in the window (batch 17, see below) |
| `mma-card` | `date` (YYYY-MM-DD, required), `id?` (ESPN event id) | ESPN scoreboard + core status | UFC round state per bout: scheduled rounds, live round and clock, how a finished fight ended (batch 17) |
| `olympics-medals` | `id?` (a Games id from `data.options`) | Wikipedia (wikitext) | final medal table of a past Games, IOC ordering (batch 17) |
| `olympics-schedule` | none | Wikipedia (wikitext) | LA 2028 competition calendar: gold-medal events per sport per day, Pacific time (batch 17) |
| `statsbomb-competitions`, `statsbomb-matches` | `competition`, `season` | StatsBomb open data | historical only |
| `nfl-games` | `season?`, `team?`, `week?` | nflverse, synced nightly to SQLite | scores, roof, surface, temperature, wind, spread, total |

### Batch 17: the three source gaps (cricket live, UFC rounds, Olympics)

The four kinds `cricket-live`, `mma-card`, `olympics-medals`, `olympics-schedule` are **soft**: whatever goes wrong (source off, hidden, backing off, timeout, HTTP error, changed shape, nothing stored) the answer is `{kind, available:false, reason}` with HTTP 200, never an error. Bad input (`date`, `id`) is still a 400 before any request. Each page shows its own "unavailable" note and keeps working with the sections that are available. Fault-injection contract tests: `tests/unit/sports-gaps.test.ts` (500, 429, bad JSON, wrong shape, rejected fetch, hang, kill switch, stale copy).

| Module | Source and URL | Cache | Verified |
|---|---|---|---|
| `cricket-live` | ESPN `site.api.espn.com/apis/personalized/v2/scoreboard/header?sport=cricket` (keyless; the earlier note "ESPN has no cricket feed" was only true of `/sports/cricket/scoreboard`, which 404s). Shape: `sports[0].leagues[].events[]` with `status` pre/in/post, `summary` ("Live", "Stumps", "Scheduled"), `competitors[].score` (ESPN's own line, "290 & 134/5 (46 ov) (f/o)"), `fullStatus.longSummary`, `notes[]` (toss, matchdays, close of play). | 20 s (live class), disk, stale copy on failure | **Live-verified 2026-11-05**: 19 matches, 9 in play, parsed from the real feed; the fixture `tests/fixtures/open/espn_cricket_header.json` is a trimmed real answer |
| `mma-card` | ESPN `site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard?dates=YYYYMMDD` (rounds from `format.regulation.periods`, round and clock from `status.period` / `displayClock`) and, per FINISHED bout only, core `.../mma/leagues/ufc/events/{event}/competitions/{bout}/status` (`result.displayName` "KO/TKO", `result.displayDescription` "Elbows"). The core status is kept 6 h per bout; a failed status only costs that bout its method. | scoreboard 20 s (today and future) or 30 min (more than 2 days old); status 6 h | **Live-verified** for pre cards and final cards (12 bouts, methods read). **NOT verified: a bout in progress.** No card was live when this was written; the in-progress path (`Round 2 of 3 · 3:41`) is built from the same `status` object and covered by a SYNTHETIC fixture in the tests only. Check it on the next UFC night (a card on Sat 2026-11-07, Meta APEX). |
| `olympics-medals` | Wikipedia `index.php?action=raw&title=<whitelisted article>` (CC BY-SA 4.0). The `{{Medals table}}` template is parsed (`gold_USA = 40 \| silver_USA = 44 ...`, `skip_AIN = yes` = listed but unranked). Games: Milano Cortina 2026 (and Paralympics), Paris 2024 (and Paralympics), Beijing 2022, Tokyo 2020. Only these titles are ever requested. | 7 days (past-season class), disk | **Live-verified**: Paris 2024 (92 NOCs, USA 40-44-42 first), Milano Cortina 2026 (Norway 18-12-11), counts match the articles |
| `olympics-schedule` | Wikipedia `2028_Summer_Olympics` article, the calendar table between `<section begin="Calendar" />` markers, one `<!--day-->` comment per cell. | 12 h, disk | **Live-verified**: 351 gold-medal events, 21 days (July 10 to 30, Pacific time), per-sport totals agree with the table's own events column. The organising committee may still move sessions |

Notes:

- **Why Wikipedia for the Olympics:** ESPN has no Olympics feed; olympics.com / the official data endpoints answer with redirects or HTTP/2 errors to a plain client; third-party medal APIs found were hobby projects for one Games. Wikipedia's raw wikitext is free, keyless and licensed; it is an article, so a layout change is possible: the parser counts the template rows (fewer than 5 NOCs, or fewer than 20 sports in the calendar) as a shape error, and two in a row hide the module (the nightly canary also reads the 2024 table). Wikimedia asks for a descriptive User-Agent: the shared polite one is used and the request rate is one article per week per table.
- **During a Games there is still no live results feed** here: the medal tables are of completed Games. A live Games would need the organiser's feed (not free and keyless), so the page says so instead of showing a stale table as if it were live.
- Rejected sources: Cricinfo `hs-consumer-api` (403), CricAPI / Cricbuzz via RapidAPI (need keys), SofaScore (403), ESPN `site/v2/sports/olympics` (404). `static.espncricinfo.com/rss/livescores.xml` answers (score lines, `ttl` 2 min) and is a possible second source for `cricket-live`; it is Cricinfo-copyrighted text, so it is not used.
- Hide-scores: cricket scores / results, UFC results and medal tables are hidden; the state of a match or round (live, stumps, "Round 2 of 3", when it starts) is not a spoiler and stays. Kids profiles get none of this (the route answers 403 and the pages show "unavailable").
- Live check from a shell with network: `npx tsx scripts/live-verify-sports-gaps.ts`.

Nightly sync (`server/src/sync/`): nflverse `games.csv` at about 03:40 server time and 90 s after boot when the table is empty or older than a day; a failed sync leaves the previous table. Never runs under tests.

## Source health (server/src/sports/source-health.ts)

States `ok` / `stale` / `hidden`, kept across restarts (kv `srchealth`), logged as `source_state` on every change.

- Canary probes 60 s after boot and nightly at about 03:10: status, JSON shape, and for file sources the `Last-Modified` age.
- 2 consecutive failures -> `stale` (the stored copy is served, flagged); 3 failures, or 2 shape changes -> `hidden` (the module is left out). A good probe moves `hidden` -> `stale` -> `ok`.
- **429 is a back-off, not a failure:** 15 minutes, doubling up to 6 hours per consecutive 429; it never counts towards `hidden`.
- Kill switches (`SRC_<NAME>=off`): `ESPN, ESPN_CORE, MLB, SAVANT, NHL, MONEYPUCK, NFLVERSE, OPENF1, JOLPICA, F1DB, CRICSHEET, STATSBOMB, WIKIPEDIA, OPEN_METEO` (cricket live and UFC rounds ride on `ESPN` / `ESPN_CORE`; the Olympics modules on `WIKIPEDIA`).

### Cache TTL classes (server/src/sports/sports-infra.ts)

live 20 s, near-live 60 s, odds 5 min, standings and team stats 30 min, player 15 min, injuries 10 min, weather 15 min, depth 6 h, source files 12 h, Statcast 24 h, player career 12 h, past seasons 7 days.

## Credits to show

Weather data by Open-Meteo.com; Scores and stats from ESPN; MLB data from statsapi.mlb.com; Statcast data from Baseball Savant (non-commercial, per-player); Hockey xG data from MoneyPuck.com; NHL data from api-web.nhle.com; NFL data from nflverse (CC BY 4.0); F1 timing from OpenF1; F1 results from Jolpica-F1; Ball-by-ball cricket data from Cricsheet (ODC-By); Olympic medal tables and schedule from Wikipedia (CC BY-SA 4.0); Historical soccer data by StatsBomb. Each source's `credit` is in the source-health report. The weather scene's SDF helper formulas follow Inigo Quilez (iquilezles.org): credit in the About sheet.

## Weather scene (web/src/components/weather/)

One `<canvas>`: WebGL1 shader by default where a hardware GPU context exists, a Canvas2D twin when WebGL is missing, software-rendered or lost at creation, a static frame when the context is lost later or tier is Off. A frame-time probe steps Full -> Lite -> static when frames are slow. Tiers come from `html[data-fx]` (`full|lite|off`), then `prefers-reduced-motion` (static). TV: pass `tier="lite"` (about 0.5 MP, 30 fps). `?wx=gl|2d|static` forces a renderer; `weatherDiagnostics()` returns renderer, tier and measured fps. The pre-rendered video renderer is not shipped; `renderers.video` can be registered later.

**Storm flash:** at most 2 pulses per 8 s loop, one smooth pulse each (no flicker term), never more than 3 flashes in any second (it is 1). Full tier only: Lite, Off and reduced motion get none. Tests: `tests/unit/weather-backdrop.test.ts`.
