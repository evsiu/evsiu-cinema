# Architecture

How the web app, the BFF and the upstream services fit together; how the app picks mock or live data; how search, the merged "what's popular" catalogue and the speed work are built. Start with the overview in the [project README](../README.md#how-it-works).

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
                                          │   Jellyfin             Seerr API v1 ──► Radarr/Sonarr/Sportarr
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

## Mock vs live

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

## What's popular: the merged catalogue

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

Measured by `npm run bench` (see [BENCHMARKS.md](../BENCHMARKS.md) for before → after and the budgets the build must meet):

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
- **Title pages** are got ready before the press (`web/src/nav/intent.ts`): a title's details and logo once a mouse is about to reach its card, once the ring
  has stopped on it (sooner than 300 ms; its picture and the film's head at 300 ms), or once a phone's page has been still for 0.6 s (the two or three
  titles in its middle). Never with Save-Data, in a hidden tab, in a fling or while pictures on screen wait; each kind has an allowance per minute.
- **Search:** an in-memory prefix index (library + people + recent results, 1-typo tolerance) answers each keystroke in
  the same frame; the full search follows after 150 ms and is cached.
- **Glass lite:** live `backdrop-filter` blur is replaced by a denser translucent fill on Tizen, low-end devices, or when
  the measured frame time is over 20 ms (Settings → Glass effects).
- **Player:** direct play first. Jellyfin's HLS is a single rendition; a converted film gets lower ones beside it (playback.md). hls.js keeps
  a 60 s / 120 MB forward buffer (the long buffering happens on the NAS, above); the BFF asks Jellyfin for 3 s segments.
- **Typeahead at scale:** `LocalIndex.add` is O(1) per entry; the bench measures a 5,000-title library too.

---

[← Docs index](README.md) · [Project README](../README.md)
