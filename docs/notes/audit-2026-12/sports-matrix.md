# Sports requirements matrix (audit 7 Dec 2026, plan 01b)

Source of truth for the sports audit. Branch `claude/project-thread-x9cjub`, base `integration` db2e15b.
Status: **built** (proven), **partial**, **missing**, **wrong** (fixed on this branch: marked *fixed*), **n/a** (the sport has no such thing).
Evidence keys: `L` = live BFF read on the NAS, 7 Dec 17:36 UTC (`local/sports/probe-1.json`, 28 leagues); `C` = live page crawl in Edge at TV 1080 and phone
(`local/sports/out/*.png`, 43 pages, no API errors, CLS 0, no overflow, no broken images); `U`/`K`/`E` = unit / contract / e2e test files.
Not verified anywhere: real Fire TV (no device access from here), anything only visible after this branch is deployed.

## 1. Sport × page

| Sport (leagues) | Scores | Standings / rank | Game / event | Team | Player | Leaders | News | Odds | Win prob | Prediction (pre-game) | Live visual | Watch |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Basketball (NBA, WNBA, NCAA M/W) | built L | built L | built L C | built L C (*fixed* Next game) | built L C | built L | built L | built | built (own model, est.) | built (ESPN BPI predictor, labelled ESPN) | shot chart, quarters | built |
| Football (NFL) | built L | built L | built L C | built L C | built L C | built L | built L | built | built (ESPN's series; own model failed calibration) | built (ESPN FPI predictor) | drive chart (*fixed* D-pad) | built |
| Football (NCAA) | built L | built L (138 rows) | built | built | built | *fixed* (was empty) U | built | built | ESPN series | ESPN predictor | drive chart | built |
| Baseball (MLB) | built L (off-season) | built L | built (fixture U) | built | built | built L | built | built | built (own model, est.) | Elo, rank only on league page | diamond, pitch map | built |
| Hockey (NHL) | built L | built L | built L C | built L C | built L C | built L | built L | built | built (own model, est.) | ESPN predictor (own Elo not shipped: coin flip in testing) | rink shots, xG | built |
| Soccer (EPL, MLS, La Liga, Bundesliga, Serie A, Ligue 1, UCL, UEL, Liga MX) | built L | built L | built L C | built L C | built L C (portraits poor, see 3) | built L (2 boards) | built L | built (3-way) | built (own Poisson, est.) | built (Elo, est., rebuilt 7 Dec: 4,160-game test, Brier 0.589 vs 0.650) | match rail, shot map | built |
| Rugby union (Premiership, Six Nations, RWC) + league (NRL) | built L | built L | built | built | built | n/a (no leaders feed) | built L (Premiership: 0 items) | none in feed | missing | see section 4 | match rail | built |
| F1 | built L | built L (36 rows) | built | partial (constructors in standings, no team page: no team entity) | built | built L (3 boards) | built L | n/a (no free odds) | n/a | missing (no free data good enough, see 4) | grid and gaps | built |
| NASCAR, IndyCar | built L | built L | built (field) | n/a | built L (player route 200) | n/a | NASCAR 0 items L | n/a | n/a | missing | leaderboard | built |
| Tennis (ATP, WTA) | built L (off-season) | built L (rankings 100) | built | n/a | built L | n/a | built L | n/a | n/a | missing (season starts Jan; see 4) | set scores | built |
| Golf (PGA) | built L | built L (FedExCup 50) | built L C | n/a | built L (*fixed*: rows open it) | n/a | built L | n/a | n/a | missing | leaderboard | built |
| MMA (UFC) | built L | built L (by weight 122) | built (card, rounds) | n/a | built L | n/a | built L | n/a | n/a | missing | bout card | built |
| Cricket | partial (ESPN header feed live, Cricsheet results) | missing (ESPN IPL standings has metadata only off-season, see 3) | built (innings summary) | missing | missing | n/a | n/a | n/a | n/a | missing | missing | built |
| Olympics | partial (past medal tables, LA 2028 schedule) | partial | partial | n/a | missing | n/a | n/a | n/a | n/a | n/a | n/a | built |

Odds and win probability: per profile, off by default (`shared/types.ts` DEFAULT_SETTINGS `sportsOdds:false`, `sportsWinProb:false`), never for kids, hidden with hide-scores (`shared/odds.ts` oddsVisible, server `gateMarket`). Model figures carry est:true, method and sample size (`server/src/sports/models/game.ts` badge()).

## 2. Requirement lines

| R | Requirement | Status | Proof |
|---|---|---|---|
| R1 | every sport and league | built for 28 leagues; partial cricket/Olympics | L: all 28 scoreboards + standings 200; `shared/sports.ts` LEAGUES |
| R2 | per-sport scores … predictions | partial (see table; predictions gap in 4) | table above; U sports-leaders-fallback, sports-team-window; E sports-audit R2 |
| R3 | free sources only, try every gap source | built (14 free sources, all ok) | L source-health; tries in section 3 |
| R4 | real data, traceable, estimates labelled | built | K b16-sports-game-route; U game-models, odds; badges carry method + n |
| R5 | live ≤ 15 s behind source | *fixed* (was ~30–60 s) | U sports-live-freshness; `shared/sports.ts` LIVE_*; live lag figures in section 5 |
| R6 | live, recordings, coming up | built | E r33-sports-timeline, r39-record-game, b3-sports |
| R7 | one rail + top-right shortcut on sports pages | *fixed* (shortcut was missing) | E sports-audit R6 (placement, count = hub, opens Watch); `LiveDock.tsx` WatchShortcut |
| R8 | 4K by default where possible | partial | stream ranking prefers bitrate × resolution (`server/src/streamrank.ts`), live start does not cap level (`liveStart.ts capLevelToPlayerSize:false`); HEVC is scored ×0.3, so a 4K HEVC source can lose to 1080p H.264 (decision 6.4). No 4K sports channel seen; not verified on a device |
| R9 | overlays never shrink the stream, toggleable | built | `PlayerVenue.tsx` corner overlay, pointer-events none, mode off/events/pinned per sport; U player-venue |
| R10 | Multiview decision | waiting on Edison | `extras.tsx` MultiviewPage: up to 4 live tiles (Tizen 2); see decision 6.1 |
| R11 | ads per docs/sports-ads.md | built in code, not verified on a real live channel | U sports-ads; E sports-ads |
| R12 | own sports design, rest Apple TV | built | C screenshots; E r47-sports-layout gate |
| R13 | motion transform/opacity, reduced motion | built | `athlete.css`, `sports-*.css` reduced-motion blocks; E animations; no Fire TV run |
| R14 | no silhouettes, real logos, portrait fallback + counts | built; soccer portraits poor | C: no silhouette classes; initials badge (*fixed* black team colour) U sports-badge-colour; counts in section 3 |
| R15 | 3D only where accurate | built (3D court overlay scrapped; venue scene behind accuracy gate) | `venueGate`; U venue, venue-link |
| R16 | TV safe zone, 28/22 px, focus, contrast | built, small defects listed in 5 | E r47-sports-layout, zk9-sports-people; C |
| R17 | no clutter, no time estimates, no "Popular on" | built | countdowns are schedule times ("Starts in 18 min"), flagged for Edison 6.5 |
| R18 | favourites per profile, never lost | *fixed* (two devices could overwrite each other) | K sports-settings-merge; U settings-sync-clock |
| R19 | hide-scores + odds/prob switches per profile, off by default | *fixed* (player page leaked results) | E sports-audit R19, r21-sports, r48-sports-b5; K sports-kids-mutation |
| R20 | D-pad everything, Back restores | partial → *fixed* drive chart | E sports-audit R20, dpad-crawl; Back restore covered by E dpad |

## 3. Data gaps and free sources tried (7 Dec)

| Gap | Tried | Result |
|---|---|---|
| Soccer portraits (EPL 2/12 photos ok, La Liga 0/9, Bundesliga 2/12, Serie A 4/12, Ligue 1 1/8, Liga MX 0/10, UCL 3/11, MLS 17/21) | ESPN headshots; TheSportsDB; Wikipedia/Wikimedia Commons | ESPN has none for most; TheSportsDB free key "3" is permanently disabled (403, only a test key or paid); Wikimedia Commons photos now used on the player page under a strict Wikidata match with a credit line (7 Dec); elsewhere and on any doubt: initials badge in team colours |
| US leagues portraits | ESPN | 100% for NBA, WNBA, NFL, MLB, NHL, NCAAF, NCAAM, NCAAW |
| College football leaders | ESPN byathlete; ESPN site v3 leaders; ESPN core leaders | byathlete values all "-"; site v3 has them: *fixed* |
| Rugby / racing / tennis / golf / MMA leaders | ESPN | no such feed; tab hidden (correct) |
| Golf stats | ESPN core competitor statistics | per-event driving distance, accuracy, GIR, putts, birdies exist (free); strokes gained not in any free feed |
| Cricket standings, teams, players | ESPN site standings (IPL), ESPN core, ESPNcricinfo API | site standings: season metadata only off-season; core leagues empty; cricinfo 403 |
| MMA round stats | ufcstats.com, ESPN core | ufcstats behind a browser challenge; ESPN core event list ok, competition detail 404 |
| Tennis history (for a model) | Jeff Sackmann tennis_atp / tennis_wta | 2025 files not published (404); CC BY-NC-SA |
| Olympics live | Wikipedia | tables and schedule only; no live feed (next Games: Milano-Cortina done, LA 2028) |

## 4. Predictions

See SPORTS-REPORT.md section "Predictions" for the back-test.

## 5. Live checks

See SPORTS-REPORT.md section "Live checks".

## 6. Decisions for Edison

Listed in SPORTS-REPORT.md.
