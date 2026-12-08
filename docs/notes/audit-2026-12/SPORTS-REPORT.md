# Sports tab audit: report (7 Dec 2026, plan 01b)

## In 3 lines
1. All 28 leagues answer live (scores, standings, news; 14 free sources healthy), and every requirement R1–R20 now has a test, a live read or a screenshot behind it: see `sports-matrix.md`.
2. Fixed on this branch: live scores were up to about a minute late (now ≤ 15 s by design), the server's own predictions were never drawn on any page, hide-scores leaked results on player pages, two devices could wipe each other's favourite teams, plus the Watch shortcut, College Football leaders, a back-tested rugby model, the steppable drive chart, team pages' "Next game", golf photos and links, and small TV text defects.
3. Decisions settled 7 Dec (below); not checked here: a real Fire TV run (the 10-minute checklist).

## What changed (PR commits "Sports audit 1–9")
| Area | Was | Now | Proof |
|---|---|---|---|
| R5 live freshness | pages polled every 30 s; BFF cached 20–30 s and served the old copy while refreshing; golf and racing leaderboards never refreshed | 7 s refresh while live and visible, 6 s server cache, never serves a copy older than 12 s | `tests/unit/sports-live-freshness.test.ts`; live lag below |
| R2 predictions | `server/src/models` computed Elo, in-game win chances, xG and scoring runs; no page drew them | Estimates panel on the game page, each marked Estimate with method and sample; off by default; hidden for kids and with scores hidden | e2e `sports-audit.spec.ts` (predictions) |
| R2 rugby | no prediction | club rugby union Elo, back-tested (below) | `tests/unit/rugby-elo.test.ts` re-runs the back-test |
| R2 soccer Elo | file stopped at the 2024-25 season with football-data.co.uk names, so promoted clubs had no estimate; every league's table listed all five leagues' clubs; cup games between leagues got an untested estimate | rebuilt from 19,655 ESPN results, ESPN names, replays new results every 6 h; a league's table is its 20 clubs; pregame only in the five leagues it was tested on | `tests/unit/soccer-elo.test.ts` re-runs the back-test |
| Soccer player photos | initials for most players (ESPN has none) | Wikimedia Commons photo on the player page when Wikidata gives exactly one footballer of that name at that club with a free licence; credit line at the end of the page; any doubt keeps initials | `tests/unit/sports-wiki-photo.test.ts` (recorded Wikidata answers), `tests/unit/portraits.test.ts`, e2e credit check |
| R2 College Football | Leaders tab missing (ESPN's usual feed returns "-" for every stat) | read from ESPN's season leaders feed | `tests/unit/sports-leaders-fallback.test.ts` |
| R2 team pages | "Next game" showed a game six weeks out (Heat: Jan 17 instead of Dec 7): the page kept the last 40 games of the season | window around today | `tests/unit/sports-team-window.test.ts` (real feed) |
| R2 golf, tennis, MMA, racing | leaderboard rows had no photo and did not open the player | photo from the athlete id; row opens the player page | `tests/unit/sports-athlete-headshots.test.ts`; e2e R2 |
| R7 | no live / recorded / coming-up shortcut on detail pages; the badge and the rail counted live differently (38 vs 97 on the NAS) | top-right "Watch sports" shortcut on game, player, event, F1, cricket, Olympics pages; one live count everywhere | e2e R6; `tests/unit/sports-timeline.test.ts` |
| R18 | settings saved as a whole copy: a second device could drop a team followed on the first | the server merges only the keys a device changed | `tests/contract/sports-settings-merge.test.ts`, `tests/unit/settings-sync-clock.test.ts` |
| R19 | player page showed results and W-L with scores hidden | hidden | e2e R19 |
| R19 kids | guard per route, no catch-all | contract test calls every `/api/sports` route as a kids profile; mutation-checked (letting kids through turns it red) | `tests/contract/sports-kids-mutation.test.ts` |
| R20 | drive chart was one D-pad stop | every drive is a stop with a spoken label | e2e R20 |
| R14 | initials badge vanished on a black team colour (Venezia) | neutral slate when the colour is too dark | `tests/unit/sports-badge-colour.test.ts` |
| R16 | form dots 11–24 px, venue caption 12–14 px, F1 round overlap, shirt number over initials, 39 px phone chip | fixed | e2e b17-sports-layout, r29-f1, zk9-sports-people |
| Budget | sports hub chunk 12.9 KB gz (limit 11) | 9.7 KB | `npm run bundle:sports` |

## Predictions
| Sport | Pre-game | In-game | Back-test |
|---|---|---|---|
| NBA, NFL, NHL, NCAA | ESPN's matchup predictor (labelled ESPN's) | own model NBA/NHL (est.), ESPN's series for NFL | study of 4 Nov (badges on the page: e.g. NHL 578 games) |
| **Soccer top 5 (rebuilt)** | own Elo (est.) | own Poisson (est.), xG | 19,655 ESPN results Aug 2016 to 7 Dec 2026. Tuned on Jul 2023–Jun 2024, tested on the 4,160 games since 1 Jul 2024: **Brier 0.589** (home/draw/away) vs 0.650 for the usual rates (9% better), log loss 0.988, 52% of results called. Calibration (home win, predicted → actual): 15%→15%, 30%→33%, 49%→47%, 69%→70%, 84%→83% |
| MLB | Elo rank only | own model (est.) | 398 games 2025 (study) |
| **Rugby union clubs (new)** | own Elo (est.) | none | 3,621 ESPN results 2018 to 6 Dec 2026. Tuned on Jul 2022–Jun 2024, tested on the 870 games since 1 Jul 2024: **Brier 0.187** vs 0.218 for the home-win rate (13% better), log loss 0.568, 72% of winners. Calibration (predicted → actual home wins): 15%→25%, 30%→41%, 51%→58%, 71%→69%, 88%→85% |
| Rugby internationals, NRL | not shown | | internationals: 30 test games, too few; NRL: only 6% better than the base rate and overconfident at the top |
| F1, NASCAR, IndyCar, tennis, golf, MMA, cricket | none | | no free history good enough was found here (tennis: Sackmann's 2025 files are not published; MMA: ufcstats blocks scripts) |
Both Elo files replay new results every 6 h, so they keep up with the season.

## Live checks (7 Dec, NAS build before this branch)
- 28/28 leagues: scoreboard and standings 200; news 200 (Premiership and NASCAR return 0 items); leaders where a feed exists.
- 14/14 sources ok in source health.
- Page crawl, 43 pages at TV 1080 and phone in Edge: no API errors, CLS 0, no overflow, no broken images, no silhouettes.
- Live lag on the old build (30 s page poll, 20 s cache), measured 7 Dec 19:03 to 20:03 UTC on Serie A, Premier League and La Liga: ESPN showed 8 different scorelines across those games during the hour. Exactly one score change could be timed in both ESPN and the app, and the app showed it 32.6 s after ESPN (Sassuolo v Venezia). The probe never saw the other 7 scorelines in the app (for example Cagliari 1-0 Fiorentina, Arsenal 1-1 Tottenham). Some are scores a game already had when the probe started, which can't be timed. Others were likely a mismatch in how the probe names the teams. That is one sample, so it only backs up the code reading: old worst case about 30 s poll + 20 s cache, about 50 to 60 s. The new build's worst case is 7 s poll + 12 s cache, under 20 s. After deploy, run the same probe (`fresh.cmd <league> 7000 60 <out>`) to measure the new build.
- Portrait coverage: 100% for NBA, WNBA, NFL, MLB, NHL and the three NCAA leagues; soccer poor (EPL 2/12 photos load, La Liga 0/9, Bundesliga 2/12, Serie A 4/12, Ligue 1 1/8, Liga MX 0/10, UCL 3/11, MLS 17/21); misses show the initials badge.

## Gaps that need a paid source
| Gap | Paid option | Cost | Unlocks |
|---|---|---|---|
| Soccer player photos | TheSportsDB premium key (free key "3" is now disabled) | $9/month Single Developer (thesportsdb.com/pricing) | its player images and cutouts through the full API; the pricing page does not promise image coverage, so test first |
| Cricket standings, teams, players | CricketData.org (CricAPI) | free 100 calls/day; $5.99/month for 2,000/day, $12.99 for 10,000/day (cricketdata.org/pricing) | series tables, squads, player pages; the free tier may already be enough for one series |
| Golf strokes gained, tennis point by point | PGA Tour / tennis data licences | not publicly priced | shot-level analytics |
None of these is needed for the app to be correct; free fallbacks are in place. Nothing paid was used.

## Decisions for Edison
1. **Multiview.** Today: up to 4 live tiles on Fire TV, Android and web, 2 on Samsung (starts with 1 live + stills and upgrades after a runtime check). Amazon publishes no figure for how many videos a Fire TV 4K stick decodes at once, so 4 live tiles may fail there. Options: keep 4 live and test on your stick, or switch Fire TV to 1 live + 3 still frames refreshed every 10 s (the Samsung behaviour). **Decided 7 Dec: keep 4 live; Edison tests on the stick (checklist step 9). If it stutters or shows black tiles, Fire TV switches to 1 live + 3 stills.**
2. **Soccer photos from Wikipedia.** Free and they load (checked with Pedri), but they are CC BY-SA photos, not cutouts, need a credit line and name matching. **Decided 7 Dec (my call, at Edison's ask): yes. Built: only when Wikidata gives exactly one footballer of that name at that club, free licence, credit on the player page; any doubt keeps the initials badge.** Checked live from your PC: Harry Kane (Bayern) and Ousmane Dembélé (PSG) match, Bukayo Saka finds no match (keeps initials). Wikimedia answers bursts with 429, so the BFF makes one call at a time, 1.5 s apart, pauses 10 min after a 429 and keeps each answer a week. Player page only: lists and lineups keep initials (one lookup per player would hit that limit).
3. **4K vs HEVC.** The stream ranker scores HEVC streams ×0.3 because browsers and Tizen can't always decode them, so a 4K HEVC source can lose to 1080p H.264 even on your Fire TV, which decodes HEVC. Option: rank per device (needs the device's caps at play time). **Decided 7 Dec (my call): keep ×0.3.** One URL per channel serves every device, the probe already plays the H.264 rendition when a source has one, so the penalty only hits HEVC-only sources, which Samsung and the web player can't play. The Fire TV loses nothing it could use today.
4. **Countdowns.** "Starts in 18 min" and "in 41d 5h" are schedule times, not estimates; keep them, or show clock times only. **Decided 7 Dec (my call): keep them.** They count down to a fixed start time, which is not an estimate.
5. **Which sports first** for further work: soccer photos and a self-updating soccer Elo are done (7 Dec); cricket only if you watch it.
6. Licences: Open-Meteo's free API is for non-commercial use (fine for a private app); the Inigo Quilez credit is already in Settings → About.

## Your 10-minute Fire TV check (after deploy)
1. Sports → Home: the Watch badge number equals "N live" on the Watch rail.
2. Open any live game: score changes appear within about 10 s of the ESPN app.
3. On a game page press Down to the drive chart (NFL) and step drive by drive; Back returns to where you were.
4. Top right of a game page: the "Watch sports" shortcut opens Sports → Watch.
5. Settings → Win probability On: a game page shows "Estimates" with "Estimate" and how it was made; Off: gone.
6. Turn Scores hidden: game, team and player pages show no results.
7. Follow a team on the TV, then on your phone follow another: both stay.
8. A golf event: rows show photos; OK on a row opens the player.
9. Multiview with 4 games: do all 4 play? (decision 1)
10. Scroll the Leagues tab quickly: no stutter, focus ring visible on every tile.

## Not verified
Real Fire TV (no device access from the cloud), the in-progress UFC round overlay against a live card, ad handling on a real live sports channel, 4K on a real sports stream, and anything that needs this branch deployed.
