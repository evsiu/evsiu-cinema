# Testing evsiu Media

> Version numbers on this page say which release a test's fake or recorded data was built from. They are not the
> versions to run: every service runs its newest stable release (deploy/README.md, "Service versions").

All of these run offline. No real Jellyfin, Seerr, TMDB or Netflix server is contacted: Seerr and Netflix's TSV endpoint
are fakes (Fastify) and the demo's direct-TMDB mode is tested against a fake TMDB (in-process for unit tests,
`page.route` interception in the browser for e2e). The last full run on 2026-10-17 (round 6) passed: **395 vitest**
(252 unit + 143 contract, 26 files), **74/74 Playwright** (69 mock incl. 25 visual baselines, 12 animation tests and the
sandboxed-iframe / blob: demo previews; 5 live-fake), `tsc --strict` on web, server and tests, and `npm run lint:compat`.
`npm run sim` meets the RAM-warm (≤ 1 s, all classes) and median-line cold WEB-DL (≤ 3 s) targets; cold WEB-DL on the
evening p10 line does not (5.0 / 7.9 s p95). `npm run bench` met every single-run budget; key latency and typeahead are
judged on the median of 7 interleaved runs (`npm run bench:keys`), TTFF on the median of 7 (`npm run bench:ttff`, all
budgets met) — see [BENCHMARKS.md](BENCHMARKS.md). [FEATURES.md](FEATURES.md) maps every promised feature to its tests.

| Command | What runs | Result |
|---|---|---|
| `npm test` | `tsc --noEmit --strict` on `web/`, `server/` and `tests/`, then vitest unit + contract | 395 passed |
| `npm run e2e` | `npm run build` + `build:demo` + `build:tizen`, then Playwright/Chromium (mock + live-fake projects) | 74/74 passed |
| `npm run lint:compat` | eslint-plugin-compat on `web/src` + `shared` for `chrome >= 85` | clean |
| `npm run bench` | production build → Playwright + CDP benchmarks (desktop unthrottled, desktop 4× CPU, **TV mode**, TV mode with every focus effect forced on, layer/memory comparison), fails if a budget is exceeded, writes `BENCHMARKS.md` | all single-run budgets met |
| `npm run bench:keys` | `scripts/keybench.mjs`: key p95 (TV, desktop 4×) and 5k typeahead, 7 interleaved runs, round-3 release as control, budgets on the medians | see BENCHMARKS.md |
| `npm run bench:ttff` | `scripts/ttff.mjs`: time to first frame before → after the round-6 start path, mock + live-fake, 7 interleaved runs | all budgets met |
| `npm run sim` | start-path simulation (200 plays × 4 classes × 3 cache states × 2 lines, whole film; 8K classes × lines × client links), calibrated with `scripts/headbench.ts` → SIMULATION.md | RAM-warm p95 198–625 ms; cold WEB-DL p95 1.5–1.6 s (median line) |
| `node scripts/shots.mjs` | 1920×1080 and 390×844 screenshots of the round-4 surfaces → `test-results/screens/r4-*.png` | written |
| `npm run bundle:report` | gzip size of the first-load assets | see Bundle below |

## D-pad navigation (fix-dpad)

| Area | Tests |
|---|---|
| Target selection | `tests/unit/dpad.test.ts` (25): fixture rectangles for rails, grids, short rows, hero buttons, a tall rail scrolled under the top bar, the seek bar, drawers outside the screen; every failing pattern the audit found (Down landing on a rail's first card, an in-line neighbour passed over, the top bar swallowing a nearer row, A → B → A asymmetry) |
| Real key presses | `e2e/dpad.spec.ts` (6, TV layout): Down keeps the column from rail to rail and Up returns, Right/Left visit every card in order, Up from the hero enters the nearest tab (not the remembered one), Right from the last tab reaches settings, the title page's button row retraces, a dead end stays put |
| Audit harness | `node scripts/dpad-audit.mjs --base http://127.0.0.1:<port> --out audit.json` (needs a `MODE=mock` server and Chromium): presses ← → ↑ ↓ from every focusable of 27 routes and counts skip / jump / rowjump / col / dead / lost / asym; rules in [docs/dpad-navigation.md](docs/dpad-navigation.md) |

## Audit fixes (2026-10-17): dead / silent controls

| Area | Tests |
|---|---|
| Boot source | `tests/unit/audit-fixes.test.ts`: `/api/config` answers classified (BFF / no BFF / unreachable); the Docker build (`VITE_SOURCE=live`) never picks the demo from a failure, `auto` only when there is no BFF at all (404 / HTML); back-off with the "Reconnecting" callback. `e2e/audit-fixes.spec.ts`: two 503s → "Reconnecting to evsiu…" → the app starts by itself |
| Screens, ephemeral stops | `tests/contract/audit-fixes.test.ts`: trailer previews never count against (or are refused by) a 1-screen profile, even with progress reports; a film's stop frees the screen at once; a Live TV stop closes Jellyfin's live stream |
| Watch Together | unit: one shared `LiveTogether` session (create on 204 → re-listed group, join, UserJoined / UserLeft with who, StateUpdate, PlayQueue → PlaylistItemId, echo suppression, GroupLeft → null, SSE reconnect after a failed token / dropped stream); contract (`round2.test.ts`): `/SyncPlay/New` 204 → the BFF finds the group, `/SyncPlay/Ready` + `/SyncPlay/Buffering` bodies, unknown commands 400 |
| Title page | unit: polling only while requested / preparing (3 s → 30 s); trailer button only for a known trailer; `e2e/audit-fixes.live.spec.ts`: an On-demand page makes one `/api/title` request in 8 s, YouTube trailer overlay (youtube-nocookie, Esc), Cancel notify me → `DELETE /api/notify/:id` |
| Silent failures | live e2e: Live TV unavailable ≠ no channels (+ retry), Search inline error + Retry, Remove from Up Next failing → toast, menu stays; contract: the guide failing is a 502 `live_unavailable` |
| Settings, Downloads | unit: Streaming quality → DeviceProfile max width + max bitrate; Continue Watching pre-warm targets; live e2e: no Downloads entry in live mode, `/downloads` explains |
| Profiles | mock e2e: PIN pad OK (4–8 digits), Manage profiles as a scoped admin elevation (the viewer stays Guest; the scope ends with the manage screens); live e2e: a password on the pad submits with OK; contract: app PIN length in the profile list, a rename reaches live sessions, notify kind + migration |
| Sports, 4K offer | unit: Sports card actions (channel id for live games, recordings play, fixtures say when they air), Multiview ids, the 4K offer only on the Best lane; mock e2e: a fixture toasts, a replay plays |

## Round 10: durable sessions, previews, volume, full flow audit

| Area | Tests |
|---|---|
| Sessions survive a restart | `tests/contract/sessions.test.ts` (7): a second `buildApp` on the same STATE_DIR / CACHE_DIR still knows the session and the play token (the stream proxy sends the user's Jellyfin token); the DB file holds neither the Jellyfin token, the session id nor the play token in the clear (AES-256-GCM, AAD = session id; ids stored as SHA-256); logout, a password change (other devices only) and a profile delete stay revoked across a restart; idle expiry deletes the row; a new install secret can't open old rows |
| Re-sign-in in place | `e2e/r10-session.live.spec.ts` (6): BFF restart mid-browse (in-app navigation and a reload) → no error page, no sheet; restart while a film plays → it keeps playing after a seek; Kids (no PIN) → silent; Edison (password) → inline sheet over the page, wrong password says so, the page carries on; "Switch profile" → Who's watching; a session ended while the film plays → no sheet over the film, the next page asks |
| Previews | `e2e/r10-preview.live.spec.ts` (8, stubbed YouTube IFrame API): start=3, reveal only at ≥ 6 s of PLAYING (polled 250 ms), 600 ms crossfade, BUFFERING / PAUSED hidden at once and back only after 3 s of continuous play, scale 1.08; sound ramped in after a user activation (setVolume steps 0 → 60), the toggle ramps out + saves the setting; no activation / YouTube staying muted → muted with the toggle offered; expanded tile gets sound after 2 s of focus and ramps out; the volume slider; hero, title page and tile previews with the trailer **only** from `GET /api/trailer` |
| Volume | `e2e/r10-volume.spec.ts` (2): player slider hover-expands, click / ↑↓ / wheel set `video.volume` (ramped), fill, mute, persists across a reload (localStorage + profile setting); phone: Mute only |
| TV (D-pad only) | `e2e/r10-tv.live.spec.ts` (5): a password profile signs in with OK; sheets take focus and give it back; the search keyboard reaches every key; Down from the season picker reaches the episodes; Up never lands on the hidden top bar and Right from Get reaches Play |
| Episodes, lanes | `e2e/r10-episodes.spec.ts` (2): per-episode Get sheet + per-tile progress; an old build's chunk is a 404. `e2e/r10-lanes.spec.ts` (2): every seasonal / collection lane fills when really scrolled into view, empty lanes render nothing, skeleton cards instead of bare headers |
| Flow audit | `scratchpad/r10/audit.mjs` (not part of `npm run e2e`): 32 flows × {mock, live-fake} × {3440×1440 web, 1920 TV D-pad only, 390 phone}, screenshot + console errors + failed requests per flow; the round-10 report has the table |

**Not verified here:** real YouTube player chrome timing and its unmute behaviour (the IFrame API is stubbed), autoplay-with-sound
policies on Tizen / webOS / Fire TV WebView, a real container restart on the NAS (the restart test rebuilds the app on the same
state dir in-process).

## Round 6: 8K, audio, start path, every feature / animation / screen validated

| Area | Tests |
|---|---|
| Audio selection | `tests/unit/audio.test.ts` (26): every format (TrueHD Atmos, DTS:X, DD+ Atmos, TrueHD, DTS-HD MA / HRA, DTS, FLAC, LPCM, AC-4, AC-3, E-AC-3, Opus, AAC, MP3) × client class (Tizen, Safari/Apple, Chrome, Edge, Shield) → bitstream / decode / convert; the pick order (language → object audio → lossless → lossy, only among what plays as is, else the best source converted), commentary never auto-picked, the default track's language when no preference matches; 8K caps / profile / quality path; `directAudioCodecs` |
| BFF contracts | `tests/contract/round6.test.ts` (7): the S95 gets `AudioStreamIndex` for the English TrueHD Atmos track with mode "convert"; an explicit audio choice wins; **one PlaybackInfo per Play** with media segments in the same round trip; `sourceForLane` (a 4K device never gets the 8K version when a 4K one exists; a single source → no choice); the stream proxy's **small first range** (`bytes=0-` → 0–256 KiB then the rest upstream, one byte-exact 206 to the browser) and pass-through of every other range |
| Server config | `tests/unit/config.test.ts` (4): `config/recyclarr.yml` validates against Recyclarr's JSON schema (draft-07, Ajv; schema from recyclarr/recyclarr @ f381ee0, and the validator rejects broken input), every trash_id exists in TRaSH-Guides @ 14a4166 (`contracts/trash-ids.json`), both lanes + audio formats are present, the 8K custom-format regex matches 4320p / 8K / UHD-8K names and not 2160p |
| 8K simulation, NVMe metadata | `tests/unit/round6.test.ts` (5): TV Ethernet (94 Mbps) carries 8K WEB but not the 8K remux; Wi-Fi 6 / gigabit carry both; `contiguousFrom` / `vfsCachedBytes` over rclone's vfsMeta ranges |
| Features end to end | `e2e/features.spec.ts` (10): rate, share, trailer, remove from Up Next, recent searches, Still watching, download (touch), Ready notification, the **8K offer** ("Play the 4K version" / "Request 4K version" on a 4K screen), the audio line in the player's info panel |
| Animations and transitions | `e2e/animations.spec.ts` (12): durations, easings and end states via the Web Animations API / computed styles, plus a mid-animation sample, for focus in/out (scale 1.10 / 1.08, lift −8 px, shadow), full-glass tilt / parallax / sheen and the idle wobble, glass-lite degradation, backdrop crossfade (600 ms) + 250 ms debounce, hero Ken Burns (12 s alternate) + preview after 3 s (800 ms fade), sidebar (260 ms, dim, 24 px shift), FLIP poster → title (380 ms) and back into the card, page push (220 ms), player transport / tab strip / toasts / Preparing ring, **reduced motion** (opacity only, nothing moves); frame pacing per animation (desktop budget: ≤ 10 pp of dropped frames over the same screen idle and no frame > 200 ms; TV mode reported) and steady-state fps of the hero with / without Ken Burns and of the rows → `bench-results/animations.json` |
| Visual regression | `e2e/visual.spec.ts`: 25 baselines (`e2e/visual.spec.ts-snapshots/`, TV 1920×1080 ×19, phone 390×844 ×4, day theme ×2), pixel diff ≤ 2 % of pixels, clock frozen at 2026-10-13 20:10 PDT, animations disabled, video frames hidden / masked. Update after an intended change with `npx playwright test e2e/visual.spec.ts --update-snapshots` |
| Packaged TV app | `e2e/tizen.spec.ts`: the 600 ms dwell over Play preconnects to the (cross-origin) LAN BFF |
| TTFF before → after | `npm run bench:ttff` (`scripts/ttff.mjs`, 7 interleaved runs, budgets on the medians) |
| Key latency | `npm run bench:keys` (`scripts/keybench.mjs`, 7 interleaved runs, budgets on the medians, round-3 release as control) |
| Traceability | [FEATURES.md](FEATURES.md): every promised feature → the test(s) that prove it → status, with the coverage count |

**Spec facts used in round 6** (not re-verified here): Samsung's 2025 TV video spec (UHD models decode ≤ 4096×2160 —
only 8K panels decode 7680×4320; no TrueHD, DTS or FLAC in the audio list); Radarr/Sonarr have no 4320p quality tier;
Prowlarr, NzbDav, rclone and Seerr are resolution-agnostic (Seerr knows regular vs 4K servers only).

**Not verified here:** 8K decode on a real 8K Samsung panel (`productinfo.is8KPanelSupported` and the MediaCapabilities
answer); a real-time 8K → 4K HDR transcode on the i5-1235U (assume it does not keep up); the AVPlay start sequence;
which audio track Jellyfin really sends when `AudioStreamIndex` asks for a conversion; Recyclarr syncing against real
Radarr/Sonarr (schema-valid ≠ accepted by the current API); the first-range split against rclone + NzbDav (its benefit
is a smaller first read on the mount, not measurable against the fake).

## Round 5: profiles, progress ledger, Live TV, RAM head store, security

| Area | Tests |
|---|---|
| Progress ledger | `tests/unit/ledger.test.ts` (16): stable keys (TMDB movie / TMDB+TVDB episode aliases), merge rules as properties (fast-check: latest timestamp wins regardless of arrival order; "played" is sticky; only a newer explicit unplayed clears it; finishing > 90 % resets the position), resumable / caption ("Resume · S2 · E4 · 31 min left · On demand"), export → import round trip (format `evsiu-ledger` v1, other profiles untouched), the UserData body written back, when a write-back is needed. Contract (`round5.test.ts`): login imports Jellyfin's UserData; progress reports write the ledger; **watch 40 % → evict → Up Next keeps it as On demand → re-request → new item id → `POST /UserItems/{new}/UserData?userId=` → Play resumes at 40 %**; export / import over HTTP; nightly backup file |
| Keep-while-watching | `protectedTitles` (30-day activity, 60-day abandon, next 2 episodes incl. across seasons), `/api/admin/protected`; the Radarr / Sonarr tag sync against fakes whose every request is validated against `contracts/radarr-openapi.json` / `sonarr-openapi.json` (tag created once, added / removed with `applyTags`, foreign tags untouched) |
| Profiles + invites | Contract: create (Jellyfin `POST /Users/New` → `POST /Users/{id}/Policy` → Seerr `POST /user/import-from-jellyfin` → quotas `POST /user/{id}/settings/main`), rename (`POST /Users?userId=`), PIN (`POST /Users/Password?userId=`), picture (`POST /UserImage?userId=`, base64 PNG), kids rating limit, stream / remote-bitrate limits enforced on `/api/play`, delete returns the ledger export and removes the Seerr user; invites: hashed one-time codes, expiry, max uses, atomic redemption, QR SVG, refusal audit; every Jellyfin path checked against `@jellyfin/sdk` 1.0.0's generated client (`tests/contract/jellyfin-sdk.ts`), every Seerr call against `seerr-api.yml` |
| Security | TOTP RFC 6238 vectors, ±1 step, replay refusal, AES-GCM sealing (tamper → throws); admin step-up (401 `mfa_required` → verify → 12 h); audit entries for login / profile / invite / 2FA; rate-limit buckets per class (429 + `Retry-After`); `clientIp` believes `CF-Connecting-IP` / `X-Forwarded-For` only from `TRUSTED_PROXIES`; LAN / Tailscale / internet classification |
| Live TV | Guide maths (window, binary search, virtualised rows, D-pad by programme, boxes clipped to the window), Sportarr ↔ guide linking (replays never link); contract for every endpoint the BFF uses: `GET /LiveTv/Channels`, `POST /LiveTv/Programs`, favourites (`/UserFavoriteItems`), `GET /LiveTv/Timers/Defaults` → `POST /LiveTv/Timers` / `/LiveTv/SeriesTimers`, `DELETE /LiveTv/Timers/{id}`, `GET /LiveTv/Recordings`, channel playback + `POST /LiveStreams/Close` on stop, Start over from a recording |
| RAM head store | sizes (45 s × peak, 1.6 × average when unknown, 32 MB tail), fill through the mount, a range served from RAM and a straddling range spliced RAM + upstream, LRU by score with "playing" pinned, PlaybackInfo cache TTL / LRU; contract: a RAM-warm play skips Jellyfin's PlaybackInfo and serves head + tail byte-exact |
| Start-path simulation | `tests/unit/round5.test.ts`: deterministic per seed, VBR traces keep the class average and never exceed its peak, the targets (RAM-warm ≤ 1 s for every class, cold WEB-DL ≤ 3 s on the median line), warm never slower than cold, RAM never slower than NVMe, IMAX on the evening line needs hours of lead, the adaptive start beats a wide read-ahead on a thin line, ingest saturates with connections; the planner shortens the head start by `localBytes` |
| Avatars | 28 distinct tiles; self-contained SVG (no scripts / external refs, unique gradient ids per instance) in both palettes; PNG render for the Jellyfin user image; contact sheet `r5-avatars.png` |
| E2E (mock) | `round5.spec.ts`: **add profile** in the TV layout (D-pad keyboard, D-pad avatar pick, kids limit, screens) → on Who's watching → edit → delete downloads the history; **invite** create (code, link, QR) → `/invite` without a profile → name, picture, no PIN → Home → the code is used up; Continue Watching **On demand**; **Live TV** guide (virtualised, now line) → record what's on → Recordings → tune → live bar → PageDown zaps; admin **2FA** enrol + activity log + protected list; at **390 px** every round-5 screen fits the width and the programme sheet stays on screen |
| E2E (live-fake) | `live.spec.ts`: the **eviction flow** in a real browser through the BFF: watch Quiet Harbor to 24 s of 60 → `/__fake/evict` → Up Next shows it "On demand" → Play requests it → new Jellyfin item id → resumes at 24 s, and the fake Jellyfin received the UserData write-back |
| Simulation | `npm run sim` → [SIMULATION.md](SIMULATION.md) + `sim-results/latest.json` (200 plays per cell, whole film) |
| Screenshots | `test-results/screens/r5-profiles.png`, `r5-add-profile.png`, `r5-invite.png`, `r5-avatars.png`, `r5-guide.png`, `r5-live-player.png`, `r5-continue-watching-ondemand.png` (all 1920×1080, written by `e2e/round5.spec.ts` and `scripts/avatars-sheet.ts`). Fixes from reviewing them: the D-pad name keyboard is TV-only (on the web it was invisible but focusable), the LIVE pill no longer covers the channel number, programme titles that began left of the view stay readable next to the channel column |

**Spec findings in round 5** (from `@jellyfin/sdk` 1.0.0, the generated client for Jellyfin 10.11): renaming a user is
`POST /Users?userId=` with the full `UserDto` (not `/Users/{id}`); the password is `POST /Users/Password?userId=`; the user
image is `POST /UserImage?userId=` with a **base64** body and an image content type; the guide is `POST /LiveTv/Programs`
with a `GetProgramsDto` body (the GET variant has a smaller filter set); live streams must be closed with
`POST /LiveStreams/Close?liveStreamId=` or the tuner stays busy.

**Not verified here:** the real Jellyfin user / policy / image / Live TV endpoints and timers, the base64 image body on a
real server, the parental-rating scores (`PG = 10`, `PG-13 = 13`, …) Jellyfin assigns, Seerr's import + quota settings,
how Maintainerr reads Radarr/Sonarr tags, NzbDav's behaviour under the adaptive start, re-using a cached PlaybackInfo with
a new PlaySessionId, and the simulation's network constants.

## Round 4: Apple TV app look + the merged catalog

| Area | Tests |
|---|---|
| Provider resolution | `tests/unit/catalog.test.ts`: every service resolved **by name** (variants grouped, "Apple TV Plus" preferred over the store called "Apple TV", unknown/malformed entries ignored). Contract: the BFF uses the **made-up** provider ids the fake Seerr returns (never the real TMDB ids), the rental store is excluded |
| Netflix Top 10 | Parsers for `all-weeks-countries.tsv`, `all-weeks-global.tsv` and `most-popular.tsv` against fixtures with the **exact published headers** and the real titles/ranks of the week of 2026-10-04 (the hours/views columns are filler): latest week per country, other countries/weeks ignored, `N/A` seasons, quoted cells / BOM / CRLF, a changed header is an error; next refresh = Tuesday 18:00 UTC; title normalization (curly quotes, articles, `&`, diacritics, folded seasons like "The Gentlemen (S2)"); exact-match-or-nothing against decoys. Contract: the BFF fetches both TSVs, matches each title through Seerr `/search` (decoys with higher popularity lose) and **keeps the last good week** when the endpoint answers 503 |
| Fusion properties (fast-check) | dedupe (each key once), determinism (list order never matters), diversity (≤ 2 per collection, limit respected), weight monotonicity (raising a source's weight never drops one of its titles below a title it doesn't list), more lists ⇒ higher score; scoring rules (RRF k = 60, weights, low-vote / no-poster / language penalties and the International inversion, adult never, 120-day freshness), provider badges ("Popular on Max · Hulu", "#3 on Netflix"), official charts kept as published, page planner (≤ 2 row groups per title; Top 10 rows count as one; thin rows dropped; per-service rows uncapped but unseen titles first) |
| Page plans | Against a fake backend: Home row order, the Netflix chart verbatim, ≤ 2 row groups per title, region + popularity sort + vote floor on every query, Anime keyword, Reality TV-only; kids (certification ceiling on every query, only Animation / Family & Kids, no charts); Movies page (movie queries only); service page (only that service's ids); a failing source drops its row, not the page |
| Seerr contract | Every new call against `contracts/seerr-api.yml`: `/watchproviders/movies|tv?watchRegion`, and `/discover/movies|tv` for **every category × media type**, New (date windows) and kids (certification range) — declared params only; the fake's responses validate against the response schemas |
| BFF integration | `tests/contract/round4.test.ts` (fake Seerr + fake Netflix TSV endpoint): `/api/home` (provider calls, every discover call validated, Netflix rows equal the real chart, Apple TV app row order, every service keeps its row, ≥ 2-provider badges, ≤ 2 row groups, attribution, second load fully cached), `/api/home/movie` (movie-only, 2 pages deep), `/api/service/max` (only Max's id; unknown service 404), kids (Seerr `certificationLte`/`certificationCountry`/`certificationMode=range`, no charts), Netflix weekly cache with last-good fallback |
| Demo TMDB mode | `tests/unit/tmdb.test.ts`: v3 key vs v4 token (bearer header, never in the URL), invalid keys rejected before any call, request caching, discover params (`with_watch_providers` OR-ed, `watch_region`, `with_watch_monetization_types=flatrate|free|ads`, floors, dates, certification), mapping (US certification, English logo preferred, cast/crew photos, trailers, seasons/episodes, person credits), and the engine on TMDB (providers by name, per-service discover, the Netflix chart matched by exact title). Fixtures are typed with `tmdb-ts`'s TMDB types, so `tsc` checks them |
| E2E (mock) | `cinema.spec.ts`: Apple TV app home order with the real Netflix chart; **sidebar** (Left at the first column opens it on the current page, Right closes and restores focus, Back opens it, a service opens its page, an unavailable service explains Connect TMDB); **focus engine** (the focused poster lifts, tilts toward the move and relaxes to flat, titles only under the focused poster, the page backdrop follows focus). `round4.spec.ts`: Apple-structured title page (badges, sections, More sheet, Popular On with the chart rank), the single-row search keyboard (D-pad typing, delete), the player tab strip (each tab opens its panel; Back closes), the hero's muted preview after 3 s of focus (and stopping when focus leaves), and **Connect TMDB** end to end against a fake TMDB intercepted in the browser (bad key rejected, key stored only in localStorage, fused rows across Netflix + Max, real-image URLs, per-service discover with region, a service page, a TMDB title page with logo art, disconnect) |
| E2E (live-fake) | `live.spec.ts`: home through the BFF shows the fused Top 10, Netflix's official chart from the fake TSV endpoint (real titles), categories, a service row and the JustWatch attribution; `/service/max` renders |
| Visual check | `scripts/shots.mjs` → `test-results/screens/r4-home-hero.png`, `r4-home-rows.png` (focused poster mid-tilt with sheen), `r4-sidebar.png`, `r4-service.png`, `r4-title.png`, `r4-search.png`, `r4-player-tabs.png`, `r4-phone-home.png`, `r4-phone-title.png`. Each was reviewed against the Apple TV app's layout; fixes from that review: row boxes no longer overlap (Down skipped rows), sidebar entry lands on the current page, hero dots moved off the first row, chips and outlines cleaned up, search row gutters, phone row notes and action sizes |

**Not verified here (no network to these services):** real TMDB responses in the browser, Seerr's actual handling of
`watchProviders` / `certificationMode=range`, the provider names TMDB returns today, and Netflix's live TSVs. Each is
built from the documented format (Seerr's OpenAPI spec, Netflix's TSV headers, `tmdb-ts` types — TMDB's own OpenAPI
document is published on developer.themoviedb.org, which isn't reachable here, and no npm/GitHub package ships it).

## Round 3: what each review item is tested by

| # | Fix | Test(s) that would have caught it |
|---|---|---|
| H1 | One TMDB id → list of Jellyfin items; plays Seerr's `jellyfinMediaId`, else the first item; never by bitrate (the old Best/4K lane is gone) | `round3.test.ts` (contract) *the item Seerr points at (jellyfinMediaId) plays…*; `round3.test.ts` (unit) *TmdbIndex: the item Seerr points at, else the first copy* |
| H2 | Server-side warming through the read-only rclone mount (bounded jobs, ahead-of-playback cap, cancel on stop, traversal refused); countdown in warmed bytes; hls.js 60 s / 120 MB | unit *Warmer reads from the play position…*, *queues beyond maxJobs; refuses paths outside the roots and traversal*; contract *play starts warming the remote file…*; e2e smart start (byte-counted "X of Y MB cached on the NAS") |
| H3 | R = min(R_ingest, R_client); passive samples incl. aborted ranges; reset per play; first play waits for the measurement | contract *a slower client link becomes the bottleneck*, *a range request the player abandons half-way still counts*; unit *EWMA… partial transfers count; reset per play* |
| H4 | Real VBR from ffprobe packet sizes; S = worst window; average × 1.1 while unknown; never auto-transcode | `smartstart.test.ts` (15): two regressions (WEB-DL on 22 Mbps; 65 Mbps remux on 94 Mbps), fast-check properties over VBR traces / varying R / finite client buffer (no underrun, bounded over-buffering), choice-not-transcode; unit ffprobe CSV parsing + a real ffprobe run on the test reel |
| H5 | `SubtitleStreamIndex = -1` unless picked; PGS on canvas, ASS via libass-wasm; burn-in only after a warning; reasons mapped | contract *no subtitle unless picked (-1)…*, *the 4K item's PGS track is rendered by the player*; unit PGS ×3 (pixel cross-check with ffmpeg); e2e subtitles test |
| H6 | Pre-warm scope (film / one season), global daily budget, persistent dedupe, Radarr/Sonarr `prewarm` tags | contract H6 ×3 |
| M7 | Tizen first-run LAN address; refuses the tunnel | e2e `tizen.spec.ts` |
| M8 | `webapis.network.getActiveConnectionType()`; link cap only in smart start, never `MaxStreamingBitrate` | quality.test.ts (`MaxStreamingBitrate` stays 200 M on Tizen Ethernet); smartstart *the cap is only a smart-start input* |
| M9 | `BreakOnNonKeyFrames` false for Tizen/native HLS | quality.test.ts profile assertions + snapshots |
| M10 | Full 27-name `TranscodeReason` mapping | quality.test.ts contract against `contracts/jellyfin-transcode-reasons.json` (from 10.11.11) |
| M11 | Chromium 85 compatibility: PostCSS compat pass, `@supports` fallbacks, compat lint, CSS audit, classic build from `file://` | `compat.test.ts` (5); e2e `tizen.spec.ts` |
| M12 | Signed image URLs, width whitelist, SVG rasterised + sandboxed, LRU disk cap | contract M12 ×2; `bff.test.ts` image tests now sign URLs (unsigned → 403) |
| M13 | No session in URLs (stream tokens), idle expiry, sign-in rate limit + PIN lockout, tunnel gate | contract M13 ×5; `bff.test.ts` token URLs |
| M14 | TV-mode bench, layer/memory measurement, O(1) `LocalIndex.add`, 5k typeahead, mock-only TTFF label, library refresh after import | `npm run bench`; unit *adding a 5,000-title library is linear*; contract *the movie libraries are scanned (once per 30 s)* |
| M15 | hls.js single rendition: no ABR tuning, sane buffers | Player config (60 s / 120 MB); README claims removed |
| L16 | Trivially passing tests made real (Multiview tile count, pre-warm availability now polls for `preparing`/`ready`) | e2e |
| L17 | HEVC 8-bit probe, `DOVIInvalid`, VideoLevel/VideoProfile conditions | quality.test.ts |
| L18 | Apple: no passthrough flag (Safari decodes E-AC-3; audio effects allowed) | quality.test.ts |
| L19 | Multiview on Tizen: 1 decoded tile + stills unless a runtime check proves 2 decoders | e2e *Multiview on a Samsung TV…* |
| L20 | Prewarmer log ≤ 200, seen pruned | unit *bounded memory (L20)* |

## 1. Unit (vitest, `tests/unit`, 134 tests)

| File | Covers |
|---|---|
| `parse.test.ts` (15) | NL parser: decades in every spelling (`90s`, `1990s`, `’80s`, `80's`, `00s`, `the 70s`), genre synonyms and moods, typo'd genres (`thriler`, `comdies`), `with <person>`, `directed by <hyphenated-name> in 4K`, person names that stop at genre words, known people without a keyword, short/long/"under 90 minutes"/"under 2 hours", `4k … on my nas`, `on demand`, filler words only stripped from NL queries, sort words only count alongside other signals (so "new" can still be a title), year ranges, mapping to browse filters and Seerr discover params |
| `search.test.ts` (14) | normalisation, Damerau edit distance, score ordering (exact > prefix > typo > none), leading articles, query correction, top hit (title / person / genre), typo top hit, "movies with X" (filmography, movies only), "directed by X", "90s sci-fi", "short comedies", "on my NAS", Shows grouping + Genres |
| `availability.test.ts` (14) | Seerr status → Ready / Partly ready / On demand / Requested / Preparing / Unavailable, including DECLINED/FAILED requests, BLOCKLISTED, AVAILABLE-but-not-yet-in-Jellyfin, download progress + ETA aggregation, `timeLeft` parsing; poll status → pipeline step (requested → searching → found/downloading → mounted → library → ready), with progress monotonic |
| `rows.test.ts` (14) | Continue Watching (2–95 %, newest first, hidden items, episode captions), Next Up, Top 10 (cap + minimum), New on evsiu, Because you watched, genre rows, Leaving Soon window, collections, hero preference; certification levels across movie and TV scales; kids filter; empty rows dropped; browse filter combinations |
| `resume.test.ts` (10) | ticks ↔ seconds, Jellyfin resume thresholds (5 % / 90 % / 300 s), clamping, formatting, 10 s report cadence, skip-segment detection, trickplay sheet/tile lookup for 10×10 sheets |
| `quality.test.ts` (25) | client classification (Tizen / Safari / Chromium / generic from UA + hints); **DeviceProfile snapshot per class** plus explicit assertions checked against jellyfin-web's `browserDeviceProfile.js` — S95: HEVC Main/Main10 with `VideoProfile`/`VideoLevel` (≤ 183)/`VideoBitDepth` conditions, H.264 level ≤ 51, the Tizen DV base-layer range list (incl. `DOVIInvalid`, `DOVIWithEL`), E-AC-3/AC-3 direct, no TrueHD/DTS, TS HLS with `BreakOnNonKeyFrames: false`, `MaxStreamingBitrate` 200 M even on Ethernet (the port only feeds smart start); Safari: DV incl. profile 5, no passthrough flag, `MinSegments` 2; Chrome: AAC/Opus, never DV/TrueHD/DTS; subtitle profiles vtt/ass/ssa/pgssub External (all Encode only when burn-in is chosen). **TranscodeReason contract**: the 27 names of Jellyfin 10.11.11 each classified as video/audio/container; **plans + quality-path lines**: WEB-DL direct play with passthrough; remux TrueHD → audio-only transcode with video copied; Chrome + DV remux → audio transcode with the DV layer dropped (EncodingHelper copies DV-with-HDR10 video for HDR10 clients); `SubtitleCodecNotSupported` → re-encode with "subtitles burned in"; unknown reason names ignored |
| `smartstart.test.ts` (15) | VBR-aware plan (`shared/quality/smartstart.ts`): regressions **4K WEB-DL (18 Mbps avg VBR) on the 22 Mbps evening line** plays at full quality after a short head start and **65 Mbps remux behind the 94 Mbps port** starts at once or within seconds — neither becomes a transcode; a remux whose busy scenes exceed the port for minutes is a choice; head start bigger than the server cache → choice; unprobed time uses average × 1.1; `minHeadStart` exact on a step trace; ffprobe packets → bins. **fast-check properties**: ingest-limited VBR traces never stall and wait at most the true minimum + safety + 1 s (bounded over-buffering); varying ingest that stays ≥ the planned R never stalls; client-limited with a finite 120 MB client buffer either fits the buffer without a stall or returns an honest choice; control: the old shorthand stalls. Estimator: EWMA over ≥ 256 KB transfers, partial (aborted) transfers count, reset per play |
| `round3.test.ts` (14) | TmdbIndex lanes ×3 (Seerr pointers win; 4K library root; Best never falls back to Play now); PGS ×3 (display-set round trip, every RLE code, BT.709 colours, and a pixel comparison against ffmpeg's own PGS decoder); Warmer ×4 (reads from the play position, never further ahead than the cache allows, stops on stop; queues beyond maxJobs; refuses paths outside the roots and `..` traversal; real `ffprobe -read_intervals` on the cached head of the test reel; CSV parsing); bounded Prewarmer memory; 5,000-entry LocalIndex (linear add, queries < 50 ms); subtitle fixtures |
| `compat.test.ts` (5) | built CSS audited for Chromium 85: no mixed `:focus-visible`/`:is`/`:where`/`:has` selector lists, no `inset`/`@layer`/`@container`/dynamic viewport units, `color-mix()` always after a plain fallback, every `aspect-ratio` has a fallback; eslint-plugin-compat over the sources; built bundles scanned for post-Chromium-85 builtins |
| `prewarm.test.ts` (8) | Prewarmer dedupe per title/season/episode for 48 h, token-bucket rate limit + refill, setting toggle, retry after a failed send; SWR cache (fresh hit, stale-while-revalidate, shared in-flight load, prefix invalidation); Up Next ordering + dedupe; LocalIndex typeahead (word-prefix, all words must match, ranking, one typo: "lantren" → Paper Lanterns), and < 50 ms over 5,000 entries |

## 2. Contract (vitest, `tests/contract`, 107 tests)

**(a) Typed against `@jellyfin/sdk` (tsc strict).** The BFF calls Jellyfin only through the SDK's generated clients
(`getLibraryApi`, `getShowApi`, `getMediaInfoApi`, `getSessionApi`, `getUserDataApi`, `getMediaSegmentApi`, `getUserApi`,
`getAuthenticationApi`, `getLiveTvApi`). The Jellyfin fixtures (`tests/fixtures/jellyfin.ts`) are typed as the SDK models
(`BaseItemDto`, `PlaybackInfoResponse`, `MediaSegmentDtoQueryResult`, …). The type check caught real issues during development;
for example, 10.11's `BaseItemPerson` has no `ProviderIds`.

**(b) Seerr against the real OpenAPI spec (`seerr-spec.test.ts`, 33).** `contracts/seerr-api.yml` comes from
`seerr-team/seerr@f88515b` (see `contracts/SOURCE.txt`). Ajv validates:
- all 20 response fixtures against their operation's response schema (search, search-person, trending, discover movies/tv,
  upcoming, recommendations, movie details in six pipeline states, tv details, person, combined credits, request created,
  request list, users, watchlist), plus a negative control
- request bodies (`POST /request` for a movie, all TV seasons and some seasons; `POST /watchlist`)
- every discover query we can build (every genre × 5 sorts × decade/runtime/score/language/page, plus NL examples), which
  must be declared parameters with valid enums
- every `SeerrClient` method (20), which must hit a spec path with declared params and a valid body
- known spec ⇄ code mismatches, each kept as a test so a spec fix will flag it (listed below)

The validator also caught a mistake in our own fixtures: `MovieDetails.collection` is not nullable, so the real API omits it
instead of sending `null`.

**(c) BFF integration against fake upstreams (`bff.test.ts`, 30; `cors.test.ts`, 3).** Two small Fastify servers stand in
for Jellyfin and Seerr and record every request. The real BFF (`buildApp`, real SDK/axios, real fetch) is driven through
`app.inject`. The tests assert the exact path, query, headers and body sent upstream for:

| Flow | Asserted upstream traffic |
|---|---|
| login | `GET /Users?isHidden=false&isDisabled=false` with `Authorization: MediaBrowser Client="evsiu-cinema", Device="evsiu%20Media", DeviceId="evsiu-cinema-bff", Version=…, Token="<api key>"`; `POST /Users/AuthenticateByName {Username, Pw}` with an empty token; Seerr `GET /api/v1/user?q=Edison&take=50` with `X-Api-Key`; wrong PIN returns 401; no session returns 401 |
| home rows | `/UserItems/Resume?userId&limit=20&mediaTypes=Video&enableUserData=true` (user token), `/Shows/NextUp?…enableResumable=false`, `/Items/Latest?includeItemTypes=Movie,Series&groupItems=true`, favourites, TMDB index `/Items?hasTmdbId=true&fields=ProviderIds&enableImages=false&limit=500&startIndex=0` (API key); Seerr trending/discover/upcoming/recommendations with `X-Api-User: 1`; ≥8 rows; Ready/On demand mapping; image URLs |
| search | `/api/v1/search?query=low tide&page=1` + Jellyfin `searchTerm`; "movies with Hana Morikawa" → person search → `/person/{id}` + `/combined_credits`; "90s sci-fi" → `/discover/movies?genre=878&primaryReleaseDateGte=1990-01-01&…` and `/discover/tv?genre=10765&firstAirDateGte=…` |
| request | `POST /api/v1/request {"mediaType":"movie","mediaId":900002,"is4k":false}` with `X-Api-User: 1` |
| poll until available | steps `searching → found → mounted → ready`; when Seerr says AVAILABLE but the index hasn't caught up, falls back to `/Items?searchTerm=Ashfall&years=2023,2024,2025&includeItemTypes=Movie` and caches the match |
| play | `POST /Items/{id}/PlaybackInfo` body (`UserId`, `StartTimeTicks` from UserData, DeviceProfile built from browser caps, Enable* flags); direct-play URL through `/api/stream/<session>/Videos/{id}/stream?static=true&mediaSourceId=…&playSessionId=…`; segments → Intro/Outro seconds; trickplay template; external subtitle `DeliveryUrl` with `ApiKey` stripped; no secrets in the session JSON; the proxy forwards `Range` and the user token **as a header**; non-media paths and unknown sessions are rejected; the transcode path (HLS `TranscodingUrl`, ApiKey stripped) resolves through the proxy; a series without an episode id plays Next Up |
| progress | `POST /Sessions/Playing`, `/Sessions/Playing/Progress` (×2, `IsPaused` on pause), `/Sessions/Playing/Stopped`, with `PositionTicks` exact |
| favourite toggle | `POST`/`DELETE /UserFavoriteItems/{id}?userId=` |
| watchlist toggle | `POST /api/v1/watchlist {"tmdbId":900003,"mediaType":"movie"}` + `X-Api-User`; `DELETE /api/v1/watchlist/900003?mediaType=movie`; merged My List |
| details / people / images / kids | show detail from Jellyfin seasons/episodes + Seerr credits; upstream 404 surfaces as 404; movie detail merges Seerr + Jellyfin media info; person split; image proxy (TMDB + Jellyfin, disk/memory cache hit, SSRF attempts refused); kids login is passwordless and R-rated titles return 403 |
| API surface | **every** recorded Jellyfin path matches a `localVarPath` template in the installed SDK's generated clients, except the server-issued `TranscodingUrl` (`/videos/{id}/master.m3u8`). **Every** recorded Seerr call matches a spec operation with declared query params and a valid body |
| config | `MODE=mock` behaviour, CORS only for configured origins (Tizen `null`), startup refuses incomplete live config, `SEERR_USER_MAP` parsing |

**(d) Round 2 (`round2.test.ts`, 18; `profile-sdk.test.ts`, 4).** Same fake upstreams:

| Flow | Asserted |
|---|---|
| DeviceProfile → PlaybackInfo | for each client class the `POST /Items/{id}/PlaybackInfo` body carries the class's profile (Tizen: TS HLS, `eac3,ac3,aac` transcode audio, no TrueHD/DTS DirectPlay, `VideoRangeType` without `DOVI`, `MaxStreamingBitrate` 94 000 000); flat probe results accepted; smart-start "lower quality" lowers `MaxStreamingBitrate`. `profile-sdk.test.ts`: every enum value in every generated profile is a member of the SDK's `DlnaProfileType`, `MediaStreamProtocol`, `EncodingContext`, `ProfileConditionType/Value`, `CodecType`, `SubtitleDeliveryMethod`, `VideoRangeType` enums, and the object type-checks as the SDK's `DeviceProfile` |
| one version | every request is `POST /api/v1/request {…,"is4k":false}` (a stray `lane=best` changes nothing); title detail has no lanes |
| pre-warming | first title-page look sends one Play-now request, repeats are deduped (no second Seerr call), titles on the NAS are skipped, next-episode pre-request asks for that season only, bursts are rate-limited |
| remote / handoff | `GET /Sessions?controllableByUserId=…&activeWithinSeconds=960` → devices (Shield flagged lossless); `POST /Sessions/{id}/Playing/PlayPause` and `/Playing/Seek?seekPositionTicks=`; handoff = `POST /Sessions/{id}/Playing?playCommand=PlayNow&itemIds=…&startPositionTicks=…&mediaSourceId=` (Best lane → 4K source) |
| Watch Together | `/SyncPlay/List`, `/SyncPlay/New {GroupName}`, `/SyncPlay/Join {GroupId}`, `/SyncPlay/SetNewQueue {PlayingQueue, PlayingItemPosition, StartPositionTicks}`, `/SyncPlay/Pause`, `/Unpause`, `/Seek {PositionTicks}`, `/Leave`, each with the user token and a **per-login DeviceId** (SyncPlay keys sessions by device, so two people on the BFF must not share one) |
| watched / caching / images | `POST`/`DELETE /UserPlayedItems/{id}`; `/api/home` ETag → 304 and Seerr reads served from the SWR cache (no second upstream call); Brotli/gzip; `/api/img?w=360` → 384 px WebP or AVIF by `Accept`, `immutable` (TMDB `w500` fetched upstream), less than half the original's bytes, and a BlurHash attached to the next JSON that mentions the image; `/api/probe` streams bytes; the stream proxy feeds `/api/throughput` |
| API surface | every new Seerr call matches a spec operation; every new Jellyfin path is a template in the installed SDK |

**(e) Round 3 (`round3.test.ts`, 19).** Same fake upstreams, now with two Jellyfin items for one TMDB id (WEB-DL + 4K
remux with a PGS track), Seerr `jellyfinMediaId4k`, a paced media endpoint, a remote "rclone" directory for the warmer,
`/Library/VirtualFolders` and `/Items/{id}/Refresh`, and a hostile SVG. Asserted: lane → item (H1, both with and without
Seerr's pointer; no Best copy → 409); play starts a warm job whose status reports cached bytes, measured ingest and a plan,
and a slow client link makes the client the bottleneck (H2/H3); a file outside the warm roots is "local" (no reads);
`SubtitleStreamIndex: -1` by default and burn-in only on request (H5); show pre-warm requests season 1 with the Sonarr tag,
films get the Radarr tag, the daily budget caps requests and dedupe survives a restart (H6); a vanished download triggers a
library refresh once per 30 s (M14); PIN lockout with `Retry-After`, per-IP sign-in limit, idle expiry, no session id from
URLs, tunnel gate for profiles/sign-in and video (M13); SVG rasterised with `nosniff` + sandbox CSP, LRU cache cap (M12); an
aborted range still yields a throughput sample (H3).

## 3. End-to-end (Playwright, Chromium 141, `e2e/`, 25 tests)

The tests run against the **production build**. `/opt/pw-browsers` Chromium matches `@playwright/test@1.56.1`.

**Project `mock` (11 tests, plus the demo).** The BFF runs with `MODE=mock` and the browser falls back to MockSource.
1. Profiles → Edison focused by default → Enter → PIN pad (1234) → home with hero + **19 rows** (asserts continue, nextup,
   top10, new, trending, mylist, preparing and leaving).
2. **D-pad:** ArrowDown from the hero's Play lands on Up Next, then Continue Watching, more downs reach Top 10, Right Right
   focuses #3 (DOM focus follows one frame later), Enter opens the title with Play focused, Backspace goes back, ArrowUp
   reaches the glass tab bar.
3. **Play a Ready title:** Enter on Play; HLS via hls.js (MSE); the intro segment shows **Skip Intro** and focuses it; Enter jumps
   to ≥15.5 s; focus parks on the scrubber; Right shows the **trickplay** thumbnail and seeks +10 s; the audio/subtitle panel
   enables English subtitles; Escape closes the panel; Escape exits (progress reported); **Continue Watching** shows the title with
   >30 %; playing again shows the **resume prompt** and resumes.
4. Episodes: direct play; jumping to the credits shows the **next-episode card with countdown**; Play now advances to E5.
5. Search "hana morikawa" → person top hit → person page → On-demand Ashfall ("On demand · ~1 min") → Play → **Preparing**
   view passes searching, found and mounted with monotonic % (the request itself already went out when the title page
   opened — pre-warming) → plays → back shows **On your NAS**.
6. My List add on the title page → appears in My List → remove → gone.
7. Browse: Type and Decade filters narrow the count; Reset restores it; "On your NAS" leaves only Ready/Partly ready cards;
   genre page.
8. Kids profile: no R / TV-MA / PG-13 cards anywhere; searching "ashfall" returns nothing; "bolt" finds Bolt & Fern; the direct
   URL to an R title says "not available on this profile".
9. Shows, Live guide, Sports and Settings render; the theme switches to Day.
10. **Phone 390×844 (touch):** bottom glass tab bar, no horizontal scroll on home, search or title; NL search interpretation
    shown; episodes; player.
11. PWA: manifest (standalone), every icon, `sw.js` and `/api/config` are served.

**Rounds 2–3 (`round2.spec.ts`, 9 tests, project `mock`).**
1. **One version:** the title page shows no Versions / quality lanes; the "..." menu carries audio + subtitles; the
   collection link opens the Meridian Cycle page with both films.
2. **Player parity:** quality-path line in the top bar and info panel, **Why?** list; chapters panel seeks to Act two;
   **What did they say?** jumps back ≥ 8 s and shows subtitles; speed 1.5×; **Enhance Dialogue** builds the Web Audio graph
   (+7 dB presence); sleep timer 15 min; **Who's on screen** lists the cast.
3. **Smart start (round 3):** on the simulated 22 Mbps evening line a WEB-DL plays at once (`data-mode="now"`); Best quality
   (remux) gets a head start whose countdown is counted in bytes warmed on the NAS ("… of … MB cached on the NAS"), and
   *Start now anyway* plays; on "Away (8 Mbps)" the client link is the bottleneck and the player offers a choice, where
   *lower quality* plays a *Transcoding* session — nothing transcodes without that click.
4. **Subtitles (round 3):** none by default; the PGS track is drawn on a canvas (cue present at the right time), the ASS track
   runs through libass-wasm, and the DVD track asks for confirmation before burning in (the quality line then says so).
5. **Pre-warming:** opening On-demand Ashfall sends one `title-open` request; resting on Play doesn't send a second; the
   title's availability moves to Preparing/Ready on its own.
6. **Multiview on a Samsung TV (round 3):** one decoded tile plus stills; after the decoder check passes, two decoded tiles.
7. **Typeahead:** "pap" and the typo "lantren" both suggest Paper Lanterns at once; Enter opens it.
8. **Sports:** scores hidden by default, toggle reveals them; Multiview shows the tiles with only the selected tile unmuted,
   and audio follows ArrowRight.
9. **Remote, Watch Together, Glass, Mark watched:** `/remote` sends PlayPause to the S95; tab A starts a watch party, tab B
   joins, A pauses → B pauses; Send to → `handoff:m-meridian@<pos>:now`; Glass effects → Lite sets `html.glass-lite`; Mark
   watched flips the button.

**Demo (`demo.spec.ts`).** `dist-demo/index.html` (2.5 MB) opened from `file://`: profile → home with ≥8 rows → hash route
to the player → video plays from inlined media. No network request other than the HTML file, and no page errors.

**Project `live-fake`: Tizen (`tizen.spec.ts`, round 3).** The classic (non-module) Tizen bundle is opened from `file://`
with a Tizen user agent: the first-run screen asks for the server; an address whose `/api/config` answers through the tunnel
(the test injects `cf-ray`) is refused; the LAN BFF is accepted → profiles → home; artwork URLs pin `f=webp`.

**Project `live-fake` (live.spec.ts).** The same production build behind the BFF in `MODE=live`, talking to the fake Jellyfin and
Seerr (`tests/live-fake/run.ts`). The fake serves the real WebM reel for direct play and the real VP9 fMP4 HLS for transcodes.
- Jellyfin users as profiles → PIN → home rows built from Jellyfin + Seerr (LiveSource confirmed via `window.__evsiu.mode`).
- Ready title → resume prompt from Jellyfin UserData → start over → plays through `/api/stream/<session>/Videos/…/stream`;
  Escape sends `/Sessions/Playing/Stopped`; PlaybackInfo and stream calls confirmed upstream.
- Person search → On-demand title → My List → **Seerr watchlist POST** → Play → `POST /request` → polling advances the Preparing
  view → **hls.js plays `master.m3u8` through the proxy** (segments fetched upstream; no `ApiKey` in any browser URL).

### Screenshots (`test-results/screens/`)

TV (1920×1080): `01-profiles` `02-pin` `03-home` `04-home-dpad-top10` `05-title-ready` `06-player-skip-intro`
`07-player-trickplay` `08-player-tracks` `09-continue-watching` `10-resume-prompt` `11-title-show-episodes`
`12-player-next-episode` `13-search-person` `14-person` `15-title-ondemand` `16-preparing` `17-mylist` `18-browse-filters`
`19-genre` `20-kids-home` `21-shows` `22-live-guide` `23-sports` `24-home-day-theme` `40-demo-file-player` `50-live-home`
`51-live-search` `52-live-preparing`. Phone (390×844 @2x): `30-phone-home` `31-phone-search` `32-phone-title`
`33-phone-episodes` `34-phone-player`. Round 2: `20-title-lanes` `21-best-explainer` `22-player-quality-why`
`23-player-whos-on-screen` `24-smart-start` `25-search-typeahead` `26-multiview`.

## 4. Benchmarks (`npm run bench`, `scripts/bench.mjs`)

Playwright + CDP against the production build (BFF `MODE=mock`, 1920×1080) in three groups: desktop unthrottled, desktop
4× CPU, and **TV mode** (Tizen 7 UA → glass-lite + WebP artwork + TV focus model, 4× CPU, a browser with
`--disable-gpu-rasterization --num-raster-threads=1`). A layer run compares compositor layers, an upper bound on their
backing memory and key latency with and without per-card promotion. Typeahead is measured with the demo catalogue and
with `?library=5000`; image bytes come from the live-fake stack with realistic artwork. Budgets live in
`scripts/bench-budgets.mjs`; the script exits 1 if any is exceeded. `bench-results/baseline.json` (round 1),
`round2.json` and `latest.json` feed `scripts/bench-report.mjs`, which writes `BENCHMARKS.md`. The On-demand TTFF is a
mock-pipeline number only; BENCHMARKS.md gives a real-world estimate next to it. `scripts/keydiag.mjs` (with
`scripts/diag-server.sh`) breaks key latency down per key and can record a CPU profile or a trace.

### Bundle

| Asset | Raw | gzip |
|---|---|---|
| Initial JS (`index-*.js`: React, router, spatial nav, first-paint pages, MockSource catalog) | 391 KB | **129 KB** |
| CSS | 45 KB | 10 KB |
| Player chunk (lazy) | 41 KB | 13 KB |
| libass-wasm loader (lazy, only for ASS tracks) + worker/wasm in `/libass/` | 19 KB + ~7 MB wasm/worker | 6 KB |
| Search / Settings / extras chunks (lazy, prefetched at idle) | 8 / 5 / 4 KB | 3 / 2 / 2 KB |
| hls.js (lazy, only for HLS when the browser lacks native HLS) | 581 KB | 181 KB |
| Fonts (Jost 300/400/500, Plex Sans 400/500/600, Plex Mono 400, latin woff2) | ~170 KB | – |
| `dist-demo/index.html` (everything inlined, incl. H.264 + VP9 reels) | 2.6 MB | 1.7 MB |

## Spec mismatches found

### Seerr (`seerr-api.yml` vs the server code in the same repo)
1. **`X-Api-User` is not in the spec.** `server/middleware/auth.ts` honours it with a valid `X-Api-Key` (it acts as that user,
   defaulting to user 1, the admin). The BFF relies on it so requests and watchlists belong to the right person.
2. **Media status codes:** the `MediaInfo.status` description says `6 = DELETED`. `server/constants/media.ts` has
   `6 = BLOCKLISTED, 7 = DELETED`. `shared/availability.ts` follows the code.
3. **`MediaInfo` schema omits** `jellyfinMediaId`, `jellyfinMediaId4k`, `downloadStatus[4k]`, `serviceUrl` and `mediaUrl`, which
   `server/entity/Media.ts` returns. We use `jellyfinMediaId` and `downloadStatus` when present but never depend on them.
4. **Watchlist create:** the schema names the field `type`. The zod validator (`watchlistCreate`) requires `mediaType` and the
   route returns **201** (documented: 200). We send `{tmdbId, mediaType}`.
5. **`GET /user/{id}/watchlist`:** local (non-Plex) items carry `mediaType`, while the spec documents `type`. We read both.
6. **`User` schema omits** `jellyfinUsername` / `jellyfinUserId`. We match on username / jellyfinUsername / displayName, and
   `SEERR_USER_MAP` overrides.
7. **4K fields:** `MediaInfo` also omits `jellyfinMediaId4k` and `downloadStatus4k` (the code returns them). The Best-quality
   lane reads `status4k` (documented) and uses the 4K ids only when present.

8. **Request `tags`:** `MediaRequest.request()` (`server/entity/MediaRequest.ts`) reads `requestBody.tags` (Radarr/Sonarr tag
   ids) and passes them to the Arr, but the `POST /request` schema doesn't list `tags`. Pre-warm requests send it (for the
   Maintainerr rule); a test keeps the mismatch visible. Seerr applies override rules only for non-advanced users, so if a
   rule replaces tags for this user, check the request in Radarr.

### Jellyfin 10.11.11 source (ground truth for round 3)
1. `TranscodeReason.cs` has 27 names (`contracts/jellyfin-transcode-reasons.json`); `SubtitleCodecNotSupported` and
   `ContainerBitrateExceedsLimit` force a video re-encode.
2. `EncodingHelper` copies DV-with-HDR10/HLG/SDR and HDR10+ video for an HDR10 client, stripping the DV RPU, so a
   `VideoRangeTypeNotSupported` reason does not always mean a re-encode.
3. `StreamInfo` builds subtitle URLs as `/Videos/{id}/{msId}/Subtitles/{index}/{ticks}/Stream.{format}`; PGS is delivered raw
   as `Stream.pgssub` (`SubtitleEncoder`), which is what the client-side PGS renderer fetches.
4. jellyfin-web sets `BreakOnNonKeyFrames` only for Apple, Edge and hls.js; `MinSegments` 2 on Apple; Tizen ranges add the
   DV base-layer variants.

### Jellyfin (assumptions vs `@jellyfin/sdk` 1.0.0, API_VERSION "13.0.0", MINIMUM_VERSION 10.10.0)
1. **No DynamicHls client in SDK 1.0.0.** There is no `master.m3u8` builder. We use PlaybackInfo's server-issued
   `TranscodingUrl`, which is what jellyfin-web does, and direct `/Videos/{id}/stream?static=true` otherwise.
2. **No `AnyProviderIdEquals` on `/Items` in 10.11**, so you can't look an item up by TMDB id. The BFF keeps a TMDB→item index
   (`HasTmdbId=true`, `Fields=ProviderIds`, paged 500, cached 60 s) and falls back to name + year search. Matches are cached.
3. **`BaseItemPerson` has no `ProviderIds`.** Cast from Jellyfin links to Jellyfin person pages (`jf-p-…`); TMDB person pages
   come from Seerr credits.
4. The **legacy `/Users/{userId}/Items/*` routes are gone**. The SDK uses `/UserItems/Resume`, `/UserFavoriteItems/{id}`,
   `/UserItems/{id}/UserData|Rating` and `/Items?userId=`, and so do we.
5. The SDK URL-encodes the device name (`Device="evsiu%20Media"`) and sends `Token=""` before login. Arrays go as repeated
   query keys. All of this is standard for official clients.
6. `UserPolicy.MaxParentalRating` is numeric. We don't map numbers to certifications; any limited user gets `KIDS_MAX_CERT`.
7. **SyncPlay and remote control are per device.** Jellyfin keys sessions by `DeviceId`; one fixed BFF DeviceId would merge
   everyone into one session. The BFF now binds a DeviceId per login (`evsiu-cinema-bff-<random>`) to that user's token.

### Research-note formula
The smart-start shorthand **S = (D−t)(1−R/B) + 10 s** under-buffers: even for a constant-bitrate file it should be
L·(B−R)/R, a factor B/R larger. With peaks the exact worst-case bound is **S = B·L·(P−R)/(R·P) + 10 s** (all peaks
first). `smartstart.test.ts` keeps both: the property test proves the bound never underruns, and a control test shows the
shorthand does.

## Go-live checklist (only verifiable against the real servers)

- [ ] Jellyfin reports the version pinned as `JELLYFIN_TAG` in deploy/.env.example (`/System/Info/Public`).
- [ ] Jellyfin API key created; `GET /Users` with the key lists Edison / Guest / Kids; the Kids user has a parental limit.
- [ ] Every profile can sign in (PIN/password; passwordless Guest/Kids with an empty `Pw`).
- [ ] Movies and series carry **TMDB provider ids** (metadata fetchers on). The index size ≈ library size, and spot-check that
      "Ready" matches what Jellyfin shows.
- [ ] Seerr's Jellyfin integration is linked and populates `jellyfinMediaId`. Seerr usernames match Jellyfin, or set
      `SEERR_USER_MAP`.
- [ ] `X-Api-User` acts correctly: requests show **"Requested by Edison"**. Users have REQUEST (and AUTO_APPROVE if wanted)
      permissions; Kids may need approval.
- [ ] Watchlist add/remove via API key + `X-Api-User` works for Jellyfin-auth users.
- [ ] While Radarr/Sonarr fetch via **NzbDav**, `downloadStatus` appears and completes in seconds (mounted). Torrent fallback
      shows progress. Tune the poll cadence (2 s → 10 s) if needed.
- [ ] After import, the title flips to Ready within one poll (library scan or real-time monitor on for the NzbDav mount path).
- [ ] **Media segments**: the intro-skipper (or chapter) segment provider is installed; `/MediaSegments/{id}` returns Intro/Outro.
- [ ] **Trickplay** generated for the library; `/Videos/{id}/Trickplay/{width}/{index}.jpg` serves tiles (width ≥ 240 preferred).
- [ ] PlaybackInfo with the browser device profile gives **Direct Play** on Chrome, Safari and the S95 for the common files.
      Transcodes produce HLS whose relative segment URIs resolve through `/api/stream/<session>/…` (NPM `proxy_buffering off`).
- [ ] Subtitles: none by default; `.vtt` loads through the stream token; a Blu-ray PGS track renders on the canvas on the S95
      at an acceptable cost; an ASS track keeps its styling (libass-wasm on Chromium 85); a DVD track only burns in after the
      warning.
- [ ] Jellyfin dashboard shows "Now playing" from evsiu Media; resume points and Played state persist; Next Up advances.
- [ ] Favourites and Likes ratings round-trip in jellyfin-web.
- [ ] **Live TV**: the HDHomeRun (and/or the FastChannels M3U) tuner + Schedules Direct / XMLTV guide populate
      `/LiveTv/Channels` and `POST /LiveTv/Programs`; a channel plays in Chrome (Jellyfin transcodes MPEG-2 1080i) and
      on the S95; stopping frees the tuner (HDHomeRun status page); Record / Record series create Jellyfin timers and the
      recording appears in Recordings; Start over plays the in-progress recording.
- [ ] **Profiles from the app**: Add profile creates the Jellyfin user with the expected policy (libraries, rating limit,
      sessions, remote bitrate) and the Seerr user with the quotas; an uploaded picture shows in jellyfin-web; delete removes
      both. An invite link opened on a phone over Tailscale creates a working profile.
- [ ] **Ledger write-back**: evict a half-watched title, re-request it, and check jellyfin-web / Swiftfin resume at the
      same point on the new item.
- [ ] **Keep tag**: after a sync, Radarr/Sonarr show `evsiu-keep` on titles someone is watching; Maintainerr's preview
      excludes them (MAINTAINERR.md).
- [ ] **Head store**: `/heads` is a tmpfs of the right size; `GET /api/admin/headstore` lists Up Next heads as ready; a
      RAM-warm play's first request carries `x-evsiu-head: ram;…`; time to first frame on the S95 under 1 s.
- [ ] **NPM real_ip**: a tunnel request logs the visitor's IP; a forged `CF-Connecting-IP` from the LAN logs the LAN IP.
- [ ] **2FA**: enrol the admin with a real authenticator app; codes from the phone verify; the activity log records it.
- [ ] Sportarr items carry a Sports genre (or adjust the query).
- [ ] NPM proxy host plus the `/api/stream/` advanced block; Cloudflare Tunnel → NPM only; LAN/Tailscale used for heavy streams.
- [ ] Tizen (S95): the classic build loads from the package, the first-run screen accepts the LAN address (split-horizon
      `media.evsiu.com` via AdGuard, or `http://<nas>:8095`) and refuses the tunnel, CORS `null` works, the remote's media
      keys arrive, and Back exits correctly. `webapis.network.getActiveConnectionType()` reports Ethernet. Compare HDR/DV/Atmos
      in `<video>` against AVPlay before relying on it.
- [ ] Multiview on the S95: the decoder check really tells one from two hardware decoders (watch for a black second tile).
- [ ] **S95 passthrough:** play a Play-now title (E-AC-3 Atmos) through the soundbar/AVR and confirm the Atmos indicator;
      the player line must say "passthrough". Then play a Best-quality remux and confirm Jellyfin's dashboard shows
      *audio transcode only* (video Direct Stream) to E-AC-3 5.1.
- [ ] **HDR10+ on the S95:** a HDR10+ file shows the HDR10+ badge in the TV's info banner (direct play, no tone mapping);
      a DV profile 8.1 file plays its HDR10 base; a profile 5 file is refused/transcoded (never green/purple).
- [ ] **Shield handoff:** the Shield's Jellyfin app appears in Send to with "lossless audio"; Send to Shield starts the 4K
      remux there at the same position and the AVR shows Dolby TrueHD Atmos / DTS-HD MA.
- [ ] **Seerr 4K server mapping:** Radarr-4K / Sonarr-4K are configured as Seerr's 4K servers with a remux quality profile;
      a Best-quality request shows as a 4K request, lands in the 4K library, and `jellyfinMediaId4k` / `status4k` update.
- [ ] **NzbDav connection pool:** size the NNTP connection pool for concurrent streams (each 4K remux stream ≈ 8–12
      connections at 32 MB chunks); verify two 4K streams + one pre-warm don't starve each other.
- [ ] **rclone chunk flags** on the NzbDav mount: `--vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M` (plus enough
      `--buffer-size`) and check that seeking in a remux starts within ~2 s.
- [ ] **Warming against the real mount:** `/mnt/remote` is visible read-only in the container (rslave); `GET /api/warm/<id>`
      reports an ingest rate close to NzbDav's real throughput; `ffprobe` on the cached head of a real remux returns packet
      sizes within a second or two; the rclone VFS cache really keeps warmed ranges (`--vfs-cache-mode full`, size/age flags
      above) — check `rclone rc vfs/stats` while warming.
- [ ] Smart start against the real line: the client link sample roughly matches a speed test from that device; the evening
      WEB-DL plays at once; a remux on a slow evening shows a byte countdown that matches the NAS cache growth.
- [ ] **Maintainerr rule** (Radarr *[list] Tags* contains `prewarm`, Jellyfin *Times viewed* = 0, *Date added* before 2 days)
      matches a test pre-warm after 48 h and nothing that was watched; the on-demand library has trickplay, chapter-image
      and intro/credits segment tasks turned off.
- [ ] **Round 6 — audio**: play a title with TrueHD Atmos + DD+ Atmos tracks on the S95: Jellyfin's dashboard shows the
      DD+ Atmos track direct (no audio transcode) and the AVR shows Atmos; a TrueHD-only remux shows "converts it to Dolby
      Digital Plus" in the player and an audio-only transcode in Jellyfin; Send to Shield bitstreams TrueHD Atmos.
- [ ] **Round 6 — 8K**: on the S95 (4K) an 8K-only title shows the "8K file on a 4K screen" line and the 4K offer; when
      a 4K version exists, Jellyfin's dashboard shows that version playing. On an 8K Samsung panel (if one is ever
      added) `productinfo.is8KPanelSupported` is true and the 8K file direct-plays.
- [ ] **Round 6 — Recyclarr**: `recyclarr sync --preview` with `config/recyclarr.yml` against the real Radarr / Sonarr
      (both instances each) shows the expected profiles and scores; the optional 8K profile only on the 4K instances.
- [ ] **Round 6 — Jellyfin server settings** from `config/jellyfin-server.md` applied; a 4K HDR → 1080p SDR transcode
      on the i5-1235U runs ≥ 1.5× real time with tone mapping (an 8K → 4K one is not expected to keep up).
- [ ] **Round 6 — start path**: `RCLONE_VFS_META_DIR` points at the mount's `vfsMeta` dir; a title read once
      before starts without the ~0.6 s ingest measurement; `x-evsiu-first-range` appears on a cold direct play and seeking
      right after start still works.
- [ ] **Cloudflare Access** in front of `media.evsiu.com`: through the tunnel without Access → profiles 403; with Access → the
      list appears; `/api/play` through the tunnel is always refused.
- [ ] **Merged catalog:** `/api/v1/watchproviders/movies?watchRegion=US` on your Seerr lists Netflix, Max, Disney Plus,
      Amazon Prime Video, Apple TV Plus, Hulu, Paramount Plus, Peacock Premium under those names (else adjust
      `shared/catalog/services.ts`); a `/discover/movies?watchProviders=<id>&watchRegion=US` call returns that service's
      titles; kids `certificationLte=PG&certificationCountry=US&certificationMode=range` really filters.
- [ ] **Netflix TSVs** are reachable from the BFF container (`curl -I https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv`)
      and the header row still matches `shared/catalog/netflix.ts`; most chart titles match on TMDB (check the BFF log / the rows).
- [ ] **Demo with a real TMDB key:** rows fill for every service, posters/logos load from image.tmdb.org, attribution shows.
- [ ] SyncPlay: two real clients (evsiu Media + jellyfin-web) in one group stay within ~1 s on pause/seek.
- [ ] Docker image builds on the NAS (Docker Hub was blocked in this sandbox, so the build stages were simulated: clean
      `npm ci` → build → `npm prune --omit=dev` → runtime layout served `MODE=mock` correctly, with 34 MB of prod deps).

## Tile accuracy audit (fix-bk-tiles)

| Where | What |
|---|---|
| `tests/unit/tile-audit.test.ts` | offline, with fakes: a tile's id vs kind / tmdbId, title (or original title), year ±1, TMDB poster URL shape, placeholder posters, repeats, one title+year behind two ids; remakes and namesakes (`matchTitle`, `pickTitle`), non-Latin titles, word-boundary near matches; every curated collection title has a sane year and no duplicate; the brand shelf's marks (no shared logo file, a mark source for every brand, `pending` until a lookup has a verdict) |
| `shared/catalog/tile-audit.ts` | the pure checks (`auditTile`, `auditTiles`, `auditCurated`) |
| **live audit** | `EVSIU_URL=http://<bff>:8080 EVSIU_PROFILE=<profileId> [EVSIU_PIN=…] npm run audit:tiles -- [--collections a,b] [--limit 120]` logs in, fetches every collection row (`/api/collections/:id`) and checks each curated title came back as that title/year with a real TMDB poster. Read-only, no paid API; exit 1 when anything is wrong |

## Per-page tile picture + preview-policy audit (backlog 3)

Do the tiles on every tile page actually show a picture, and do the live previews stay inside the device's preview policy?

| Where | What |
|---|---|
| `shared/catalog/tile-visual-audit.ts` + `tests/unit/tile-visual-audit.test.ts` | pure rules: a tile resolves to a loaded picture / generated art / text (blank, missing, stuck-loading, broken and collapsed pictures are findings); previews playing vs `previewPolicy()` (budget, still reasons, strip attributes); pictures found in API payloads and the proxy's answer for each |
| `e2e/r44-tile-pages.spec.ts` (mock build, `--project=mock`) | walks Home, Movies, Shows, the collections hub + four curated collections, brand and service pages, Browse, Live and Sports; scrolls every rail end to end; asserts every tile that comes into view resolves. Then the policy: desktop budget on `/live` and `/sports`, reduced motion keeps stills (`still:reduced-motion`, zero playing), a browser with no HLS engine keeps stills (`still:no-playback-engine`) |
| `npm run audit:tiles:pages` (data level, **run it against the NAS**) | `EVSIU_URL=http://nas:8080 EVSIU_PROFILE=<profileId> [EVSIU_PIN=…] npm run audit:tiles:pages -- [--only home,movies,shows,services,collections,live,sports] [--images 80] [--no-images]`: every page's payload is read, placeholder posters are listed, every distinct `/api/img` picture is fetched through the proxy and must be a 200 `image/*`. Read-only, no paid API. Exit 1 on any finding |
| `npm run audit:tiles:browser` (rendered tiles, **run it against the NAS**) | `EVSIU_URL=http://nas:8080 EVSIU_PROFILE_TESTID=profile-<id> npm run audit:tiles:browser` runs the same Playwright spec against the running server through `playwright.audit.config.ts` (starts and builds nothing; needs a PIN-less profile; `CHROME_PATH` for a browser outside Playwright's cache). `TILE_AUDIT_STRICT=1` also fails generated placeholder art |

Neither NAS command has been run against the real NAS from this build environment.

## Before and after numbers for a playback change
**Test plays never move anyone's saved places.** A browser driven by Playwright / WebDriver says so by itself. In a browser you drive any other way (remote debugging), or on a TV used for tests, run `localStorage.setItem('evsiu-test-play', '1')` on the page first. Scripts that call `/api/play` send `probe: true` or `automated: true`. The answer then has `untracked: true` and nothing reaches the ledger or Jellyfin. The fake test stack sets `TRACK_AUTOMATED=on`, because resume itself is under test there; never set it on a real server.

`scripts/measure-play/run.sh` runs the live version and a new one side by side on the real server, in throwaway containers: start, jump, language switch and the loudness of every speaker against the film's own sound. The live app is not touched, no resume point moves, `guard.mjs` refuses everything but reads and the test's own conversions, and nothing starts while somebody is watching. Build both versions with `npm run build:server` and copy `server/dist` and `scripts/measure-play` to the server.
