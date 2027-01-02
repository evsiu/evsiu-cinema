# Feature traceability

Every feature promised in rounds 1–6 → the automated test(s) that prove it → status. Test ids are `file › test name`
(abbreviated); `u` = tests/unit, `c` = tests/contract, `e2e` = e2e/ (Playwright, Chromium). Status:

- **✔ tested** — an automated test exercises the behaviour end to end at the level stated
- **◐ partial** — tested in part (e.g. logic unit-tested, UI not; or mock-only) — the gap is named
- **✖ not testable here** — needs real hardware / services; listed in TESTING.md's go-live checklist

Coverage is counted at the bottom.

## 1. Catalogue, rows and browsing (round 1 brief, round 4 merged catalogue)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 1.1 | The whole TMDB catalogue is the library; Ready / On demand / Preparing / Requested / Unavailable states | u availability › every phase test; c bff › "rows in Apple TV app order with correct availability mapping" | ✔ |
| 1.2 | Hero carousel (on-NAS titles preferred) | u rows › "hero prefers on-NAS titles"; e2e cinema › "profiles → PIN → home with hero and ≥8 rows" | ✔ |
| 1.3 | Up Next / Continue Watching with progress; remove from row | u rows › "continue watching keeps 2–95 %…honours hidden"; u prewarm › "in-progress, then next episodes…"; e2e features › "remove from Up Next" | ✔ |
| 1.4 | Next Up (next episodes) | u rows › "next up row"; c bff › "series without an episode id plays Next Up" | ✔ |
| 1.5 | Top 10 (fused across services) + official Netflix Top 10 | u catalog › RRF / official charts tests; c round4 › "fetches Netflix's TSVs…"; e2e live › home rows | ✔ |
| 1.6 | Trending, New, Because you watched X, genre rows, collections | u rows › "new on evsiu…", "because you watched…", "genre rows…", "collections…"; c round4 › "Apple TV app row order and badges" | ✔ |
| 1.7 | Leaving soon (Maintainerr) | u rows › "leaving soon within 14 days"; c c8-arr › "home gets a Leaving Soon row…", "kids never see…" | ◐ live wired (round 8) and contract-tested against a fake; a real Maintainerr is unverified |
| 1.8 | Requested by you / Preparing in Up Next | u prewarm › "in-progress, then next episodes, then ready requests…" | ✔ |
| 1.9 | Merged popularity: per-service discover, RRF k = 60, weights, freshness, penalties, ≤ 2 rows per title, diversity | u catalog › 14 property + rule tests; c round4 › 13 tests validated against seerr-api.yml | ✔ |
| 1.10 | Provider badges ("Popular on Max · Hulu", "#3 on Netflix") and attribution | u catalog › "providers and official ranks are carried for badges"; c round4 › "attribution lines…"; e2e round4 › "Popular On" | ✔ |
| 1.11 | Service pages (sidebar Services group) | c round4 › "/api/service/max…"; e2e cinema › sidebar test opens service pages | ✔ |
| 1.12 | Movies / Shows / Sports / Live pages | e2e cinema › "other screens render: shows, live guide, sports, settings"; c round4 › "/api/home/movie" | ✔ |
| 1.13 | Browse with filters (genre, decade, rating, runtime, 4K, language, where, sort) | u rows › "combines kind, genre, decade…"; e2e cinema › "browse with filters" | ✔ |
| 1.14 | My List from anywhere (owned → Jellyfin favourite, else Seerr watchlist) | c bff › 3 My List tests; e2e cinema › "My List add/remove"; e2e live › Seerr watchlist | ✔ |
| 1.15 | Kids profile: rating limit everywhere, kids rows only | u rows › "kids (PG) profile hides…"; u catalog › "kids: certification ceiling…"; c round4 › kids; e2e cinema › "kids profile hides R-rated titles everywhere" | ✔ |
| 1.16 | Demo: real Netflix chart titles, generated art; Connect TMDB from the browser | u tmdb › 10 tests; e2e round4 › "Settings → Connect TMDB…" | ✔ |

## 2. Title page, person page, search

| # | Feature | Proved by | Status |
|---|---|---|---|
| 2.1 | Apple-structured title page: logo/title, outlined badges, wide Play, More sheet, sections, Popular On, Info grid | e2e round4 › "title page has Apple's structure…" | ✔ |
| 2.2 | Play / Resume / Start from beginning (beside Resume, and in the menu of a part-way tile: `start-from-beginning.spec.ts`) | e2e cinema › "play a Ready title: resume-free start…"; e2e live › resume prompt | ✔ |
| 2.3 | Trailer | e2e features › "trailer plays from the title page" | ✔ |
| 2.4 | Rate (not for me / like / love) | e2e features › "rate a title: thumbs toggle and persist" | ✔ |
| 2.5 | Share | e2e features › "share copies the title link" | ✔ |
| 2.6 | Episodes: season picker, per-episode progress | e2e cinema › episodes test; e2e title-slide (‹ › buttons on the row); c bff › "title detail for an owned show includes seasons/episodes" | ✔ |
| 2.7 | Cast & Crew, More Like This, Details (audio/subtitle languages) | e2e round4 › sections; c bff › movie detail merges | ✔ |
| 2.8 | Person page: filmography split On evsiu / On demand | c bff › "person page… splits filmography"; e2e cinema › search → person | ✔ |
| 2.9 | Natural-language search ("90s sci-fi", "movies with …", "directed by …", "short comedies", "on my nas") | u parse › 15 tests; u search › 14 tests; c bff › 3 search tests | ✔ |
| 2.10 | Typo tolerance, instant local typeahead (< 50 ms on 5,000 titles) | u search › typo tests; u prewarm › "answers in well under 50 ms over 5,000 entries"; e2e round2 › typeahead | ✔ |
| 2.11 | Recent searches | e2e features › "recent searches come back as chips" | ✔ |
| 2.12 | Single-row tvOS search keyboard; results grouped Apple-style | e2e round4 › "search: the single-row keyboard…" | ✔ |
| 2.13 | Voice search (mic) on the TV | — (Web Speech API absent on Tizen; Samsung voice framework not wired) | ✖ |

## 3. Player

| # | Feature | Proved by | Status |
|---|---|---|---|
| 3.1 | Direct play first; HLS (hls.js / native) only for remux/transcode | c bff › "PlaybackInfo with device profile…direct play URL"; c bff › "transcode path → HLS master"; e2e live › HLS playback | ✔ |
| 3.2 | Trickplay scrubbing | e2e cinema › "…scrub with trickplay…"; u resume › "trickplay tile lookup" | ✔ |
| 3.3 | Skip intro / credits (media segments) | e2e cinema › "…skip intro…"; u resume › "skip button segment detection" | ✔ |
| 3.4 | Chapters, speed, sleep timer, What did they say?, Who's on screen | e2e round2 › "player: quality-path line + Why?, What did they say?, chapters, speed, audio effects, sleep timer, who's on screen" | ✔ |
| 3.5 | Subtitles: WebVTT, PGS on canvas, ASS via libass; image formats burned in only after a warning | e2e round2 › subtitles test; u round3 › PGS decoder tests; c round3 › "no subtitle unless picked…" | ✔ |
| 3.5b | Subtitles in any app language: a "Translated" track per missing language, made window by window from the title's best real text track (Google Translate, or an OpenAI-compatible model via SUB_TRANSLATE_URL/KEY/MODEL; SUB_TRANSLATE=off); real tracks always win | u translated-subs; c translated-subs | ✔ |
| 3.5c | A copy without subtitles in your language: Play starts the search on the subtitle sites by itself and offers the "Found online" track; it fills in once a file is found, and the web player says so when nobody has one | u online-subs; c online-subs | ✔ |
| 3.5d | A title no subtitle site has any for: the server listens and writes them ("English · Automatic"), at the place being watched and a few minutes ahead (after a start or a jump half a minute at a time first, so the next lines are there when they are needed); the first lines say they are made from the sound. The other languages are translated from it, also for a copy with only picture subtitles. Whisper small, 190 MB, fetched once; SUB_SPEECH=off | u speech-subs; c speech-subs; docker.yml "The image hears a real recording" | ✔ |
| 3.5c | Extra audio language (Settings › Language): new titles whose file lacks it get that language from a second copy (Prowlarr → AltMount "Default", never imported by Radarr/Sonarr), lined up by audio cross-correlation (speed + offset, refused unless 5 of 8 probes agree within 40 ms) and played through the HLS audio sidecar; COMPANIONS=off, COMPANION_PER_DAY (20) | u audiosync, companions; c companions | ✔ |
| 3.5d | Versions of a film (extended, director's, final cut ...): one page per film, a small dropdown beside Play only when there is a choice, Play starts the theatrical one unless another copy is clearly better; a version is fetched when Play is pressed on it (Prowlarr → AltMount "Default", listed by Jellyfin in a small hidden library of its own), keeps its own place, carries on from Continue Watching and leaves on the films' clock; not offered to kids profiles; CUTS=off | u film-cuts, anime-both-audio (theatrical first); c film-cuts; e2e film-cuts (remote, mouse, four screen sizes) | ✔ |
| 3.5e | Specials of a show (deleted scenes, webisodes, Christmas episodes): last in the season list, only those in the library or found by one indexer search per show (remembered 14 days); matched to TheTVDB's numbers by name or air day, never by number; webisodes TMDB lists part by part are one special when copies hold the whole series; never the next episode, not in "mark the whole show" or "download all"; fetched when Play is pressed | u specials; c title-specials; e2e specials.live (computer, phone, TV remote) | ✔ |
| 3.6 | Audio track picker | e2e round2 › player test; c round6 › "an explicit choice from the player wins" | ✔ |
| 3.7 | Next-episode card with countdown; autoplay | e2e cinema › "episodes: next-episode card with countdown at the credits" | ✔ |
| 3.8 | "Still watching?" | e2e features › "Still watching? after N autoplayed episodes" | ✔ |
| 3.9 | Resume prompt | e2e live › "play a Ready title… resume-prompt"; u resume › Jellyfin defaults | ✔ |
| 3.10 | Apple player tab strip (Info · InSight · Episodes · Subtitles · Audio) | e2e round4 › "player: Down opens the tab strip…" | ✔ |
| 3.11 | Quality-path line + "Why?" | e2e round2 › player test; u quality › 13 path tests | ✔ |
| 3.12 | Enhance Dialogue / Reduce Loud Sounds (disabled on passthrough with an explanation) | u quality › "audio effects are disabled on passthrough…"; e2e round2 › audio effects | ✔ |
| 3.13 | PiP, AirPlay / Remote Playback | — buttons render (e2e round2 player test); the OS features themselves need a real device | ◐ |
| 3.14 | Progress reporting (start / every 10 s / pause / stop) | c bff › "progress reporting… ticks"; u resume › "progress reports every 10 s"; e2e live › Sessions/Playing | ✔ |
| 3.15 | Your ads: before a film and at planned seams (Settings > Ads per break: 1-3, each skippable, a broken file swapped for a good one), over a live channel's own marked breaks (each ad picked to FIT the time left, so the channel's return cuts nothing; a gap no ad fits holds the last frame with "Back to live in 0:0x"; a break shorter than every ad is left alone) (sports get broadcast-style parts); Settings > Ads > Your ads imports any common video (chunked upload, converted to H.264 + AAC MP4 at -16 LUFS so every screen plays it), previews, renames, removes | u ad-library › burst of WebM / phone MOV / HDR HEVC / fake imports, flaky-network uploads, ranges, renames; e2e ads-stress › broken files, three quick breaks, fit + hold + too-short break, 2 ads per break, the library flow; u ads › fit over every break 5 s-6 min; e2e ads-library.live › real-server import | ✔ |

## 4. Picture and sound quality (rounds 2, 3, 6)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 4.1 | Per-device capabilities → Jellyfin DeviceProfile (Tizen, Apple, Chromium, generic) | u quality › class tests + snapshots; c profile-sdk › SDK enums; c round2 › "DeviceProfile per client class reaches PlaybackInfo" | ✔ |
| 4.2 | Samsung: no DV (DV only with a base layer; profile 5 rejected), HDR10/HDR10+, no TrueHD/DTS, E-AC-3 Atmos passthrough | u quality › Tizen tests; c round2 › Tizen | ✔ |
| 4.3 | One version per title (the best release the profile finds, 4K first); the old Best quality / 4K-server lane and the Default version setting are removed (Dec 2026) | c round2 › "one version per title"; c round3 › H1 | ✔ |
| 4.4 | Send to Shield hands the current position to a Jellyfin session | c round2 › handoff | ✔ |
| 4.5 | **8K: allowed only when the device decodes 8K; capped at the panel otherwise** | u audio › "caps: 8K only when the device reports it…", "DeviceProfile caps Width/Height…" | ✔ |
| 4.6 | **4K version preferred over 8K for a 4K device; an 8K-only title warns and offers the 4K version** | c round6 › "a 4K TV gets the 4K version of the Best lane…"; u audio › "an 8K file on a 4K TV…"; e2e features › "8K-only Best version on a 4K screen…" | ✔ |
| 4.7 | **Best-available audio per device (object > lossless > lossy, language first, never commentary), sent as AudioStreamIndex** | u audio › 14-format × 5-class matrix + selection tests; c round6 › "Samsung TV: …sent explicitly"; e2e features › "the player shows the audio track it chose and why" | ✔ |
| 4.8 | **Formats declared: TrueHD (Atmos), DTS:X / DTS-HD MA / HRA / DTS, E-AC-3 JOC, AC-3, AC-4, FLAC, LPCM, Opus, AAC** | u audio › "direct-play audio list per class…", classification tests | ✔ |
| 4.9 | **Recyclarr profiles (both lanes, both services, optional 8K) from TRaSH trash_ids** | u config › schema validation, trash_id existence, 8K custom format regex | ✔ |
| 4.10 | Jellyfin QSV / tone mapping / tmpfs transcode settings; Seerr regular + 4K + optional 8K mapping | config/jellyfin-server.md, config/seerr.md (documentation) | ✖ real servers |
| 4.11 | Lossless Atmos through the Shield (bitstream) | — | ✖ real Shield + AVR |

## 5. Speed

| # | Feature | Proved by | Status |
|---|---|---|---|
| 5.1 | Smart start (VBR-aware head start, ingest vs client bottleneck, honest choice) | u smartstart › 16 tests incl. properties; e2e round2 › smart start | ✔ |
| 5.2 | Server-side warming through the rclone cache | u round3 › Warmer tests; c round3 › warming tests | ✔ |
| 5.3 | Pre-warming On-demand titles (title open, 600 ms on Play; budget; dedupe) | u prewarm › 3 tests; c round2/round3 › pre-warm tests; e2e round2 › pre-warming | ✔ |
| 5.4 | RAM head store (45 s × peak + 32 MB tail), PlaybackInfo cache, splice | u round5 › head store tests; c round5 › "a 300 ms dwell fills the head + tail…" | ✔ |
| 5.5 | **Fast start path: hls.js preloaded on the Play dwell / press, prebuffer while the NAS measures, no warm-status round trip for local files, BFF upstream calls in parallel, one PlaybackInfo per Play, NVMe-warm detected from rclone's VFS metadata** | c round6 › "one PlaybackInfo per Play… segments in the same round trip"; u round6 › VFS cache tests; scripts/ttff.mjs before → after (BENCHMARKS.md); e2e budgets (bench) | ✔ |
| 5.6 | Start-path simulation incl. 8K and client links | u round5 › simulator tests; u round6 › 8K tests; `npm run sim` → SIMULATION.md | ✔ |
| 5.7 | SWR caches, ETag/304, compression, image resizing + WebP/AVIF + BlurHash | c round2 › ETag / compression / images tests | ✔ |
| 5.8 | Key → focus paint, cold load, title open, typeahead, TTFF budgets | `npm run bench` (BENCHMARKS.md) | ◐ single-run and TTFF budgets met; key-latency median budget missed on desktop 4× in the final (loaded) session — see BENCHMARKS.md |
| 5.9 | Small first upstream range on a cold direct play (2 MB, then the rest; one 206 to the browser) | c round6 › "a cold `bytes=0-` asks Jellyfin for the first range, then the rest…byte-exact"; c round6 › "any other range passes through unchanged" | ✔ |
| 5.10 | Preconnect to a cross-origin BFF on the Play dwell (packaged TV app) | e2e tizen › packaged bundle (preconnect link after the 600 ms dwell) | ✔ |

## 6. Apple TV app look, motion and parity (rounds 2, 4)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 6.1 | Glass left sidebar (Left at first column opens, Right closes, Back opens) | e2e cinema › sidebar test; e2e animations › "sidebar open / close: 260 ms + dim" | ✔ |
| 6.2 | Focus engine: scale 1.10 / 1.08, lift −8 px, shadow, tilt + parallax + sheen, relax, idle wobble | e2e cinema › focus engine test; e2e animations › focus in/out, tilt/sheen on full glass | ✔ |
| 6.3 | Glass-lite degradation (no tilt/parallax/wobble on TVs) | e2e animations › "glass-lite: scale + shadow + sheen only" | ✔ |
| 6.4 | Backdrop crossfade 600 ms, debounced 250 ms | e2e animations › "page backdrop crossfade" | ✔ |
| 6.5 | Hero Ken Burns + muted preview after 3 s (≥ 0.5 s per HIG) | e2e round4 › "hero: a muted preview fades in after 3 s of focus"; e2e animations › hero | ✔ |
| 6.6 | FLIP poster → title (380 ms) and reverse on Back | e2e animations › "FLIP poster → title and back" | ✔ |
| 6.7 | Page push crossfade 220 ms; toasts; player transport show/hide; tab strip; Preparing ring | e2e animations › one test each | ✔ |
| 6.8 | Reduced motion: no movement, opacity only | e2e animations › "prefers-reduced-motion" | ✔ |
| 6.9 | Frame pacing during animations | e2e animations › long-frame budget (worst rAF interval ≤ 200 ms, median of 3 windows where repeatable) per desktop animation; dropped-frame %, TV-mode figures and steady-state hero / row fps reported (BENCHMARKS.md) | ◐ long frames budgeted; dropped % reported only (this sandbox's software compositor drops 50–70 % on an idle page) |
| 6.10 | Visual regression of key states (TV, phone, day theme) | e2e visual › 25 baseline screenshots, pixel-diff threshold | ✔ |
| 6.11 | Up Next queue, Multiview (2 on Samsung after a decoder check, 4 elsewhere), spoiler-free scores | e2e round2 › sports / Multiview tests; u quality › multiview limits | ✔ |
| 6.12 | Phone as remote + handoff, Watch Together (SyncPlay), mark watched | e2e round2 › "phone as remote + handoff, Watch Together…"; c round2 › remote / SyncPlay | ✔ |
| 6.13 | Top Shelf, true face-in-frame InSight | — (tvOS-only / needs a GPU job) | ✖ |
| 6.14 | Focus is never taken back from the user: Back restores the card it was opened from; a page's initial focus yields to a restore and to arrow presses made while it loads; Up from the hero reaches the tab bar mid-scroll | e2e cinema › "D-pad: … Backspace goes back" (restored to Top 10, then Up to the tab bar); e2e animations › FLIP back + reduced motion | ✔ |
| 6.15 | Fast mode (Settings › Appearance, this device only): no motion, live glass, previews or page transitions, smaller banner pictures; every tile, shelf and place stays; the other settings come back when it is turned off | u fast-mode; e2e fast-mode | ✔ |

## 7. Profiles, progress, sharing (round 5)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 7.1 | Profiles = Jellyfin users; PIN; lockout | c bff › login tests; c round3 › lockout; e2e cinema › PIN | ✔ |
| 7.2 | Add / edit / delete profiles (Jellyfin + Seerr), limits, kids limit | c round5 › 6 profile tests; e2e round5 › "add profile (admin)…" | ✔ |
| 7.3 | Invites (one-time code, QR, expiry, max uses) → onboarding | c round5 › invite test; e2e round5 › "invite: …" | ✔ |
| 7.4 | 411 TMDB-poster avatars in 19 series (series headings, search, recents); every profile changes its own picture; the Jellyfin image is the same tile, uploaded once; photo kept on unrelated edits; other devices refresh | u r11-avatars; c r11-avatars, round5 › "upload your own picture…"; e2e r11-avatars, r9-avatar, round5 › picker | ✔ |
| 7.5 | Progress ledger: latest wins, played sticky, write-back on re-import, On-demand resume | u ledger › 16 tests; c round5 › eviction flow; e2e live › eviction flow in a browser | ✔ |
| 7.6 | Keep-while-watching → Maintainerr keep tag | u ledger › protect tests; c round5 › tag sync validated against Arr OpenAPI | ✔ |
| 7.7 | Export / import history; nightly backup | u ledger › backup; c round5 › export / import | ✔ |

## 8. Live TV (round 5)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 8.1 | Guide grid (24 h, half-hour columns, now line, virtualised), favourites | u round5 › guide maths; c round5 › guide; e2e round5 › Live TV test | ✔ |
| 8.2 | Tune, channel up/down, Start over, record / series record, recordings | c round5 › Live TV test; e2e round5 › Live TV test | ✔ |
| 8.3 | Live Multiview; Sportarr event → channel | u round5 › Sportarr linking; e2e round2 › Multiview | ✔ |
| 8.3a | Every sports page names where a game is on ("On Netflix"; no button opens the other app); a game links to one of our channels only when that channel is the network itself | u networks; e2e sports-where-its-on | ✔ |
| 8.3b | Watch replay on a finished game (Sportarr finds and fetches that one game, Jellyfin plays it) | u sports-replay | ✔ |
| 8.3c | Sports recording rules (Sports v2 › Recording): every game of picked teams, every playoff game of picked leagues, off the guide; their recordings leave after the days kept (7 by default), never one made by hand | u sports-autorec, sports-autorec-runner; e2e b21-sports-recording | ◐ not yet run against a real Jellyfin |
| 8.4 | Real HDHomeRun / M3U tuners, DVR on disk | — | ✖ real tuner |

## 9. Security (rounds 3, 5)

| # | Feature | Proved by | Status |
|---|---|---|---|
| 9.1 | Keys server-side; signed short-lived media tokens; session never in URLs | c bff › stream proxy tests; c round3 › session tests | ✔ |
| 9.2 | Cloudflare tunnel: sign-in only behind Access, no video | c round3 › tunnel test | ✔ |
| 9.3 | Admin 2FA (TOTP, replay protection), audit log, per-class rate limits | u round5 › TOTP / rate-limit tests; c round5 › 2FA + audit tests; e2e round5 › 2FA | ✔ |
| 9.4 | Real client IP only from trusted proxies (NPM real_ip fix, BFF side) | u round5 › "CF-Connecting-IP / X-Forwarded-For are believed only from trusted proxies" | ✔ (BFF side; the NPM config itself is on the go-live checklist) |

## 10. Platforms

| # | Feature | Proved by | Status |
|---|---|---|---|
| 10.1 | Phone widths (390 px), touch | e2e cinema › phone test; e2e round5 › phone fit; e2e visual › phone baselines | ✔ |
| 10.2 | PWA (manifest, icons, service worker) | e2e cinema › PWA | ✔ |
| 10.3 | Samsung Tizen package (Chromium 85 compat, file://, LAN BFF) | u compat › 5 tests; e2e tizen › packaged bundle | ✔ (package; a run on a real S95 is on the go-live checklist) |
| 10.4 | Single-file demo incl. sandboxed iframes and blob: URLs | e2e demo, e2e preview | ✔ |
| 10.5 | Downloads for offline: every season and aired episode (fetched to the NAS first when needed), expiry setting (7/14/30 days, 2 or 7 days after first play) with renewal while online, per-device quality, out-of-space pause/resume; browsers via Cache API + service worker, the TV app (Fire TV, Zidoo, Shield) via its own Media3 download cache and native player ("dl:1"; "dlk:1": Original as the file itself, a fresh stream carries on) | e2e zk-download (mock), downloads.live (live-fake: save, offline play, delete); u download-plan, downloads-engine (incl. quota pause/resume, TV-app path), downloads-api, downloads-policy; Kotlin OfflineTest | ◐ browsers proved in CI; TV-app path unit-tested, needs a run on the Fire TV |
| 10.6 | Notifications ("Ready to watch") | e2e features › "a background request that finishes shows a Ready toast"; c c8-arr › "watch → ready → a notification … and an encrypted push"; u c8-webpush | ◐ in-app + Web Push wired (round 8); delivery through a real push service unverified |

## 11. Round 10: sessions, previews, volume, per-episode Get, full flow audit

| # | Feature | Proved by | Status |
|---|---|---|---|
| 11.1 | Sessions survive an update / restart (state DB; Jellyfin token AES-GCM-sealed under the install secret, AAD = session id; ids and play tokens stored only as hashes); idle expiry and revocation (logout, profile delete, password change) persist; play tokens keep streaming | c r10-sessions (7: restart, encryption at rest, logout, password change, profile delete, idle expiry, foreign install secret); e2e r10-session › "a BFF restart mid-browse…", "a restart while a film plays…" | ✔ |
| 11.2 | "Session ended" is never a dead end: silent re-sign-in for profiles without a PIN, an inline PIN / password sheet over the current page otherwise (route kept), "Switch profile" → Who's watching; background requests (progress, notifications, typeahead index) and anything while the film is on screen never open the sheet | e2e r10-session › 4 tests | ✔ |
| 11.3 | GETs ride out a BFF restart (connection refused / 503 retried ≈ 10 s); a chunk of an older build is a real 404 and the app reloads itself once into the new build | e2e r10-session › restart; e2e r10-episodes › "a hashed asset from an older build is a 404" | ◐ the reload-into-new-build path itself is not driven by a test |
| 11.4 | YouTube previews start 3 s early and show only after ≥ 3 s of PLAYING (YouTube's centred play/pause chrome); BUFFERING / PAUSED hide at once, back only after 3 s of continuous play; 1.08 cover scale | e2e r10-preview › "starts 3 s early…" (stubbed IFrame API) | ◐ real YouTube timing needs a browser that can reach YouTube |
| 11.5 | Preview sound (Settings, on by default; a TV keeps its own Autoplay previews and Preview sound, so switching them off elsewhere never silences it): after a user activation (TVs: always), ramped in / out over 400 ms; refused → muted with the toggle kept, one click enables it and is saved; expanded tiles get sound after 2 s of focus, muted when focus moves | e2e r10-preview › 4 sound tests + tile test; e2e round4 › hero | ✔ (stubbed API) |
| 11.6 | Volume sliders (web / desktop): preview (hero + title page, "Preview volume", default 60) and player (transport bar: hover-expand, ↑/↓, wheel, fill, ramped, persisted in localStorage + the profile); phones and TVs: Mute only | e2e r10-volume (2), e2e r10-preview › slider; flow audit (TV / phone: no slider) | ✔ |
| 11.7 | Per-episode Get: an On-demand episode is fetched on its own (never its season or the whole show; a show / season request becomes the one episode you watch next, and the next one is prepared while it plays, Fire TV native player included); progress on that tile | e2e r10-episodes; flow audit (mock + live-fake, web / TV / phone) | ✔ |
| 11.8 | Rows and collection lanes never show a bare header: skeleton cards until a row mounts / a lane loads; an empty lane renders nothing (no ornament) | e2e r10-lanes (2, real scrolling on a Halloween date) | ✔ |
| 11.9 | Expanded-tile preview survives the scroll that D-pad focus causes, and a resting mouse's synthetic pointermove no longer cancels it | e2e r10-preview › tile test; flow audit | ✔ |
| 11.10 | People without a photo get a procedural portrait (search, person page, cast) | flow audit screenshots | ◐ visual only |
| 11.11 | Settings > Stats: movies and shows that can be watched (on the NAS now + on demand, estimated from a stratified random sample of TMDB titles checked against the indexers by English and original title, 100 a day from its own budget slice; the 95 % range is shown until it is within ±10 %), library episodes, and this profile's hours / titles watched; cached, never waits on an indexer | u reach (4), stats-accuracy (7); c zk-search › Settings > Stats; visual check web / TV D-pad / phone | ◐ live estimate fills in over the first days |
| 11.12 | Settings > Can't get: every title a person tried or the Stats sample asked about that has no usable copy, by cause (not listed by our indexers / every good copy taken down on our provider / only low-quality groups), a public Usenet search (binsearch, free, no account) for whether an unlisted title was posted at all, one line on whether another indexer or a second provider would fill the most; re-checked by search + NZB check (nothing grabbed) every 6 h for a tried title's first week then daily, weekly for samples, and at once when an indexer or provider changes, so entries flip to Available now | u cant-get (12); visual check web / phone | ◐ fills in from searches and the Stats sample |

## Coverage

Counted from the tables above (one row = one feature):

| Status | Rows |
|---|---:|
| ✔ tested | 95 |
| ◐ partial | 9 |
| ✖ not testable here | 5 |
| **Total** | **109** |

**Automated coverage: 95 / 109 = 87.2 % fully, 104 / 109 = 95.4 % at least partly** (rounds 1–6 and 10; rounds 7–9 are
traced in TESTING.md). Every ✖ row is on TESTING.md's
go-live checklist.
