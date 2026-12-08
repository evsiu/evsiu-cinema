# Requirements audit, 5 Nov 2026 (batch11 / e8fe963)

**In three lines**
1. Under-delivery is real. The loader, fonts, Up Next order, Recently played, Cancel, tile sizing, Seasons plate size and the Hold-Select layer are built and test-backed. The sports "Studio" look and the Seasons "text on the art" request are not built, and several refinements on the user's own punch list (Live NOW pill overlap, Live dock counts, Native American Heritage overflow, brand logo height) are still open.
2. Nothing here proves the live NAS runs e8fe963. The NAS (<NAS_IP>) is not reachable from this machine. The compacted transcript says the `zi` deploy was staged but not committed to the bridge. Treat "live" as UNVERIFIED until `curl /healthz` shows `"version":"e8fe963"`.
3. Why the user sees "old design on all devices": (a) the biggest sports and refinement items were never built, so a rebuilt-and-deployed app genuinely looks the same; (b) per the transcript, the deploys after zd had not landed. The web UI is served by the NAS on every launch (docs/app-updates.md), so no APK or cache is involved. The service worker is network-first for navigations.

Method: user requests come from the compaction summary in the session transcript (the file holds only the last segment; earlier messages survive only as that summary) plus the two typed messages after it. Design intent comes from the user's canvas "evsiu Media: Sports Studio and refinements" (boards R1, R2, R3, N1, 60 to 68). Code checked in `/home/claude/wt-b10`. Build `dist/web` (16:45, after the 16:44 commit) was served in mock mode on port 5518 and screenshotted with Playwright at 1920x1080 (TV), 1280x720 (TV) and 390x844 (phone). Targeted vitest: loader-fx, episode-cancel, recent-vs-upnext, upnext-recent-order, up-next-rules, janitor-policy, season-card-lite, brands: 124/124 pass. No source was changed.

Status key: DONE-VERIFIED, PARTIAL, NOT DONE, UNVERIFIED (cannot be proven here, usually needs the live NAS or a real Fire TV).

## A. Requirement matrix

| # | User words (brief) | Status | Evidence and what is missing |
|---|---|---|---|
| 1 | "sizing seems off ... reassessment on sizing for all things" | PARTIAL | `e2e/r47-sports-layout.spec.ts` gates overflow, floors and overlap on 36 sports pages at 6 viewports. Screenshots show defects the gate does not catch (items 3, 4, 26, 27). |
| 2 | "text seems weird" | PARTIAL | Type floors enforced (22/28 px TV). Open: kicker line in the league header wraps to two lines and crowds the title (nba-scores-tv1080). |
| 3 | "some tile logos" | UNVERIFIED | Brand marks are the same height on every tile (27 px at 1080, 23 px at 720, 22 px phone, one phone outlier: Sony 132x45). The canvas asks for a 40 px optical height (R1 Browse #3); that is not met. Real logos need a real-data screenshot (still on the backlog). |
| 4 | "some elements overlap" | PARTIAL | Fixed: Seasons plate clip policy. Still overlapping in the 1080 mock: Live guide NOW pill over the "5:30 PM" ruler label; Season page chip over the top nav pill; Player page portrait card overlapped by the stats panel; Home toast over the Seasons row. |
| 5 | "new sports design ... not deployed" | PARTIAL | Code on branch: every sport has scores, standings, game, team, player pages (docs/notes/sports-status-2026-11-05.md). Deploy of e8fe963 UNVERIFIED. See item 22 for the part that is not built at all. |
| 6 | "both the circle loader and the metaballs ... just doing the metaballs" | DONE-VERIFIED | `web/src/components/ui.tsx` `GlassLoader` and `Spinner` both render `MetaLoader`. `loaderTier.ts` returns `ring` only for Effects Off. No bead/ring component remains (grep). `loader-fx.test.ts` 18/18. |
| 7 | "cut off on the edges ... super blurry" | DONE-VERIFIED (mock) | Prepare screenshots at 1080 and phone: blobs are sharp, inside the canvas, not clipped; `.meta-loader` radial mask, canvas sized to real pixels. UNVERIFIED on the Fire TV GPU path (starts on canvas until a probe passes). |
| 8 | "metaballs ... main loader icon ... not an accent" | PARTIAL | It is the loader everywhere (item 6) and sits outside the card on Prepare. At 1080 it renders about 120 px, small for a "main loading screen" (A-prepare-tv1080.png). Size is a taste call; raise it if the user still reads it as an accent. |
| 9 | "fonts too thick ... thinner Apple TV vibe" | PARTIAL | No declaration at 600+ anywhere in `web/src/styles` (0 hits). Headings and bold elements are 500, body 400. But 160 of 169 weight declarations are 500 and only 9 are 400, so most UI text is Medium, not Regular. Sports `.sx2 h1` is 300 (Roboto on Fire TV has no 300, so it falls to 400). Needs a device A/B. |
| 10 | "all the visual pushes ... for all pages ... live too" | PARTIAL | Hold-Select layer and libraries.dev pieces wired (Hero, Title, Search, sportsWatch, GamePage, SubtileLayer). Not covered: sports tiles, profiles, channels, guide cells (batch15 leftovers). Deploy UNVERIFIED. |
| 11 | "cancel doesn't work ... it always needs to work" | DONE-VERIFIED (code) / UNVERIFIED (live) | `server/src/catalog/catalog.ts` `cancelPrepare` handles film, one episode, whole show, season, with sweeps, Seerr withdrawal, library items kept. `episode-cancel.test.ts` passes. The Cancel button only exists when the source has `cancelPrepare`, so the mock app does not show it (A-prepare-tv1080.png has no Cancel). Never exercised against real Sonarr/Radarr in this audit. |
| 12 | "full clear for all downloaded media (not pictures)" | PARTIAL | `POST /api/admin/clear-media` exists with dry-run counts. The real run needs `JANITOR=on` and `FULL_CLEAR_DELETE=on`; the second key defaults to off and the transcript lists it as awaiting the user. So the button cannot delete anything yet. |
| 13 | "full clear ... Recently played" | DONE-VERIFIED (code) | `POST /api/recent/clear` (`shared/api.ts`, `profiles5.tsx`); resume points and Up Next untouched. Live UNVERIFIED. |
| 14 | "Recently played ... should expire" | DONE-VERIFIED | `RECENT_PLAYED_DAYS` default 30 in `server/src/catalog/progress.ts`; `upnext-recent-order.test.ts` 22/22. |
| 15 | "Up Next ... most recent plays, left most most recent" | DONE-VERIFIED | `shared/upnext.ts`, `shared/ledger.ts` `showPlace`; tests for rewatch, out of order, season boundary pass. Home mock screenshot shows the row. |
| 16 | "episode ... most recent episode played ... not the highest" | DONE-VERIFIED | `upnext-recent-order.test.ts`: E5 then E2 gives E3; later downloaded episodes ignored; Jellyfin's dateless Next Up dropped for known shows. Live data UNVERIFIED. |
| 17 | "tiles consistent sizing ... pretty close and centered" | DONE-VERIFIED | Measured: all brand/season tiles identical (244x137 at 1080, 213x120 at 720, 161x91 phone). Seasons plates are one width, but height varies with text (87, 117, 93 px at 1080); see item 26. |
| 18 | libraries.dev elements | PARTIAL | border-beam, thinking-orbs, liquid-gooey, metal-fx wired, gated to Effects Full and not TV. Gooey on Live and sports tabs is still backlog. Not visible on the Fire TV by design (the gate excludes TV). |
| 19 | "trailers off is fine" on cellular | DONE-VERIFIED | `web/src/app/netinfo.ts`, `components/previewBudget.ts`, `Preview.tsx:85`. |
| 20 | "do the mount fix" | DONE-VERIFIED (by research) | Existing `rslave` setup recovers in about 35 s; docs/ and project doc `evsiu-mount-propagation-finding-2026-11-05.md`. A mount-fix script was rolled back; no change shipped. Needs the user to accept "no fix needed". |
| 21 | "give me the updated lists" | NOT DONE | The master task list doc update was still pending in the summary. Not verifiable here. |
| 22 | Sports Studio canvas (boards 60 to 68) | NOT DONE for the hero look | Canvas calls for: live cards as the hero (team-colour wash, jersey-numeral watermark, large cutouts breaking the card edge, win-probability bar, momentum bar, play-by-play line) on Hub Home, League Scores and Watch; Watch with live thumbnails carrying score and clock plus a 36-hour filament timeline; Leaders with cutouts. Built: hub Home is a row of small score chips (hub-tv1080.png), League Scores has one flat Live Now card with no cutouts, no watermark, no win bar (nba-scores-tv1080.png), Watch is one large video plus a list (hub-watch-tv1080.png). Cutouts exist only on Leaders, Player, Team and event pages, and in the mock they render as one grey silhouette. This is the main reason the user says it "looks like the old design". |
| 23 | "season and holiday tiles ... text on the art, not in a glass box" | NOT DONE | `web/src/components/Brands.tsx` `SeasonTileView` still renders `.bt-plate` (glass box) in `brands.css`. Branch `season-art` exists in the repo but is not in batch11. |
| 24 | Canvas R1 Home #3 "Native American Heritage Month overflows its tile" | NOT DONE | At 1080 the plate is 117 px tall (others 87 to 93) and the name is cut at the plate edge (home-tv1080.png). |
| 25 | R1 Home #2/#6, Title #1 to #3, N1 Resume wheel and rating box | DONE-VERIFIED | Title page shows the Resume wheel pill "Resume S1 E4 · 32m left" and the outlined amber rating box (A-title-tv1080.png); `shared/resume.ts playCta`; `DockCounts` on Home Live band (b16-fixes.md). |
| 26 | R1 Live #1 title hidden by top bar | DONE-VERIFIED | live-tv1080.png: "Live TV" clears the nav. |
| 27 | R1 Live #2 NOW pill overlaps the time header | NOT DONE | live-tv1080.png: the red 5:40 PM pill sits on the "5:30 PM" ruler label. Also channel number and name collide ("10.1Sonora...") and the now-line crosses program text. |
| 28 | R1 Live #5 dock counts beside the filter row | NOT DONE | `web/src/pages/live.tsx` has no `DockCounts`. |
| 29 | R1 Home #5 Black Friday tile after Thanksgiving | UNVERIFIED | Collection, theme and window exist (`shared/catalog/collections.ts:357`, `season-calendar.ts:172`). The tile can only show on 27 to 30 Nov; not exercised. |
| 30 | R1/R2/R3 badge unification, 32/16 shelf spacing, avatar equal size, toggle thumb centring, settings 12/28 spacing | UNVERIFIED | Spacing specs `r16-spacing.spec.ts` pass in earlier runs; no pixel check of the exact numbers was done here. Not re-measured. |
| 31 | N1 Prepare states with source detail ("checking 6 indexers", seeders, peers, "Requested by Edison · 4K HDR") | PARTIAL | Stages, importing, Try another source, Retry, Cancel, Cancelling are in `PrepareView.tsx`. Source detail lines (indexer, seeder, peer counts, "Requested by") are not shown. |
| 32 | N1 Player Up Next card with countdown | DONE-VERIFIED (code) | `Player.tsx` credits-based card with countdown state; the canvas says "last 20 s", the code uses the credits marker or the last 40 s (documented in the file). |
| 33 | Sonarr/Radarr webhook setup + delete canary | NOT DONE | Server side `/api/hooks/arr` and `ARR_WEBHOOK_TOKEN` exist (`server/src/routes/status-notify.ts:392`). Setup in the arrs (token appended to `app.env`) and `CANARY` steps were pending in the summary. |
| 34 | "finish all backlog ... only stuff I can take care of" | NOT DONE | Open backlog from the summary: Hold-Select for sports tiles, profiles, channels, guide cells; Gooey on Live and sports; hold speed stored on the server; missing-crest pill and missing-poster double title; brand logo sizing; Title page at 720p and player controls not looked at; r43 "scroll down ... Back" and "held D-pad" fail on the clean tip; live cricket, Olympics and MMA data; Android `onPause` fix unbuilt (`MainActivity.kt:256`, no toolchain here). |
| 35 | "deployed live" for everything | UNVERIFIED | See "Live state" below. |

## B. Visual defects seen in the 1080 / 720 / phone screenshots (not caught by existing gates)

1. Live guide: NOW pill over the first time label; now-line through program text; channel number touching channel name.
2. Season page (`/brand/season`): the season chip sits under the right edge of the nav pill at 1080.
3. Seasons shelf at 1080: "Native American Heritage Month" and "Christmas / Coming up · in 20 days" wrap to 3 lines inside the plate; plate heights differ.
4. Player page header: portrait card bottom is covered by the stats panel.
5. Game page header says LIVE while the status line says Final; the "Watch this game" rail for an NBA game offers "Coastal Football League" (mock data, but visible).
6. League header kicker wraps to two lines at 1080 and 390.
7. Settings at 1080: content occupies the left 870 px only; the right 55 percent is empty (not a defect by the gates, but a "looks old/unfinished" cue).

## C. Live state

- `curl http://<NAS_IP>:8473/healthz` returned nothing from this machine (no route). Live version is UNVERIFIED.
- Per the compaction summary: live was ddcdcc4 (`zg`) after a rollback; `zi` (e8fe963) was staged in `/mnt/user-data/outputs/zi/` and not yet committed to the bridge.
- Newer commits exist on other branches or on integration (`83141c1` Live guide detail strip, `edb1562` Season tile art chunk, branches `season-art`, `design-gap`, `b17-holdsel-gooey`). They are not in batch11 and not live.

## D. Ranked gaps with fixes (by user impact)

| Rank | Gap | Fix proposal |
|---|---|---|
| 1 | Live version unknown; user sees old UI (items 5, 10, 35) | Commit the 16 `zi` parts, poll `__EXIT__=0`, run `zi99-final.sh`, then post the `/healthz` version and a screenshot of the sports hub from the NAS to the user. Add a "build" line to Settings > About (hash + build time) so the user can see what a device runs. |
| 2 | Sports Studio hero look not built (22) | Build one shared `HeroLiveCard` (team-colour wash from `shared` team colours, jersey-numeral watermark in glass, two cutouts via `usePortrait`, win-probability bar, momentum bar, last play line) and use it on Hub Home (3 cards), League Scores (featured game) and the Watch tab. Replace Watch's single video + list with live thumbnails carrying score and clock plus the 36-hour filament. Gate with a screenshot diff against the canvas boards 60, 61, 63. |
| 3 | Season/holiday text in a glass box (23, 24, 17) | On `SeasonTileView` remove `.bt-plate`; put the label and line directly on the art with a bottom gradient scrim and a text shadow (no blur), fixed font size, label clamped to 2 lines with the long name shortened ("Heritage Month"); merge branch `season-art` if it already does this. Add a measure check that every season tile's text bottom is inside the tile and the text block heights match. |
| 4 | Live page overlaps and missing dock counts (27, 28) | Move the NOW pill under the ruler (row below the time labels), add `DockCounts` beside the filter row in `live.tsx`, give the channel number a fixed width column. Add `live-guide` rules to `scripts/sports-audit` measure (overlap of `.now-pill` with `.time-label`). |
| 5 | Full clear cannot delete (12) | Ask the user to decide on `FULL_CLEAR_DELETE=on`; until then label the button "Preview only (turn on in env)" so it does not look broken. |
| 6 | Webhook and canary not set up (33) | Append `ARR_WEBHOOK_TOKEN` to `app.env` without echoing it; create the Sonarr/Radarr webhook (Grab, Import, Upgrade, Add, Delete, Manual Interaction, Health); then `CANARY=dry`, `on`, `CANARY_DELETE=on` in that order. Rollback is `DELETE /api/v3/notification/<id>`. |
| 7 | Type still mostly Medium (9) | Make body and caption weights explicit 400 and keep 500 only for titles and buttons; check on the Fire TV against the Apple TV reference. |
| 8 | Backlog (34): Hold-Select on sports tiles, profiles, channels, guide cells; hold speed server-side; missing-crest pill; double title on a missing poster; Title page at 720p | Do in this order: missing-crest pill and double title (visible defects), Title/player at 720p screenshots, Hold-Select coverage, hold speed. |
| 9 | Brand logo optical height 40 px (3) | Measure with real logos from the live art API, then set `.bt-mark` height from the logo's aspect ratio (cap width), not a fixed 27 px. |
| 10 | Prepare source detail (31) | Show indexers checked, release size and seeders when the server already reports them; "Requested by" from the session profile. |
| 11 | Loader size on Prepare (8) | Raise to about 200 px on TV 1080 if the user wants it as the main element. |
| 12 | Cancel not visible in the mock (11) | Give `MockSource` a `cancelPrepare` so e2e can screenshot and click Cancel, and add a live-fake e2e for show-level cancel. |
| 13 | Header kicker wrap, player card overlap, game status mismatch (B4 to B6) | One-line fixes in `leaguePage` header CSS, `athlete.css` and `GamePage` status rule; add to the audit measure. |

## E. Not verifiable here

Real Fire TV (Chromium 85, GPU probe, Roboto-only weights), the live NAS, real Sonarr/Radarr/Seerr, Android build, device-only features (native ads, Alexa), and any request made before the compaction that was not restated in the summary (the transcript holds only the final segment).
