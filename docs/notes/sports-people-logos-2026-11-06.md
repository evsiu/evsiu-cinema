# Sports people and logos (branch zk-sports-people)

Feedback: the faceless head-and-shoulders silhouettes behind the scoreboard and the team hero are placeholders, make no sense for team games, and the league tile was letters on a gradient. This replaces them sport by sport.

## What each sport shows
| Kind | Sports | Hero |
|---|---|---|
| Person vs person | tennis, MMA / UFC, boxing | two athlete cutouts, name, record, flag (event pages: `FaceOff`, `Corner`; already existed, now fall back to an initials badge) |
| Team vs team | NFL, NBA, WNBA, MLB, NHL, soccer (all leagues), college football / basketball, rugby, cricket | team-colour wash, crest watermark and abbreviation watermark; ONE featured player under each team; after FINAL a "Player of the game" card |
| Field | F1, golf, Olympics, cycling, track | strip / podium of the leaders with photos (`Podium` top 3 on event pages; `LeadersStrip` for 3 to 5) |
| No photo | any | neutral team-coloured badge with initials. Never a body figure |
| Kids profiles | any | crests and initials only (`usePortrait` returns nothing for a kids profile; the BFF sends kids no sports data anyway) |

Featured player is chosen only from data the game page already has (`shared/sports-people.ts`, unit tested):
NFL / college football = passing leader (the starting QB); NBA / WNBA / college hoops = points leader; MLB = strikeout / pitching leader; NHL = goals / points, else saves; soccer = goals; cricket / rugby = top performer. Order: matching leader label, then any leader, then the first box-score player with a picture, else nobody (the wash stands alone). Player of the game = the better lead number of the two featured lines (tie goes to the winning side); only when the game is final and scores are shown. Spoiler-free: a started game shows no stat lines and no featured players.
Team page: `teamFace` picks the roster's QB (football), pitcher (baseball), centre / goalie (hockey), forward (soccer), else the first roster player with a photo; with no photo the logo wash is the hero.

## Logos
- `GET /api/img/logo/:scope/:dir/:id?w=` (`server/src/sports/sports-logos.ts`, helpers in `shared/sports-art.ts`). Closed list of ESPN folders only (teamlogos nfl/nba/wnba/mlb/nhl/ncaa/soccer, leagues, leaguelogos/soccer, countries), id is a short slug. Validation: image content type, > 300 bytes, PNG/JPEG/WebP magic bytes (ESPN answers a miss with a 200 HTML page). WebP with alpha, fit inside a whitelisted square (never cropped), disk cache, miss marker files (12 h; network errors 1 min), real browser User-Agent, one request at a time per host with a minimum gap, `Cache-Control: public, max-age=31536000, immutable` plus a strong ETag and 304. Behind the normal login. `SPORTS_PORTRAITS=off` also turns it off (404, pages draw the wordmark).
- The portrait route (`/api/img/portrait/:sport/:id?kind=cutout|bio|crest`) already existed with validation, miss markers and disk cache; this branch added the browser User-Agent, ETag and `immutable`.
- Web: `Badge` (every team tile and the BUF / MIN circles on the next-game card) now loads logos through the proxy, and when the feed gave a team no logo it tries ESPN's pattern for the league (`teamLogoGuess`: lower-case abbreviation for NFL/NBA/WNBA/MLB/NHL, team id for college and soccer), then the letters. `LeagueLogo` = real league logo on plain dark glass, wordmark when missing; used on the league page header and the league list.
- Not wired (needs a live check, listed in the portrait kit research): NBA `cdn.nba.com/logos`, MLB `mlbstatic.com/team-logos`, NHL `assets.nhle.com/logos` fallbacks (these use the league's own ids, which the feed does not carry on team sides), OpenF1 `headshot_url` and PGA cloudinary for F1 / golf photos.

## Mock / tests
MODE=mock has no `/api/img/*` routes (the SPA runs MockSource), so the demo draws synthetic art in the browser (`web/src/components/sportsArtMock.ts`, switched by `artMode` which MockSource sets): a ring-and-letters mark for leagues, a flat illustrated portrait for athletes. The old `/silhouette.png` bust is no longer used by the mock. Nothing in tests touches a real source. Unit: `tests/unit/sports-people.test.ts` (URL parsing, featured pick, player of the game, logo route with a fake upstream: validation, WebP, immutable, ETag/304, miss marker, no upstream call for bad input). E2E: `e2e/zk9-sports-people.spec.ts` (no `.st-cut`, two featured players per team game, player of the game only on finals, league logo tile). `SHOTS=<dir>` writes screenshots.

## Needs a live check on the NAS
1. The ESPN league logo ids / slugs in `shared/sports-art.ts` (`leagues/500/{nfl,nba,...}.png`, `leaguelogos/soccer/500/{23,19,15,10,12,9,2,2310,22}.png`, college and racing slugs) were written from the kit's patterns, not fetched here. A wrong one just draws the wordmark and is remembered as a miss for 12 h.
2. Team-logo guessing by abbreviation for the five US leagues and by id for college / soccer.
3. Real player photos: featured QB / scorer / pitcher come through the existing signed portrait route; check Bills vs Jaguars-style games show faces, and that MLB / NHL use the league CDN ids.
4. The proxy's host pacing against a real ESPN (60 ms gap) on a cold cache with a full hub page.
Smoke test: open a game page and look at `/api/img/logo/team/nfl/buf?w=160` and `/api/img/logo/league/leagues/nfl` directly.

## Removed / left
`Cut` (the silhouette) is deleted from `studioCards.tsx`; the `.st-cut` CSS in `sports-studio*.css` is now dead apart from nothing and can be removed by whoever owns that restyle. `web/public/silhouette.png` is unused by the app now.

## Gate results (mock, 6183)
typecheck, lint:compat, full vitest (3823 tests), b9-budget pass. r47 sports layout tv1080 (plain and quiet day) pass. b5-app-layout tv720 passes; tv1080 fails on the Home page's seasonal banner title (`.bt-title` "Native American Herita" clipped), not a sports page. r47 phone fails on `nba-scores gutter .st-clk` (the Studio card clock, 464 px wide on a 390 px phone): measured the same on a build without this branch, so it pre-dates it. The r47 tv1080 spec needs more than its 400 s on a loaded machine; it passed with the timeout raised. Own spec `e2e/zk9-sports-people.spec.ts` passes at tv1080, tv720 and phone.
