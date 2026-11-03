# evsiu Media

Edison's private streaming app for the evsiu homelab. The whole TMDB catalog is the library: titles already on the NAS
show **Ready** and play straight away; everything else shows **On demand**, and pressing Play requests it through Seerr,
shows the real pipeline (searching indexers → release found → grabbed by AltMount and mounted via rclone → added to Jellyfin) and starts playing
when it lands.

- Looks and moves like the **Apple TV app** (tvOS 17.2 → 26): a glass left sidebar with a Services group, full-bleed heroes
  with Ken Burns and a delayed muted preview, vertical posters, Up Next tiles, the tvOS focus engine (scale, lift, shadow,
  3D tilt, layered parallax, specular sheen, idle micro-motion), a backdrop that follows focus, Apple-structured title
  pages, a single-row search keyboard and a floating player transport with Info · InSight · Episodes · Subtitles · Audio.
- **What's popular, really:** every row is merged from what is popular on Netflix, Max, Disney+, Prime Video, Apple TV+,
  Hulu, Paramount+ and Peacock (TMDB watch-provider data via Seerr, powered by JustWatch) and Netflix's official weekly
  Top 10, fused with reciprocal-rank fusion and badged "#3 on Netflix" / "Popular on Max · Hulu".
- 10-foot TV layout at 1920×1080 with D-pad navigation (arrows, Enter = select, Backspace/Escape/Tizen Return = back), down to
  390 px phones with touch.
- Taliesin design tokens (Midnight night theme by default, Day theme), Jost + IBM Plex bundled offline, Liquid Glass sidebar
  and player controls, Coonley-ring "Preparing" progress, the seal for Top 10, came-line rules, a wood-slat sidebar edge,
  availability always shown as mark + word. No Apple logos, SF fonts or glyphs; no streaming-service logos or colours.
- **Profiles for the household and guests** (round 5): add / edit / delete profiles from the app (Jellyfin users +
  Seerr users), one-time invite links with a QR code, 411 TMDB-poster avatars in 19 series (self-service) or an uploaded photo, per-profile
  limits; a **progress ledger** that survives Maintainerr evictions; **Live TV** (antenna + free streaming channels via
  Jellyfin) with a 24-hour guide, DVR and channel zapping; a **RAM head store** that starts RAM-warm titles in
  < 1 s; admin 2FA, an audit log and rate limits.
- Installable PWA (manifest + service worker caching the shell), a Samsung Tizen package, and a single-file demo.

In mock mode (and the single-file demo) the discovery rows are **real titles** from Netflix's official Top 10 for the week
of Oct 4, 2026, with generated Wright-style artwork (never an imitation of the real poster); your "NAS library" (Up Next,
My List, On Your NAS) is fictional placeholder content. Settings → **Connect TMDB** switches the demo to live TMDB data
straight from the browser. In live mode posters, people and titles come from your Jellyfin and TMDB (via Seerr).

## Quick start

```bash
npm install
npm run dev                 # Vite dev server on :5173 (MockSource unless a BFF answers /api/config)
npm test                    # tsc --strict (web, server, tests) + unit + contract tests (vitest)
npm run e2e                 # builds everything (incl. demo + Tizen), then Playwright E2E: mock UI, live wiring, demo, Tizen classic build
npm run lint:compat         # eslint-plugin-compat: no unguarded Web API newer than Chromium 85 (Tizen 6.5)
npm run build               # dist/web (SPA) + server/dist/index.js (BFF)
npm run build:demo          # dist-demo/index.html: one self-contained file, MockSource, no server needed
npm run build:tizen         # dist/tizen: classic (non-module) Samsung TV build (see "Samsung TV (Tizen)")
npm run bundle:report       # gzip size of the initial JS/CSS
npm run bench               # build + Playwright/CDP benchmarks with budgets → bench-results/latest.json + BENCHMARKS.md
MODE=mock node server/dist/index.js     # serve the built app on :8080
```

`scripts/gen-media.sh` regenerates the test reel (ffmpeg): a 60 s clip in H.264/AAC **and** VP9/Opus, the same reel as HLS
(H.264 TS and VP9 fMP4), a Jellyfin-style trickplay sprite and two WebVTT subtitle tracks. Intro (4–16 s) and credits
(52–60 s) are burned into the picture so skip buttons can be checked by eye.

## Architecture

```
            browser / PWA / Samsung TV
   ┌──────────────────────────────────────────┐
   │ React SPA (web/)                          │
   │   pages · player (hls.js) · D-pad nav     │
   │            │ CinemaSource (shared/types)  │
   │     ┌──────┴───────┐                      │
   │ MockSource      LiveSource ──── fetch /api/* ─────┐
   │ (in-browser,                                     │
   │  simulated)                                      ▼
   └──────────────────────────────────────┐  BFF (server/, Fastify)
                                          │   sessions · catalog merge · search · requests
                                          │   image proxy+cache · stream proxy
                                          │      │                    │
                                          │  @jellyfin/sdk         SeerrClient
                                          │      ▼                    ▼
                                          │   Jellyfin 10.11       Seerr API v1 ──► Radarr/Sonarr/Sportarr
                                          │   (library, users,     (TMDB search,        └► Prowlarr → AltMount (Usenet, tier 0)
                                          │    resume, playback)    discovery, requests)    └► qBittorrent (tier 1)
```

- **`shared/`**: the domain model and the one data interface the UI talks to (`CinemaSource`), plus pure, unit-tested logic:
  natural-language search parsing (`search/parse.ts`), typo tolerance (`search/fuzzy.ts`), ranking and grouping
  (`search/rank.ts`), Seerr discover params (`search/discover.ts`), Seerr status → availability (`availability.ts`), home-row
  builders (`rows.ts`), resume and trickplay math (`resume.ts`), parental filtering (`filters.ts`) and the BFF HTTP contract
  (`api.ts`).
- **`web/`**: Vite + React + TypeScript SPA. Routes: `/profiles`, `/`, `/movies`, `/shows`, `/sports`, `/live`, `/mylist`,
  `/search`, `/browse`, `/genre/:id`, `/title/:type/:id`, `/person/:id`, `/play/:id`, `/settings`, `/downloads`,
  `/multiview`, `/remote`, `/collection/:id`.
  Spatial navigation uses `@noriginmedia/norigin-spatial-navigation`. The player (lazy-loaded) uses the native `<video>`
  element and loads `hls.js` only when a stream is HLS and the browser can't play HLS natively.
- **`server/`**: the BFF. It serves the built SPA and `/api/*` and holds every secret (the Jellyfin API key, the Seerr API key
  and each user's Jellyfin token). Media and images reach the browser only through same-origin proxies (`/api/stream/<session>/…`,
  `/api/img?src=…`), so tokens never appear in URLs the browser can see.

### Mock vs live

The SPA picks its source at startup:

| Build / runtime | Source |
|---|---|
| `VITE_SOURCE=mock`, the single-file demo, or `file://` | `MockSource` |
| `VITE_API_BASE=https://…` (Tizen package) | `LiveSource` → that BFF |
| `VITE_SOURCE=live` (the Docker image) | asks `GET /api/config` until it answers (back-off, "Reconnecting to evsiu…" meanwhile); its `mode` decides — never the demo because the BFF was slow or failing |
| default (`auto`, dev / static hosting) | as `live`, except an answer that clearly isn't a BFF (a 404 without JSON, a static host's HTML) → `MockSource` |

**MockSource** runs entirely in the browser. It holds about 44 fictional movies, 15 shows with seasons and episodes, sports
events and a live guide. It simulates latency and the acquisition pipeline: about 19 s for Usenet (request → searching
indexers → release found → grabbed by AltMount and mounted via rclone → added to library → ready) and about 35 s for the torrent-only path (Copper Canyon),
with progress events throughout. Resume points, My List, ratings, recent searches, downloads, notifications and settings are
stored per profile in `localStorage`, and every read and write is wrapped in try/catch. Append `?mockSpeed=6` to any URL to speed
the pipeline up; the e2e tests do this. Profiles are open: there are no PINs or passwords.

**LiveSource** calls the BFF with the same interface. What the BFF does for each one:

| UI | Jellyfin (via `@jellyfin/sdk`) | Seerr |
|---|---|---|
| Profiles / login | `GET /Users` (API key) · `POST /Users/AuthenticateByName` | `GET /user?q=` → Seerr user id, used as `X-Api-User` |
| Up Next (in progress + next episodes + ready My List) | `/UserItems/Resume` · `/Shows/NextUp` · favourites | – |
| Merged discovery rows (Top 10 across services, Netflix charts, trending, new, categories, per-service, service pages) | – | `/watchproviders/movies|tv?watchRegion=` (provider ids by name), `/discover/movies|tv` with `watchProviders`, `watchRegion`, `genre`, `keywords`, `voteCountGte`, dates, kids `certification*`; `/discover/trending`; `/search` to match Netflix's titles — plus Netflix's Tudum TSVs |
| "Because you watched" | – | `/movie/{id}/recommendations` |
| Requested by You | – | `/request?requestedBy=` + `/movie/{id}` / `/tv/{id}` |
| Ready vs On demand | TMDB→Jellyfin index: `/Items?HasTmdbId=true&Fields=ProviderIds` (paged, cached 60 s), fallback name + year search | `mediaInfo.status`, `downloadStatus`, `jellyfinMediaId` |
| Title page | `/Items/{id}`, `/Shows/{id}/Seasons`, `/Shows/{id}/Episodes` | `/movie/{id}`, `/tv/{id}`, `/tv/{id}/season/{n}` |
| Person page | `/Items?PersonIds=` (library people) | `/person/{id}`, `/person/{id}/combined_credits` |
| Search | `/Items?SearchTerm=` | `/search` (movies, TV, people), `/discover/*` for natural-language filters |
| Play | `POST /Items/{id}/PlaybackInfo` with a device profile built from what the browser can decode → direct `/Videos/{id}/stream` or the server's `TranscodingUrl` (HLS); `/MediaSegments/{id}` (skip intro/credits); trickplay tiles | – |
| Progress | `/Sessions/Playing`, `/Sessions/Playing/Progress` (every 10 s and on pause), `/Sessions/Playing/Stopped` | – |
| My List | owned → `POST`/`DELETE /UserFavoriteItems/{id}` | not owned → `POST /watchlist`, `DELETE /watchlist/{tmdbId}?mediaType=` |
| Play on an On-demand title | – | `POST /request` then `GET /movie/{id}` polling (2 s backing off to 10 s) until Jellyfin has it |

Smart search: `parseQuery()` recognises decades ("90s", "1990s", "’80s"), years ("from 2010", "before 2000"), genres and their
synonyms, moods ("feel-good", "dark", "cerebral"), "with <person>", "starring", "directed by <person>", "short"/"long"/"under 90
minutes", "4K", "on my NAS", "on demand", "new", "best", movie/show words, typos in genre words, and bare names of known people.
Results are grouped into Top Results, Movies, TV Shows, Cast & Crew and Categories, and each result is marked Ready or On
demand. When nothing matches, the query is corrected against the vocabulary and searched again. The search page has the
tvOS single-row keyboard across the top (a–z, 0–9, space, delete, mic — mic wherever the Web Speech API exists); phones
use their own keyboard.

## Picture and sound quality

Every play sends what this device can really decode to the BFF, which turns it into a Jellyfin **DeviceProfile** for
PlaybackInfo (`shared/quality/`):

| Client class | Detected by | Direct play | Audio | Transcode target |
|---|---|---|---|---|
| **Samsung S95 (Tizen)** | `window.tizen` / UA | HEVC Main/Main10 (level ≤ 183) 4K, H.264 (level ≤ 51), HDR10, HDR10+, HLG; Dolby Vision **only as its base layer** — the same range list jellyfin-web 10.11 sends for Tizen (DOVIWithHDR10/HDR10Plus/EL/ELHDR10Plus/HLG/SDR, DOVIInvalid), so Jellyfin copies the video and drops the DV layer instead of re-encoding; profile 5 is rejected | E-AC-3 (Atmos) and AC-3 **passthrough**; no TrueHD (not from apps), no DTS (Samsung dropped it) | HLS/TS with **video copied** and audio → E-AC-3 5.1. No bitrate cap from the 100 Mbps Ethernet port: `webapis.network.getActiveConnectionType()` tells Ethernet from Wi-Fi and the port speed only feeds smart start |
| **Safari / Apple** | `WebKitPlaybackTargetAvailabilityEvent` + UA | HEVC, DV (incl. profile 5), HDR10, HLG | E-AC-3 Atmos, AC-3, AAC — **decoded** by Safari (no passthrough flag), so Enhance Dialogue / Reduce Loud Sounds work | fMP4 HLS, E-AC-3 kept, `MinSegments` 2 |
| **Chrome / Edge / Android** | `MediaCapabilities.decodingInfo` + `MediaSource.isTypeSupported` | whatever the probe says (HEVC only with hardware support); never DV | AAC, Opus (+ E-AC-3 only if the browser reports it); no TrueHD/DTS | fMP4 HLS, AAC/Opus |
| **Generic** | fallback | H.264 SDR | AAC stereo/5.1 | H.264/AAC |

The player shows the result in words — *"Direct play · 2160p HEVC HDR10+ · E-AC-3 Atmos passthrough"*, *"Audio converted
(TrueHD Atmos → E-AC-3 5.1) · video copied (Dolby Vision layer dropped)"* — and **Why?** explains each decision. Jellyfin's
`TranscodeReasons` are mapped from the full 27-name enum of Jellyfin 10.11.11 (`contracts/jellyfin-transcode-reasons.json`,
checked by a test), including `SubtitleCodecNotSupported` (a burned-in subtitle forces a video re-encode),
`VideoRangeTypeNotSupported` (copy with the DV layer stripped when the base layer fits, otherwise a tone-mapping re-encode)
and `ContainerBitrateExceedsLimit`. The device profile sets `BreakOnNonKeyFrames` only where jellyfin-web does (Apple and
hls.js/MSE; never for Tizen's native HLS player) and carries `VideoProfile`/`VideoLevel`/`VideoBitDepth` conditions.

**Two versions per title.** *Play now* (default) is the 4K WEB-DL with E-AC-3 Atmos (~15–25 Mbps) from the normal
Radarr/Sonarr. *Best quality* is the 4K remux with lossless TrueHD Atmos / DTS-HD MA, requested through Seerr's **4K server**
(`is4k: true`). The 4K server imports into its own library, so one TMDB id maps to **two Jellyfin items**; the BFF keeps a
list per TMDB id and picks by lane, never by bitrate: Best → Seerr's `jellyfinMediaId4k`, else the item under
`LIBRARY_4K_PATHS`; Play now → `jellyfinMediaId`, else the item outside those paths. Best never falls back to the Play-now
copy (Play on that lane answers "The Best-quality version is not on the NAS yet", and the lane shows Seerr's 4K status). Send to Shield uses the same lane. The title page shows both with format, size
and average/peak bitrate. Choosing Best quality on a device that can't pass lossless audio explains *"Lossless audio needs
a player like a Shield; on this TV you'll get E-AC-3 Atmos"* and offers **Send to Shield** (Jellyfin remote-session
handoff at the current position).

**Server-side pre-buffering ("warming").** Media lives on Usenet behind AltMount (SABnzbd API, import strategy SYMLINK), mounted with rclone (FUSE, `usenet:` WebDAV remote); a cold read is only
as fast as the Usenet ingest (often 20–60 Mbps in the evening). Buffering that in the browser would need gigabytes of RAM
on a TV, so the BFF does it on the NAS instead: it mounts `/mnt/remote` **read-only** (same paths as Jellyfin) and, on
Play, reads the file sequentially from the start position into rclone's VFS cache (`server/src/warm.ts`). At most
`WARM_MAX_JOBS` files warm at once, warming never runs more than 80 % of `VFS_CACHE_MAX_GB` ahead of playback, it follows
the reported position, and it is cancelled on stop. The player's own buffer stays small: hls.js `maxBufferLength` 60 s,
`maxBufferSize` 120 MB, `backBufferLength` 20 s. rclone must keep what was warmed:

```
rclone mount usenet: /mnt/remote --allow-other --vfs-cache-mode full \
  --vfs-cache-max-size 30G --vfs-cache-max-age 3h --vfs-cache-min-free-space 20G \
  --vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M --buffer-size 64M --vfs-read-ahead 256M \
  --dir-cache-time 30s --poll-interval 0
```

**Smart start.** The rate that matters is **R = min(R_ingest, R_client)**: R_ingest is measured from the warming reads
(how fast Usenet is delivering right now), R_client from passive samples of real traffic to this device (artwork bursts and
media ranges through the stream proxy, aborted ranges included; a ≤ 1 s / 4 MB probe only when there is no recent sample;
reset on each play). The first play waits for the measurement ("Checking how fast this file is arriving at the NAS…", usually about a second,
8 s max). The file's demand is real VBR: once the head of the file is in the cache, `ffprobe -read_intervals` reads packet
sizes and bins them in 2 s windows; the needed head start is the worst window, `max_k(cum_k / R − t_k)`, plus 3 %
headroom and 10 s safety. Until the probe has run, the average bitrate × 1.1 is used and the plan is re-evaluated as bins
arrive. The plan also checks that the client buffer (120 MB) can absorb the bursts when the client link is the bottleneck.
Outcomes: **play now**; **prebuffer** with a countdown driven by **bytes actually warmed on the NAS** ("Arriving from Usenet
at 22 Mbps · 640 of 1,900 MB cached on the NAS"), with *Start now anyway*; or, when the wait would be too long or the
client link can't carry the peaks, a **choice**: wait, or *Play at a lower quality* (a Jellyfin transcode capped at 0.7·R).
The app never switches to a transcode on its own. Property tests cover VBR traces, varying R, the finite client buffer
(no underrun, bounded over-buffering) and two regressions: a WEB-DL on 22 Mbps evening ingest and a 65 Mbps remux on a
94 Mbps TV link (TESTING.md). MockSource simulates the warm job, the ingest rate and the probe so the UI runs end to end.

**Subtitles.** Off unless you pick one (`SubtitleStreamIndex = -1`, so Jellyfin never burns in a default track). Text
tracks go out as WebVTT; ASS/SSA keep their styling through `@jellyfin/libass-wasm` (the renderer jellyfin-web uses); PGS
(Blu-ray image subtitles) are fetched raw (`Stream.pgssub`) and drawn on a canvas by a small decoder in `shared/subs/pgs.ts`
(cross-checked pixel for pixel against ffmpeg's decoder in the tests). Formats the browser can't render (DVD/VobSub, …)
are offered as **Burn in** with a warning that the video will be re-encoded; nothing is burned in without that choice.

**Pre-warming.** Opening an On-demand title's page (or resting on Play ≥ 600 ms) quietly requests the *Play now* version,
so it is often Ready by the time you press Play. Scope is deliberately narrow: a film, or for a show **only the season you
are about to watch** (season 1 from the title page; the next episode’s season 90 s into the current episode; Continue
Watching's next episode) — never "all seasons". Budget: per-user rate limit (burst 4, 6/min) plus a **global daily budget**
(`PREWARM_DAILY_BUDGET`, default 20) and a **persistent 48 h dedupe** (`prewarm-ledger.json` in the cache dir, survives
restarts). Pre-warm requests carry Radarr/Sonarr tag ids (`PREWARM_TAG_RADARR` / `PREWARM_TAG_SONARR`) through Seerr's
request body `tags` field — the Seerr server reads it, although its OpenAPI spec doesn't list it (see TESTING.md). Settings →
*Get titles ready while I browse* turns it off.

Eviction is Maintainerr's job. Create a tag `prewarm` in Radarr and Sonarr (Settings → Tags; put the ids in the env) and a
Maintainerr rule group per library (properties as named in Maintainerr's `rules.constants.ts`, checked against its source):

| Application | Property | Operator | Value |
|---|---|---|---|
| Radarr (Sonarr: *[list] Tags (show)*) | [list] Tags | contains | `prewarm` |
| AND Jellyfin | Times viewed | equals | 0 |
| AND Jellyfin | Date added | before | 2 days ago (custom days: 2) |

Action: delete (unmonitor + remove files; for AltMount that only drops the mount entry and its symlink). Run it daily.

Exclude the on-demand library from Jellyfin's heavy scheduled work until a title is actually played, otherwise every
pre-warm reads the whole file through Usenet: in the on-demand library's settings untick **trickplay image extraction**,
**chapter image extraction** and the intro/credits **media segment** providers (or use a separate library that has them
off), and keep *real-time monitoring* off (it doesn't work on FUSE mounts anyway; the BFF triggers a library refresh after
an import instead).

## The Apple TV app look (round 4)

| Piece | What it does |
|---|---|
| Sidebar | Glass panel on the left (tvOS 17.2+): profile + clock, Search, Home, Movies, TV Shows, Sports, Live, My List, a **Services** group (Netflix, Max, Disney+, Prime Video, Apple TV+, Hulu, Paramount+, Peacock as plain text with neutral monogram tiles), Settings at the bottom. Hidden until **Left at the first column** or **Back on a top-level page**; content dims 40 % and shifts 24 px (260 ms). Right / Back closes it and puts focus back where it was. TVs get only the sidebar; desktops ≥ 1280 px keep the top bar plus a sidebar button; phones keep the bottom glass tab bar. `?layout=tv` previews the TV layout in a browser. |
| Hero | ≈ 1920×1000, slow Ken Burns (1.00 → 1.06 over 12 s, alternate), logo art when TMDB has one (else the title in Jost Light), one meta line, Play capsule + "+" circle (glass unfocused, solid ink focused), a "Popular on Max" / "#1 on Netflix" chip, page dots. After 3 s of focus a muted local preview crossfades in (800 ms) — the test reel in the demo; live mode has no preview source wired yet (it would be a local Jellyfin trailer; YouTube embeds are deliberately not used on a TV). Down slides it up with the backdrop at half scroll speed. |
| Rows | Up Next (16:9 tiles, "Resume · 23 min left", progress), Top 10s with giant Jost numerals behind 2:3 posters, vertical posters 220 px wide with 28 px gaps (~7.5 per screen), Jost Medium 32 row titles with "›" See All. Titles only under the focused poster; a service chip and the availability mark in the poster corners. |
| Focus engine (`web/src/nav/focusfx.ts` + `styles/apple.css`) | Focused poster: scale 1.10 (tiles 1.08), lift −8 px, shadow 0 30 50 rgba(0,0,0,.55); ±4° 3D tilt (perspective 800 px) that follows the pointer/touch and, on the D-pad, leans toward the last move and relaxes over 600 ms; layered parallax (artwork ±6 px opposite the tilt, the title/logo layer ±10 px); a specular sheen positioned by the tilt plus a 1 px top-edge highlight; an idle ±0.6° breathing wobble after 1.2 s still. Focus-in 300 ms `cubic-bezier(.2,.8,.2,1)`, focus-out 200 ms, no overshoot. Transform/opacity only. On glass-lite (TVs, low-end) tilt, parallax and wobble drop automatically; scale, shadow and sheen stay. |
| Page backdrop | The focused title's backdrop crossfades in behind the rows (600 ms), blurred 30 px under a Midnight scrim, debounced 250 ms; a 300 px rendition is used. Glass-lite skips the blur filter. |
| Title page | Full-bleed backdrop; bottom-left: logo/title, meta line with small outlined badges (rating, 4K, HDR10+, Dolby Vision, Dolby Atmos, CC, SDH, AD), a wide Play/Resume capsule with progress, "+", ratings; two-line description with **More** (glass sheet); then Episodes (season pills + 16:9 tiles), How to Watch (the Play now / Best quality lanes), Trailers & Extras, Cast & Crew (round headshots), You Might Also Like, **Popular On** (which services rank it), and an Info grid (Released, Studio, Rated, Runtime, Languages, Subtitles, Accessibility, Collection, Genres, where it is on the NAS). |
| Transitions | Page push: 220 ms crossfade + scale .98 → 1. Poster → title: a hand-written FLIP zoom (the poster's rect scales to cover the backdrop, 380 ms) because View Transitions don't exist on Chromium 85; glass-lite falls back to the crossfade. |
| Player | Floating Liquid-Glass transport (title, scrubber with trickplay, time remaining, Skip Intro glass pill). Down from the bottom row (or with the controls hidden) opens a top glass tab strip — **Info · InSight · Episodes · Subtitles · Audio** — each opening its panel below the strip. |

## What's popular: the merged catalog (round 4)

The rows answer "what is actually popular right now on each service" and merge it into one list.

**Sources.** Seerr (already in the stack, proxying TMDB): `/watchproviders/movies|tv?watchRegion=US` gives the provider list,
and each service's ids are **resolved by name** at startup (Netflix + its ad tier, Amazon Prime Video, Disney Plus, Max /
HBO Max, Apple TV Plus — "Apple TV" only as a fallback because that name is also the rental store — Hulu, Paramount Plus /
Paramount+ with Showtime, Peacock Premium); nothing is hardcoded. Per service and category, `/discover/movies|tv` with
`watchProviders` + `watchRegion` + `genre` (+ `keywords` 210024 for Anime) + `sortBy=popularity.desc` + a vote-count floor.
Netflix's official Top 10 comes from its Tudum TSVs (`all-weeks-countries.tsv` for the US chart, `all-weeks-global.tsv` for
the non-English lists); Netflix publishes titles only, so each is matched to TMDB through Seerr's `/search` (same media
type, exact normalized title, most popular match; otherwise left out). JustWatch, FlixPatrol and Reelgood are not scraped.

**Fusion** (`shared/catalog/merge.ts`, pure): score = Σ weight / (60 + rank) over every list a title is on — official chart
1.5, per-service popularity 1.0, trending 0.8 — × 1.15 for releases under 120 days × penalties (vote count under the
floor — movies 300, TV 150, lower for "New" — × 0.55; no poster × 0.3; non-English × 0.6 unless the row is International;
adult never). Deduped by TMDB id, carrying `providers[]` and chart ranks for the badges. Diversity: ≤ 2 titles per
collection in a row, and on a page a title appears in at most two row groups (the Top 10 rows count as one; earlier rows
win). The "Popular on <service>" rows are exempt — a service's most popular titles are exactly the ones the categories
already used, so a capped service row could vanish — but they put titles not shown yet on the page first. Official
charts are shown as published.

**Pages** (`shared/catalog/plan.ts`): Home = Up Next · Top 10 across your services · Top 10 Films / Shows on Netflix
(official, US) · Trending · New This Month · Action & Adventure, Comedy, Drama, Sci-Fi & Fantasy, Thriller, Crime, Horror,
Romance, Animation, Family & Kids, Documentary, Anime, International, Reality · Popular on <service> × 8 · (demo: On Your
NAS) · Because you watched · My List · Requested by You. Movies / TV Shows: the same, filtered by type, two pages deep per
category. Service pages: that service's Top 10 (Netflix: its official chart), New on it, Popular Movies / Shows, its
categories. Kids profiles: `certificationLte` PG / TV-PG (Seerr's range mode), only Animation and Family & Kids.

**Caching** (the BFF's SWR cache): provider lists 24 h, per-service popularity 6 h, trending 1 h, Netflix weekly (refresh
Tuesdays 18:00 UTC, keep the last good week on errors), title matches 30 days. Discovery is shared by all users.

**Attribution** at the foot of every catalog page: "This product uses the TMDB API but is not endorsed or certified by
TMDB", "Streaming availability data by JustWatch", and the Netflix Top 10 source.

### The demo's data: what's real, what's placeholder

| | Without a TMDB key | With Settings → Connect TMDB |
|---|---|---|
| Netflix Top 10 rows, International, categories | **Real** titles and ranks (Netflix's US and global lists, week of Oct 4, 2026, bundled); genres/years hand-assigned only for widely known titles, otherwise blank | Real, matched to TMDB |
| Max, Disney+, Prime Video, Apple TV+, Hulu, Paramount+, Peacock | Not shown — their pages say to connect TMDB (no legitimate bundled source) | Real per-service popularity from TMDB discover (`with_watch_providers`, `watch_region=US`) |
| Artwork | Generated: the title in Jost on a Wright geometric field | Real posters, backdrops, logos, headshots from TMDB |
| Synopsis, cast, trailers | None (the overview says which chart the title is on) | From TMDB (trailers listed; not played) |
| Up Next, My List, On Your NAS, Because you watched, Leaving soon | Fictional placeholder library (plays the test reel) | Same |
| Playing a real title | The mock request pipeline, then the test reel | Same |

The key is kept only in this browser's `localStorage` (guarded; never in the file) and TMDB is called directly (it allows
CORS). Netflix's TSVs have no CORS, so the browser uses the bundled week; the BFF fetches them live.

## Speed

Measured by `npm run bench` (see [BENCHMARKS.md](BENCHMARKS.md) for before → after and the budgets the build must meet):

- **BFF:** `/api/home` is one aggregated call; Seerr/TMDB reads go through a stale-while-revalidate cache (trending 15 min,
  discover 1 h, details 10 min, people 24 h, resume never); responses carry an ETag (304 on repeat) and are Brotli/gzip
  compressed. The image proxy resizes to the next whitelisted width at or above the display width (13 sizes, 96–2560 px), re-encodes to AVIF/WebP by `Accept` (WebP pinned on Tizen),
  caches on disk, serves `Cache-Control: immutable`, and attaches a BlurHash to later JSON for instant placeholders.
- **Rendering:** rows mount within one screen of the viewport (unmounting after 4 s away) with ≥ 6 cards ahead of focus,
  growing at idle time; cards are memoised; focus changes animate only `transform`/`opacity` on per-card compositor
  layers (the ring is a pre-painted pseudo-element); DOM focus for screen readers follows right after the frame;
  the hero stops rotating while you navigate; at most 6 image downloads in flight.
- **Focus engine cost (round 4):** with the TV default (glass-lite: scale, shadow, sheen; no tilt/parallax/wobble) the
  TV-profile key → paint p95 is 48.6 ms, inside the 50 ms budget. With every effect forced on (`?glass=full`) it is
  61.2 ms, and desktop at 4× CPU is 50.2 ms: both over budget, so `npm run bench` currently exits non-zero. This
  sandbox's run-to-run noise is 47–65 ms; a real TV needs measuring before deciding whether full effects ship on TVs.
- **Code splitting:** player (+ hls.js), search, settings and the extras pages are separate chunks, prefetched at idle.
- **Title pages** are prefetched after 300 ms of focus on a card.
- **Search:** an in-memory prefix index (library + people + recent results, 1-typo tolerance) answers each keystroke in
  the same frame; the full search follows after 150 ms and is cached.
- **Glass lite:** live `backdrop-filter` blur is replaced by a denser translucent fill on Tizen, low-end devices, or when
  the measured frame time is over 20 ms (Settings → Glass effects).
- **Player:** direct play first. Jellyfin's HLS is a single rendition, so there is no ABR ladder to tune: hls.js just keeps
  a 60 s / 120 MB forward buffer (the long buffering happens on the NAS, above); the BFF asks Jellyfin for 3 s segments.
- **Typeahead at scale:** `LocalIndex.add` is O(1) per entry; the bench measures a 5,000-title library too.

## Apple TV app parity

| Feature | Where |
|---|---|
| Up Next queue (in progress → next episodes → requested-and-ready → ready My List) | first home row |
| "What did they say?" — back 10 s with subtitles for 15 s | player button |
| Enhance Dialogue / Reduce Loud Sounds (Web Audio; disabled with an explanation on passthrough, where the soundbar decodes) | player → Sound |
| Sleep timer: end of episode, 15, 30, 60 min | player → moon |
| Who's on screen (episode cast + current chapter) | player → people |
| Chapters list, playback speed, PiP, AirPlay (Safari) / Remote Playback | player |
| Send to another device; phone as a remote | player → Send to; Settings → Remote (`/remote`) |
| Watch Together (Jellyfin SyncPlay: pause/play/seek in sync) | player → share icon |
| Multiview: 4 tiles elsewhere; on Samsung one decoded tile plus stills refreshed every 10 s, upgraded to two decoded tiles only after a runtime check proves the TV can decode two streams at once; audio follows the selected tile | Sports → Multiview |
| Spoiler-free scores (on by default) | Sports, Settings |
| Mark watched, Collections pages | title page |

Not reproducible on the web: Top Shelf (tvOS-only), true face-in-frame InSight (needs a GPU job on the NAS), Siri/voice on
Tizen.

## Round 5: profiles, progress, Live TV, instant starts

### Continue Watching per profile — the progress ledger

Jellyfin keeps each user's position, played flag and favourites per **item id**. When Maintainerr evicts an on-demand
title and someone requests it again, Jellyfin imports it under a **new** id and that state is gone. The BFF therefore
keeps its own ledger (SQLite, `STATE_DIR`, nightly `VACUUM INTO` backup to `STATE_BACKUP_DIR` + optional
`STATE_BACKUP_CMD`) keyed by **profile + stable ids** (`movie:tmdb:603`, `ep:tmdb:1399:s2e4`, with a TVDB alias):

- written from every progress report (every 10 s and on stop) and imported from Jellyfin's UserData at sign-in;
- conflict rule: the latest timestamp wins, "played" is sticky (only an explicit, newer "mark unwatched" clears it),
  finishing (> 90 %) resets the position;
- when the title reappears under a new item id, the BFF writes the position / played state back into Jellyfin
  (`POST /UserItems/{id}/UserData?userId=`), so Swiftfin, Infuse and the Jellyfin apps resume at the same place;
- Continue Watching / Up Next include titles that are **not on the NAS** right now: "Resume · S2 · E4 · 31 min left ·
  On demand" — pressing Play requests it and resumes at the ledger's position;
- export / import per profile (Settings → History, JSON `evsiu-ledger` v1); deleting a profile downloads its history.

Nothing has to be "uploaded and offloaded" per episode: on-demand files live on Usenet (AltMount symlinks into the rclone mount), the ledger
is a few KB per profile, and [MAINTAINERR.md](MAINTAINERR.md) explains the keep-while-watching rule the ledger feeds
(any profile active in the last 30 days, or mid-way and idle < 60 days, plus the next 2 episodes; tagged
`evsiu-keep` in Radarr/Sonarr; `GET /api/admin/protected`).

### Profiles, invites and avatars

- **Who's watching** has *Add profile* (admin PIN, then 2FA if enrolled), *Manage profiles* and *I have an invite code*.
- **Add / edit**: name (D-pad keyboard on the TV, text field elsewhere), picture, kids rating limit, screens at once,
  bitrate away from home, Seerr movie / season quotas. Creates the Jellyfin user (policy: libraries, Live TV, rating
  limit, sessions, remote bitrate) and imports it into Seerr. Delete exports the profile's history first.
- **Invites** (Settings → Sharing): code + link + QR, valid 1/3/7 days, 1/3/5 uses, optional kids limit. The guest opens
  `/invite/CODE` on any device — no profile needed — picks a name and a picture, and lands on Home.
- **Avatars** (round 20): 411 avatars in 19 series (Pixar, Marvel, Star Wars, Studio Ghibli …), organised like a streaming
  app's profile picker. Only ids live in the repo (`shared/avatar-catalog.json`: slug, series, TMDB id, gradient); the
  poster art is looked up from TMDB once and its path cached in the state DB (`kv_cache`, `server/src/avatarart.ts`), then
  served by the signed image proxy at `/api/avatar-art/:kind/:id` — no art files are stored. **Character portraits** (optional): `scripts/build-character-avatars.py` takes each title's textless TMDB art, cuts the subject out (rembg u2net), finds the head (OpenCV), and flattens it on the entry's single-tone colour into a ~15 KB WebP at `<cache>/avatars/<id>.webp`; the server serves that first and falls back to the poster, so entries it can't cut cleanly are simply skipped. It writes `contact.jpg` + `report.json` to eyeball. Verify the ids with
  `docker exec evsiu-cinema node scripts/verify-avatars.mjs`. **Every profile changes its own picture** in Settings →
  Profile → Change picture (`PATCH /api/profiles/me`: name and picture only); the admin also from Manage profiles. The
  BFF renders the same tile to PNG and uploads it once as the Jellyfin user image, so Jellyfin's own apps match; a
  Jellyfin failure comes back as a warning. Or upload a photo: cropped in the browser, re-encoded by the BFF, stored as
  the Jellyfin user image. Other devices signed in to the profile pick up a change within a minute (`GET /api/me`,
  polled with notifications). Older avatar ids (Fluent emoji, art-glass motifs) fall back to a stable default.

### Live TV

- **iptv-org channels** (`IPTV_ORG=on`, `server/src/iptvorg.ts`): the open iptv-org channel + stream database becomes one curated M3U (closed / adult channels dropped, best stream per channel, streams needing a custom user-agent or referrer skipped, every playlist probed — about 80 % answer — refreshed daily) that Cinema registers in Jellyfin as an M3U tuner at `/iptv/playlist.m3u` (key-guarded, reachable over the Docker network). Filter with `IPTV_COUNTRIES`, `IPTV_LANGUAGES`, `IPTV_EXCLUDE`, `IPTV_MAX`; add a guide with `IPTV_EPG_URL` (an XMLTV, e.g. your own `ghcr.io/iptv-org/epg` container; channels carry `tvg-id`). Kids profiles see no iptv-org channels until a guide marks them kids. `/healthz` reports `iptv.channels`. Round 23: the Free-TV/IPTV playlist is merged in (deduped by name, country-filtered), major news/sports channels (CNN, ESPN, Fox News, CNBC, NFL/MLB/NBA networks…) are never cut by `IPTV_MAX`, and the guide is filled from epgshare01 XMLTV (`IPTV_EPG*`). CNN/ESPN are cable channels: they appear only if a public stream is listed and reachable.

A source-agnostic layer over **Jellyfin Live TV**: whatever tuners Jellyfin has — an **HDHomeRun** on an antenna
(ATSC 1.0 locals: the big-4 networks' ATSC 3.0 feeds in Phoenix are encrypted, so the 1.0 signals are the ones that
work) and **M3U** playlists of free ad-supported channels (e.g. a self-hosted FastChannels container) with an XMLTV
or Schedules Direct guide. Channels show an antenna or streaming mark.

- **Guide**: 24 hours in half-hour columns, a now line, virtualized rows and programmes (only what is on screen is
  rendered), D-pad by programme, favourites filter; programme sheet with Watch, Start over (when a recording exists),
  Record, Record series, Cancel, Favourite. Guide data is fetched with `POST /LiveTv/Programs`.
- **Player**: channel banner with now / next and progress, Channel up / down (Tizen ChannelUp/ChannelDown, PageUp /
  PageDown, + / −), Start over, Record. Live streams are closed on stop (`POST /LiveStreams/Close`) so tuners are freed.
- **DVR**: recordings and series recordings through Jellyfin timers (defaults from `GET /LiveTv/Timers/Defaults`);
  Recordings tab with what's recording now, recorded, and scheduled.
- **Multiview** of live channels (same decoder rules as sports: one decoded tile + stills on Tizen until the
  two-decoder check passes). **Sports**: a Sportarr event links to the channel airing it ("Airs on 12.1 · Canyon 12", "● Live on …") and
  tunes it when live; Sportarr itself is for replays — it doesn't record live TV.
- Mock mode has a generic lineup (12 antenna sub-channels, 16 free streaming channels), a generated 24-hour EPG and the
  test reel as the live stream.

### Instant starts with the 96 GB box

The BFF keeps a **RAM head store** (tmpfs): the first ≈ 45 s at peak bitrate + the last 32 MB of everything in every
profile's Up Next, next episodes, the top of My List, the home heroes and any title focused for 300 ms, and caches
Jellyfin's PlaybackInfo. The stream proxy serves those ranges from RAM. The start-path simulation
([SIMULATION.md](SIMULATION.md), `npm run sim`) puts RAM-warm time-to-first-frame at **0.2–0.6 s p95 for every class
up to the 4K IMAX remux**; cold WEB-DL starts take ~1.5 s p95 on the median line. Memory layout, compose / Proxmox
snippets and the transcode tmpfs: [RAM-CACHE.md](RAM-CACHE.md).

### Security

Admin two-factor (TOTP), an audit log, per-profile rate limits and limits, the real client IP behind NPM, and the
traffic paths (LAN, Tailscale, Cloudflare Access, Mullvad only for torrents, Usenet over TLS, optional Usenet backend through
Gluetun): [SECURITY.md](SECURITY.md).

## Round 6: 8K, the best audio end to end, the fastest start, everything validated

- **8K, honestly**: a device gets 8K (≤ 7680×4320) only when it decodes it (Samsung 8K panel / MediaCapabilities);
  everything else is capped at its panel. When a title has both, a 4K screen gets the 4K version; an 8K-only file on a
  4K screen is never transcoded silently — the quality line says "8K file on a 4K screen — the NAS is scaling it down"
  and offers **Play the 4K version**. Radarr/Sonarr have no 8K tier, so 8K is an optional custom-format profile.
- **Best audio per device** (`shared/quality/audio.ts`): language first, then object audio (TrueHD Atmos > DTS:X > DD+
  Atmos), then lossless (DTS-HD MA ≈ TrueHD ≈ FLAC ≈ LPCM, 7.1 before 5.1), then lossy — only among what the device
  plays as is; commentary never picked; the BFF sends the choice as `AudioStreamIndex`. On the S95 that means the DD+
  Atmos / AC-3 track when the file has one (Samsung has no TrueHD/DTS), on the Shield TrueHD Atmos bitstreamed.
- **Server config, delivered**: [`config/recyclarr.yml`](config/recyclarr.yml) (Radarr + Sonarr, Play now WEB-2160p
  and Best Remux-2160p from TRaSH trash_ids, TRaSH audio scores, HDR10+ boost, no DV without an HDR10 base, optional
  8K) — validated against Recyclarr's JSON schema; [`config/jellyfin-server.md`](config/jellyfin-server.md) (QSV on the
  i5-1235U, low-power encoders, tone mapping, tmpfs transcode path, throttling, segment deletion, Live TV
  deinterlacing); [`config/seerr.md`](config/seerr.md) (regular + 4K servers, optional 8K).
- **Faster starts** (measured before → after in BENCHMARKS.md): hls.js preloaded on the 600 ms Play dwell, the BFF's
  upstream calls in parallel (one PlaybackInfo per Play), NVMe-warm heads detected from rclone's VFS metadata, the
  `<video>` element opening the stream while the NAS measures, a cold play's first upstream range small (2 MB) then
  the rest, and a preconnect to the BFF on the dwell when it is on another origin (the packaged TV app). RAM-cache layout and AVPlay notes: [RAM-CACHE.md](RAM-CACHE.md).
- **Simulation** now includes 8K WEB (~62 Mbps) and 8K remux (~128 Mbps) on both lines over gigabit, Wi-Fi 6 and the
  TV's 100 Mb port ([SIMULATION.md](SIMULATION.md)): 8K WEB fits everywhere on the median line; the 8K remux needs more
  than the TV's Ethernet and hours of pre-warm on the evening line — and an 8K display.
- **Validation**: [FEATURES.md](FEATURES.md) traces every promised feature to the tests that prove it; animation and
  transition tests (durations, easings, end states, reduced motion, frame pacing) and 25 visual-regression baselines.
- **Key path and motion**: the round-5 key-latency "regression" was measured properly (7 interleaved runs, round-3
  release as control): no round-5 feature moved it; most of it was the machine. A trace still found one full layout per
  D-pad press (the focus shadow / caption appearing by opacity 0 → 1 creates a stacking context in Chromium) — now
  isolated — and the hero's parallax / per-key work while off screen. Ken Burns is off on glass-lite (TVs: hero 30 → 60
  fps in the sandbox) and pauses off screen. Focus is no longer taken back from the user: Back restores the card, a
  page's initial focus yields to that and to early presses, and Up from the hero reaches the tab bar mid-scroll.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `MODE` | `mock` | `mock` (demo catalog in the browser) or `live` |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | listen address |
| `JELLYFIN_URL` | `http://jellyfin:8096` | Jellyfin base URL as seen from the container |
| `JELLYFIN_API_KEY` | – | **recommended**: lists all users and builds the TMDB index. Users still sign in with their own password or PIN |
| `JELLYFIN_USER` / `JELLYFIN_PASSWORD` | – | fallback when there is no API key (only public users are listed) |
| `SEERR_URL` / `SEERR_API_KEY` | – | Seerr base URL and API key (Settings → General) |
| `SEERR_USER_MAP` | – | `Edison:1,Kids:3` when Seerr usernames differ from Jellyfin |
| `KIDS_MAX_CERT` | `PG` | certification cap applied to profiles that have a Jellyfin parental limit (or are named Kids) |
| `CORS_ORIGINS` | – | e.g. `null` for the packaged Tizen app (file:// origin) |
| `TMDB_IMAGE_BASE` | `https://image.tmdb.org/t/p` | image CDN the BFF proxies and caches |
| `CACHE_DIR` | `/tmp/evsiu-cinema-cache` (`/cache` in Docker) | image cache, URL-signing secret, pre-warm ledger |
| `WEB_DIR` | `dist/web` | built SPA |
| `WARM_ROOTS` | `/mnt/remote` | read-only rclone mount(s) the BFF may warm; paths outside are refused (realpath-checked) |
| `WARM_PATH_MAP` | – | `jellyfinPath=bffPath,…` when Jellyfin sees the mount under another path |
| `WARM_MAX_JOBS` / `WARM_CHUNK_MB` | `2` / `8` | concurrent warm jobs; sequential read size |
| `VFS_CACHE_MAX_GB` | `200` | rclone `--vfs-cache-max-size`; warming stays ≤ 80 % of it ahead of playback |
| `FFPROBE` | `ffprobe` | binary for VBR packet sizes (`off` = use average × margin only) |
| `LIBRARY_4K_PATHS` | – | library roots of Seerr's 4K server (Best quality items) |
| `PREWARM_DAILY_BUDGET` | `20` | background requests per day, all users |
| `PREWARM_TAG_RADARR` / `PREWARM_TAG_SONARR` | – | tag ids added to pre-warm requests (for the Maintainerr rule) |
| `TUNNEL_STREAMING` | `block` | `allow` to permit video through the Cloudflare tunnel (not recommended) |
| `REQUIRE_ACCESS_ON_TUNNEL` | `true` | profiles/sign-in via the tunnel only with a Cloudflare Access identity |
| `TUNNEL_HOSTS` | – | extra hostnames that count as "via the tunnel" (`cf-ray`/`cf-connecting-ip` are detected anyway) |
| `SESSION_IDLE_DAYS` | `30` | sessions expire after this much inactivity |
| `URL_SIGNING_SECRET` | generated into `CACHE_DIR/.url-secret` | HMAC key for signed image URLs |
| `IMAGE_CACHE_MAX_MB` | `2048` | image disk cache cap (LRU eviction) |
| `CATALOG_REGION` | `US` | watch region for provider lists, discover and certifications |
| `NETFLIX_TOP10` | `on` (`off` under `NODE_ENV=test`) | fetch Netflix's official Top 10 TSVs |
| `NETFLIX_TOP10_URL` / `NETFLIX_TOP10_GLOBAL_URL` | Netflix's Tudum URLs | override (tests point these at a fake) |
| `STATE_DIR` / `STATE_FILE` | `CACHE_DIR` / `evsiu-state.db` | SQLite state: progress ledger, profile settings, invites, audit log, 2FA (Node ≥ 22.13 `node:sqlite`) |
| `STATE_BACKUP_DIR` / `STATE_BACKUP_AT` / `STATE_BACKUP_KEEP` | `STATE_DIR/backups` / `03:30` / `14` | nightly backup (`VACUUM INTO`) |
| `STATE_BACKUP_CMD` | – | shell command run after each nightly backup, with `$EVSIU_BACKUP` = the file (e.g. copy to tank) |
| `PUBLIC_URL` / `SERVER_NAME` | – / `evsiu` | invite links and QR codes; the name on the onboarding screen |
| `TRUSTED_PROXIES` | `127.0.0.0/8,::1/128,172.16.0.0/12` | only these peers may set `CF-Connecting-IP` / `X-Forwarded-For` |
| `LAN_CIDRS` | `192.168.0.0/16,10.0.0.0/8` | "at home" for the per-profile remote bitrate cap (Tailscale counts as away) |
| `REQUIRE_ADMIN_2FA` | `false` | `true`: the admin must enrol TOTP before any admin action |
| `DEFAULT_MAX_STREAMS` / `DEFAULT_REMOTE_MBPS` | `2` / `8` | defaults for new profiles |
| `DEFAULT_MOVIE_QUOTA` / `DEFAULT_TV_QUOTA` / `DEFAULT_QUOTA_DAYS` | – / – / `7` | Seerr request quotas for new profiles |
| `RADARR_URL` / `RADARR_API_KEY` / `SONARR_URL` / `SONARR_API_KEY` | – | keep-while-watching tag sync (MAINTAINERR.md) |
| `KEEP_TAG` / `KEEP_TAG_EVERY_MIN` | `evsiu-keep` / `60` | the tag and how often it is synced |
| *(pipeline)* | – | the whole request-to-playable flow and every variable that changes it (indexer budget, keeper, mount guard, prober, prestart): [docs/pipeline.md](docs/pipeline.md) |
| `HEALER` / `HEAL_INTERVAL_MIN` / `HEAL_RECENT_DAYS` | `on` / `30` / `14` | library healer (server/src/healer.ts): finds files Usenet took down, blocklists the release, deletes the file, searches again; `dry` only reports |
| `ALTMOUNT_URL` / `ALTMOUNT_API_KEY` | – | AltMount's HTTP port and API key. Enables the degraded-file guard: files AltMount imported with missing Usenet segments (`damage_policy: tolerant` zero-fills them, every read succeeds, the stream is corrupt) are healed like dead ones. Unset = disabled |
| `HEAL_DEGRADED` | `on` | `dry`: only report degraded files (audit `heal.degraded.dry`), `off`: ignore. Healed ones are audited as `heal.file` with `reason: "degraded:<n> missing"` and `degraded: true` |
| `ALTMOUNT_DEGRADED_STATUSES` / `ALTMOUNT_DEGRADED_MIN_MISSING` | `degraded` / `1` | AltMount health statuses that mean "imported with holes"; ignore files with fewer known missing segments |
| `BLOCKLIST_RETRY` / `BLOCKLIST_RETRY_EVERY_MIN` | `on` / `10` | retry-before-blocklist (server/src/blocklist-audit.ts). AltMount v0.3.2 marks a release broken on any STAT error or timeout ("fast-fail segment check failed"), and the arr then blocklists a good release for good. Every N minutes (and when a title is found with no release) each arr's blocklist is read; a release whose failure message looks transient is un-blocklisted ONCE and the existing re-search runs. `dry` only audits (`blocklist.retry`, outcome `dry`), `off` ignores |
| `BLOCKLIST_RETRY_COOLDOWN_MIN` / `BLOCKLIST_RETRY_MAX` / `BLOCKLIST_RETRY_PER_SWEEP` | `5` / `1` / `5` | minutes since the failure before it is retried / un-blocklists allowed per release (key = indexer + release title, kept in the state DB; the second failure stays blocklisted for good) / un-blocklists per sweep. Only for episodes / movies that are still wanted (monitored, no file) |
| `BLOCKLIST_RETRY_MAX_AGE_H` / `BLOCKLIST_RETRY_PAGES` | `48` / `5` | only failures younger than this are considered / blocklist pages (100 rows) read per arr |
| `BLOCKLIST_RETRY_MATCH` / `BLOCKLIST_RETRY_NEVER_MATCH` | built in | regexes (case-insensitive) for a transient message (`fast-fail`, `segment check`, `validation`, `timeout`, …) and for messages that are never retried (`Manually marked as failed` = the healer's confirmed hard error, missing articles, DMCA, password, executable, sample, …). With `NNTP_HOST` set the NNTP prober verifies the articles instead (next rows; policy in [docs/blocklist-policy.md](docs/blocklist-policy.md)) |
| `NNTP_HOST` / `NNTP_PORT` / `NNTP_USER` / `NNTP_PASS` | unset / `563` / – / – | the Usenet provider the blocklist prober asks (NNTP over TLS, STAT/BODY). Point it at AltMount's primary provider. Unset = no prober. The credentials are never logged. `NNTP_TLS=off` = plain TCP (tests / a local relay only) |
| `NNTP_PROBE_CONNS` / `NNTP_CMD_TIMEOUT_SEC` / `NNTP_RETRIES` / `NNTP_PROBE_MAX_SEC` | `6` / `20` / `3` / `180` | hard cap on probe connections (never starves AltMount's pool; max 32) / per-command timeout / retries of transient errors (502 greeting, reset, timeout — never counted as missing) / wall-clock cap for one release's STAT pass. `NNTP_PROBE_BODY=off` skips the BODY samples |
| `BLOCKLIST_VERIFY_PER_SWEEP` / `BLOCKLIST_DEAD_TTL_DAYS` / `BLOCKLIST_UNKNOWN_BACKOFF_MIN` / `BLOCKLIST_MAX_ALIVE_UNBLOCKS` / `BLOCKLIST_VERIFY_MANUAL` | `6` / `7` / `30` / `3` / `off` | prober path: releases verified per sweep / a verified-dead release is not probed again for this long / first back-off after an inconclusive probe (doubles, max 6 h) / alive-and-un-blocklisted this often in 24 h and still failing = left for a human / also verify manual failures that have no healer note |
| `BLOCKLIST_DEAD_FRAC` / `BLOCKLIST_DEAD_RUN` / `BLOCKLIST_GAP_NEEDS_PAR2` | `0.01` / `4` / `on` | a release is `dead` when ≥ this share of its main-file segments is missing / this many consecutive segments are missing / any gap exists and the NZB has no par2. Otherwise `alive` (or `unknown` while anything is unanswered) |
| `BLOCKLIST_REQUIRE_DIRECT_MEDIA` | `on` | the blocklist prober calls a release `alive` only if its NZB holds a plain video file; RAR-packed / obfuscated ones are `unknown` because AltMount v0.3.2 cannot import them |
| `VERIFY_MODE` | `dry` | post-import verification gate (server/src/verify.ts): `off`, `dry` (records and audits `verify.fail.dry` / `verify.malware-suspect.dry`; hides and heals nothing), `on` (heals failed files with reason `verify:<why>` and hides flagged / unverified-after-grace files from the UI). Checks, cheapest first: extension whitelist (`mkv mp4 m4v mov webm avi ts m2ts`; anything else, or an exe / script / archive / double extension, is malware-suspect: deleted, blocklisted, audited), container signature of the first bytes (a PE / ELF / zip / rar / script / text head under a video name is malware-suspect), ffprobe (video stream, known codec, resolution, size vs bitrate, runtime vs the arr's), then sampled decode windows (`ffmpeg -v error -xerror`, start / middle / near the end) that catch zero-filled holes. A failing window is run again before the verdict; a timeout is inconclusive, never a failure |
| `PROVEN` / `PROVEN_DEMOTE` / `PROVEN_REVERIFY` | `on` / `on` / `on` | proven sources (server/src/proven.ts, [docs/proven-sources.md](docs/proven-sources.md)): files that verify passed or that played fault-free for `PROVEN_PLAYED_SEC` (300 s) are remembered; rewatch gets head-store priority (`HEAD_PROVEN_BOOST` 1.5) and Ready without the finding-a-source flow; repeated file faults in `PROVEN_FAULT_SESSIONS` (2) fresh sessions demote a source only after the NNTP prober says dead or a decode check fails twice (`PROVEN_DEMOTE=dry` audits only); a light re-verify checks one proven file per tick, at most `PROVEN_REVERIFY_PER_DAY` (8), never while someone streams |
| `VERIFY_INTERVAL_MIN` / `VERIFY_RECENT_DAYS` / `VERIFY_MIN_AGE_SEC` | `5` / `7` / `30` | sweep period (each sweep lists the arrs' files, like the healer) / only imports newer than this are verified / a fresh import is left alone this long |
| `VERIFY_MAX_PER_SWEEP` / `VERIFY_MAX_HEALS_PER_SWEEP` / `VERIFY_CONCURRENCY` | `4` / `3` / `1` | files checked per sweep, newest import first / files healed per sweep / parallel checks (1-2). A sweep where 85 % of at least 5 fail is treated as an outage and heals nobody |
| `VERIFY_GRACE_MIN` | `15` | availability truth (mode `on`): a title is available when its file exists and the verdict is pass, or it is not verified yet and the file is younger than this, and it is not flagged. Files imported before the first sweep stay allowed while unverified |
| `VERIFY_WINDOWS` / `VERIFY_WINDOW_SEC` / `VERIFY_WINDOW_TIMEOUT_SEC` / `VERIFY_PROBE_TIMEOUT_SEC` | `3` / `6` / `60` / `30` | decode windows per file / seconds decoded per window / hard timeout per window / ffprobe timeout. Measured cost: ffprobe about instant, a window a fraction of a second warm and up to tens of seconds from the cold Usenet mount; the whole file is never decoded (22.7 min / 335 MB took 268 s cold) |
| `VERIFY_RUNTIME_TOLERANCE` / `VERIFY_TV_TOLERANCE` / `VERIFY_MIN_KBPS` | `0.1` / `0.35` / `150` | allowed deviation of the file's duration from the arr's runtime (movies / episodes: Sonarr's runtime is nominal) / average bitrate under which a file is a stub or sample |
| `VERIFY_INCONCLUSIVE_LIMIT` / `VERIFY_NICE` | `3` / `on` | tries (3 minutes apart) before a file whose checks only time out passes with a warning (fail open: the healer still reads it) / run ffprobe and ffmpeg under `nice -n 19`. `FFMPEG` / `FFPROBE` name the binaries |
| `GET /api/admin/pipeline` | – | admin only: the request-to-ready timer plus `imports` (24 h: ok / failed / fast-fail rate / median and p90 grab-to-ready from the arrs' history), `blocklist` (retries, probed-dead, dry) and `verify` (mode, pass / fail / malware / inconclusive, recent failures, last sweep) |
| `ALTMOUNT_API_AUTH` / `ALTMOUNT_PATH_MAP` / `ALTMOUNT_TIMEOUT_SEC` | `header` / – / `15` | `header` sends `X-API-Key` + `Authorization: Bearer`, `query` sends `?apikey=`; `from=to` prefix map from AltMount's paths to the arr's |
| `HEADSTORE` | on | `off` disables the RAM head store |
| `HEADSTORE_DIR` / `HEADSTORE_GB` | `/dev/shm/evsiu-heads` / `24` | the tmpfs and its budget (RAM-CACHE.md) |
| `HEADSTORE_HEAD_SEC` / `HEADSTORE_TAIL_MB` | `45` / `32` | head length at peak bitrate; tail size |
| `LINE_MBPS` / `USENET_CONNECTIONS` | `223` / `20` | the start-path model's prior for the Usenet ingest rate |
| `RCLONE_VFS_META_DIR` / `RCLONE_MOUNT_ROOT` | – / first `WARM_ROOTS` entry | rclone's `vfsMeta/<remote>` dir (read-only) and the mount it mirrors: NVMe-warm heads start without the ingest measurement |
| `FIRST_RANGE_MB` | `2` | a cold direct play's opening `bytes=0-` is asked of Jellyfin as this much first, then the rest (one 206 to the browser); `0` = off |

## Deploy (TrueNAS / Docker, behind Nginx Proxy Manager)

1. Build the image on the NAS (or in CI): `docker build -t evsiu-cinema:latest .` The image is a single Node 22 Alpine image
   (SPA + BFF, about 34 MB of production dependencies) that runs as a non-root user and includes a `/healthz` healthcheck.
2. Create an API key in Jellyfin (Dashboard → API Keys → "evsiu-cinema") and copy Seerr's API key into a `.env` file next to
   `compose.example.yml`:
   ```
   JELLYFIN_API_KEY=…
   SEERR_API_KEY=…
   ```
3. Merge `compose.example.yml` into the stack that shares a Docker network with NPM, Jellyfin and Seerr. Use service names, not
   IPs, so an ISP or router change needs no edits. PUID/PGID 568, and `/mnt/tank/appdata/evsiu-cinema/cache` holds artwork.
4. NPM: add a proxy host `media.evsiu.com` → `http://evsiu-cinema:8080` with Websockets off, Block Common Exploits on and SSL
   on. In the **Advanced** tab, stop nginx from buffering video:
   ```nginx
   location /api/stream/ {
     proxy_pass http://evsiu-cinema:8080;
     proxy_buffering off;
     proxy_request_buffering off;
     proxy_read_timeout 3600s;
     proxy_set_header Range $http_range;
     proxy_set_header If-Range $http_if_range;
   }
   ```
5. Cloudflare Tunnel stays pointed at NPM (no direct tunnel route; see the lessons from scrutiny.evsiu.com). Streaming large
   files through Cloudflare's free tunnel conflicts with its media terms, and it would push 4K over the home upload, so the
   BFF **refuses `/api/play` and the stream proxy for requests that came through the tunnel** (`cf-ray` /
   `cf-connecting-ip`), and the UI says so. At home use the LAN; away from home use Tailscale.
   If the tunnel route stays for browsing, put a **Cloudflare Access** application (one-time PIN or Google) in front of
   `media.evsiu.com`: with `REQUIRE_ACCESS_ON_TUNNEL=true` the profile list and sign-in only answer tunnel requests that
   carry `Cf-Access-Authenticated-User-Email`.
6. **Split-horizon DNS** so `media.evsiu.com` resolves to the LAN at home: in AdGuard Home → Filters → DNS rewrites, add
   `media.evsiu.com → <NPM's LAN IP>`. NPM already holds a valid certificate for the name, so HTTPS works on the LAN with no
   warnings and no traffic leaves the house. (Without a rewrite, use `http://<nas>:8095` on the LAN.)
7. Mount the rclone/AltMount mount into the container **read-only** (`/mnt/remote`, `rslave` propagation; see
   `compose.example.yml`) and use the rclone flags under "Server-side pre-buffering". The image includes `ffprobe`.
8. Smoke test: `curl https://media.evsiu.com/api/config` should return `{"mode":"live","via":"lan"|"tunnel",…}`. Then sign in
   on the TV and check that Continue Watching matches Jellyfin.

**Security model.** The session id travels only in a header (`x-evsiu-session`), never in a URL; sessions expire after
`SESSION_IDLE_DAYS` idle and sign-out revokes everything derived from them. Media URLs carry an opaque, per-play stream
token bound to that item, user and play session (8 h sliding expiry) instead of the session; the Watch Together SSE uses a
short-lived token too. Sign-in is rate-limited per IP (10/min) and five wrong PINs or passwords lock that profile for 15 min, doubling on repeat.
Image URLs are HMAC-signed by the BFF (`sig=`), widths are whitelisted (96…2560), SVG is rasterised to WebP (never served
as SVG) with `nosniff` and a sandbox CSP, and the disk cache is capped with LRU eviction.

`MODE=mock` needs no upstream services: the same container serves the click-through demo.

## Samsung TV (Tizen)

The S95 runs Tizen (Chromium 85 on 2021 sets up to Chromium 108 on 2024 sets). `npm run build:tizen` produces a **classic,
non-module build** in `dist/tizen/` (one IIFE `app.js` loaded with `<script defer>`, relative paths, hash router, no
`type="module"`), because module scripts from `file://` are unreliable on older Tizen. CSS is compiled for Chrome 85
(`cssTarget: chrome85`) plus a small PostCSS pass (`web/postcss-compat.mjs`) that splits `:focus-visible`/`:is()`/`:where()`
selector lists and expands `inset`; `@supports` fallbacks cover `aspect-ratio` and `color-mix()`. `npm run lint:compat`
(eslint-plugin-compat, browserslist `chrome >= 85`) fails on unguarded newer Web APIs, and a test audits the built CSS.
The e2e suite loads the classic bundle from `file://`.

1. Install the **Tizen** extension for VS Code and Tizen Studio's TV extension (certificate manager plus a Samsung certificate
   profile; a distributor certificate is required for a TV in developer mode).
2. On the TV, open Apps, press `1 2 3 4 5` on the remote, turn **Developer mode** on, enter your PC's IP, then restart the TV.
3. `npm run build:tizen` → `dist/tizen/` with `config.xml`, `icon.png` and the app. No server address is baked in.
4. Set `CORS_ORIGINS=null` on the BFF (the packaged app's origin is `file://`).
5. In VS Code, open `dist/tizen` and run **Tizen: Build Signed Package (.wgt)**, then **Tizen: Run on TV** with the TV's IP
   added in the Device Manager.
6. **First run:** the app asks for the server address. Enter the LAN address — `https://media.evsiu.com` with the
   split-horizon DNS rewrite above, or `http://<nas>:8095`. The app checks `/api/config` and **refuses an address that
   answers through the Cloudflare tunnel**, so the TV never streams via Cloudflare or the home upload. Settings → *Change
   server* resets it.
7. Remote keys: arrows, Enter and Return (10009) work out of the box. `main.tsx` registers the media keys (play/pause, FF/RW,
   stop), Info and the red key (opens options on Continue Watching) through `tizen.tvinputdevice.registerKey`.

**AVPlay note:** the player uses HTML5 `<video>` and MSE. On Samsung TVs that path is limited to what the TV's MSE pipeline
exposes. Getting full **4K HDR10 / HDR10+ / Dolby Vision passthrough and Dolby Atmos (E-AC-3 JOC / TrueHD) bitstream** from
direct-play MKV/HEVC files needs Samsung's AVPlay API (`webapis.avplay`). The `avplay` privilege is already declared in
`tizen/config.xml`. The next step is a small `PlayerEngine` adapter behind the existing `PlaybackSession` (open → setDisplayRect →
prepareAsync → play, with `getCurrentTime` driving the same skip, trickplay and progress logic), selected when
`window.webapis?.avplay` exists, plus a device profile that declares HEVC Main10, DV and EAC3 so Jellyfin never transcodes.

An alternative to packaging is a hosted app: point `<content src>` at the LAN address. It has no packaging per release, but
it keeps the same AVPlay caveat and loses the first-run tunnel check.

## Testing

See [TESTING.md](TESTING.md): what is covered, the test counts, mismatches found against the real Jellyfin SDK and Seerr spec,
and the go-live checklist of what can only be verified against your servers.

## Known gaps

- **AVPlay** engine for Tizen HDR/DV/Atmos passthrough (above). Voice search uses the Web Speech API, which Tizen does not
  provide; the Samsung voice framework is not wired.
- **Leaving Soon** in live mode reads Maintainerr's API (`MAINTAINERR_URL`, round 8); contract-tested against a fake,
  not yet against a real Maintainerr.
- **Downloads** (offline): fully simulated in MockSource. Live mode only records the intent; real offline playback needs a
  native shell (iOS/Android) or a Cache Storage downloader for Jellyfin's `/Items/{id}/Download`.
- **Notifications**: "Notify me when it's ready" is watched by the BFF and delivered in-app and as Web Push (VAPID, round 8);
  push delivery to a real phone / browser push service is unverified here.
- **Sports** in live mode lists Jellyfin items in a Sports genre, links them to Live TV programmes by title and time, and
  adds Sportarr's upcoming fixtures (`SPORTARR_URL`, round 8; contract-tested against a fake only).
- **Round 5, unverified against the real services:** Jellyfin's user admin endpoints (create, policy, password, the
  base64 `POST /UserImage` body), the parental-rating scores used for kids limits, Jellyfin Live TV with a real
  HDHomeRun / M3U tuner (timers, recordings, `LiveStreams/Close`), reusing a cached PlaybackInfo with a fresh
  PlaySessionId, Seerr's user import / quota settings, Radarr/Sonarr tag edits as Maintainerr sees them, and every
  constant in the start-path simulation except the storage tiers (measured locally). All were exercised against fakes
  checked against `@jellyfin/sdk` 1.0.0 paths and the Seerr / Radarr / Sonarr OpenAPI specs.
- **Live TV in a desktop browser**: ATSC 1.0 is MPEG-2 + AC-3, which browsers can't decode — Jellyfin transcodes it
  (1080i → deinterlace). The TV's native player could direct-play the TS through AVPlay, which isn't wired yet.
- **Ratings** for titles that aren't on the NAS are kept in the state DB (round 8); Jellyfin `Likes` for owned titles.
- **Kids profile + TMDB**: Seerr results carry no certification, so kids profiles only see TMDB results in Family or Animation
  genres. Owned items are filtered by Jellyfin's own parental controls.
- **Audio track switching**: hls.js switches renditions when the stream has several. On direct play the BFF re-requests
  PlaybackInfo with `AudioStreamIndex` at the current position. MockSource has a single real audio track.
- QuickConnect login is not exposed in the UI (the SDK supports it).
- **Sessions** (round 10) are durable: an update or a restart signs nobody out (state DB, Jellyfin token sealed with the
  install secret). A session that really ended (logout elsewhere, password change, idle > `SESSION_IDLE_DAYS`) signs in
  again in place: silently for a profile without a PIN, through an inline PIN / password sheet otherwise.
- **Round 4, unverified against the real services:** TMDB from the browser, Seerr's handling of `watchProviders` /
  certification range params, the real provider names in `/watchproviders`, and Netflix's live TSVs were all exercised
  against fakes built from their documented formats (Seerr's OpenAPI spec, Netflix's TSV headers, tmdb-ts types); none of
  them was reachable from this build environment. Trakt (optional in the spec) is not implemented. The search page's
  empty state shows recent searches and suggestions, not live "trending searches". Previews (hero, title page, expanded
  tile) play a Jellyfin local trailer when the NAS has one, else TMDB's YouTube trailer through the IFrame API (round 9/10:
  shown only after 3 s of clean playback, sound on by default after a user activation, volume slider on desktop); the
  real YouTube player's chrome timing is unverified here (the e2e uses a stubbed API).
- **Needs real hardware/services to validate:** the warming rate against a real AltMount/rclone mount, ffprobe on a real
  remux head, AVPlay-free HEVC/HDR playback and the two-decoder check on the S95, PGS/ASS rendering cost on the TV, the
  Maintainerr rule, and Cloudflare Access headers. The tests use fakes built from Jellyfin 10.11.11, jellyfin-web,
  Seerr and Maintainerr sources (TESTING.md lists what was checked against what).
- **Lossless audio on the S95:** Samsung apps can't bitstream TrueHD and Samsung has no DTS, so Best quality on the TV
  gets E-AC-3 5.1 (no Atmos objects); the explainer offers Send to Shield. Verifying passthrough needs the real TV.
- **Watch Together** in mock mode syncs tabs of one browser (BroadcastChannel); live mode uses Jellyfin SyncPlay over the
  BFF (REST + an SSE relay of the SyncPlay WebSocket messages).

- **TMDB facts** (round 20): the title page shows the TMDB score, a status / next-episode line ("Next episode · S2 E4 · Fri,
  Nov 7 · in 12 days"), a facts block (original language, countries, budget / revenue, studios, networks, release dates,
  keywords that search the catalog) and a Teasers / clips shelf (`shared/facts.ts`, `GET /api/title/...` → `facts`, `videos`).
  Person pages print birth / death with age, birthplace, aliases and an IMDb link. Home, Movies and Shows get a **Coming Soon**
  row (releases in the next 120 days, "Coming Nov 7" under the poster); it skips the findable filter because an unreleased
  title is not on an indexer yet.

## Credits

- Profile avatars: all 61 styles of [DiceBear](https://www.dicebear.com/styles/) v10 (code MIT). Each style keeps its own licence (CC0, CC BY 4.0 or free-for-use) and credits its designer; see https://www.dicebear.com/licenses/ for the per-style list. The Avatar Studio customises them through DiceBear's option descriptors.
- Icons: [Lucide](https://lucide.dev) (ISC).

### Open profiles (no PINs)

Profiles open with one tap. On start the server clears the Jellyfin password of every user (`KEEP_PASSWORDS=1` opts out), the app PIN feature and its table are gone, and new profiles are created without a password. Protect remote access with Cloudflare Access (see above), not an in-app PIN. If clearing fails (Jellyfin answers 400), `/healthz` → `openProfiles.lastError` says so; clear that user's password in Jellyfin Dashboard → Users. The e2e specs no longer use the PIN pad (mock-mode `cinema` and `audit-fixes` specs verified).
