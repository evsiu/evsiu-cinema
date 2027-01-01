# The app experience

The Apple TV–style look and focus engine, Apple TV app parity, profiles and invites, Live TV and DVR, and title facts. Sports has its own design notes, listed in the [docs index](README.md#sports).

## The Apple TV app look

| Piece | What it does |
|---|---|
| Sidebar | Glass panel on the left (tvOS 17.2+): profile + clock, Search, Home, Movies, TV Shows, Sports, Live, My List, a **Services** group (Netflix, Max, Disney+, Prime Video, Apple TV+, Hulu, Paramount+, Peacock as plain text with neutral monogram tiles), Settings at the bottom. Hidden until **Left at the first column** or **Back on a top-level page**; content dims 40 % and shifts 24 px (260 ms). Right / Back closes it and puts focus back where it was. TVs get only the sidebar; desktops ≥ 1280 px keep the top bar plus a sidebar button; phones keep the bottom glass tab bar. `?layout=tv` previews the TV layout in a browser. |
| Hero | ≈ 1920×1000, slow Ken Burns (1.00 → 1.06 over 12 s, alternate), logo art when TMDB has one (else the title in Jost Light), one meta line, Play capsule + "+" circle (glass unfocused, solid ink focused), a "Popular on Max" / "#1 on Netflix" chip, page dots. After 3 s of focus a muted local preview crossfades in (800 ms) — the test reel in the demo; live mode has no preview source wired yet (it would be a local Jellyfin trailer; YouTube embeds are deliberately not used on a TV). Down slides it up with the backdrop at half scroll speed. |
| Rows | Up Next (16:9 tiles, "Resume · 23 min left", progress), Top 10s with giant Jost numerals behind 2:3 posters, vertical posters 220 px wide with 28 px gaps (~7.5 per screen), Jost Medium 32 row titles with "›" See All. Titles only under the focused poster; a service chip and the availability mark in the poster corners. |
| Focus engine (`web/src/nav/focusfx.ts` + `styles/apple.css`) | Focused poster: scale 1.10 (tiles 1.08), lift −8 px, shadow 0 30 50 rgba(0,0,0,.55); ±4° 3D tilt (perspective 800 px) that follows the pointer/touch and, on the D-pad, leans toward the last move and relaxes over 600 ms; layered parallax (artwork ±6 px opposite the tilt, the title/logo layer ±10 px); a specular sheen positioned by the tilt plus a 1 px top-edge highlight; an idle ±0.6° breathing wobble after 1.2 s still. Focus-in 300 ms `cubic-bezier(.2,.8,.2,1)`, focus-out 200 ms, no overshoot. Transform/opacity only. On glass-lite (TVs, low-end) tilt, parallax and wobble drop automatically; scale, shadow and sheen stay. |
| Page backdrop | The focused title's backdrop crossfades in behind the rows (600 ms), blurred 30 px under a Midnight scrim, debounced 250 ms; a 300 px rendition is used. Glass-lite skips the blur filter. |
| Title page | Full-bleed backdrop; bottom-left: logo/title, meta line with small outlined badges (rating, 4K, HDR10+, Dolby Vision, Dolby Atmos, CC, SDH, AD), a wide Play/Resume capsule with progress, "+", ratings; two-line description with **More** (glass sheet); then Episodes (season pills + 16:9 tiles; **Specials** last, with only the ones in the library or found by a search), How to Watch (the Play now / Best quality lanes), Trailers & Clips, Deleted Scenes & Extras (deleted scenes, bloopers, behind the scenes, featurettes), Cast & Crew (round headshots), You Might Also Like, **Popular On** (which services rank it), and an Info grid (Released, Studio, Rated, Runtime, Languages, Subtitles, Accessibility, Collection, Genres, where it is on the NAS). |
| Transitions | Page push: 220 ms crossfade + scale .98 → 1. Poster → title: a hand-written FLIP zoom (the poster's rect scales to cover the backdrop, 380 ms) because View Transitions don't exist on Chromium 85; glass-lite falls back to the crossfade. |
| Player | Floating Liquid-Glass transport (title, scrubber with trickplay, time remaining, Skip Intro glass pill). Down from the bottom row (or with the controls hidden) opens a top glass tab strip — **Info · InSight · Episodes · Subtitles · Audio** — each opening its panel below the strip. |

## Fast mode

Settings › Appearance › Fast mode (1 Jan 2027, `web/src/app/fast.ts`, `styles/fast.css`) is for a device that struggles, or a person who wants the quickest app there is. It is one switch, kept on the device like the layout, off until somebody turns it on. Home offers it too when a page takes longer than usual.

| What | In Fast mode |
|---|---|
| Motion, Glass effects, Autoplay previews, Seasonal decorations | Off or Lite, whatever they are set to. Their rows say so; the choices are kept and count again when Fast mode is turned off. |
| Changing page | No cross-fade, no poster zoom, no wait for the top bar's underline. The pressed tab is marked in the next frame and the page follows. A page whose first answer is nearly here gets 90 ms, so it doesn't come in as grey boxes. |
| A new page | Shows at once. Only a picture the device already has is waited for (80 ms at most, normally 380 to 650). |
| Banner | One title until you move it, with no trailer and no drift. The next title's picture is fetched only once you have started to go through them. |
| Pictures | A TV's banner comes at 1280 px instead of 1920, other screens at twice their size at most. Posters on a TV stay as they were. |
| Left out | The blurred page background, the title's own colour on glass, the shade measured per picture, soft stand-ins while a picture loads, live blur, standing compositor layers, the moving weather. |
| Loader | The same swarm, drawn when the work moves on instead of 60 times a second; the graphics chip turns the picture. |
| Stays | Every tile, shelf, word and control; the lift on the tile you are on (without the way there); where you were on Back; fetching the next page ahead. |

A trailer you start yourself still plays. Films on Fire TV, Google TV and Zidoo play in the Android app's own player, which Fast mode does not change.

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

## Profiles, invites and avatars

> Profiles are now open: one tap, no PINs or passwords (see [Open profiles](#open-profiles-no-pins) below). Older mentions of an admin PIN describe the earlier design.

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

### Open profiles (no PINs)

Profiles open with one tap. On start the server clears the Jellyfin password of every user (`KEEP_PASSWORDS=1` opts out), the app PIN feature and its table are gone, and new profiles are created without a password. Protect remote access with Cloudflare Access (see above), not an in-app PIN. If clearing fails (Jellyfin answers 400), `/healthz` → `openProfiles.lastError` says so; clear that user's password in Jellyfin Dashboard → Users. The e2e specs no longer use the PIN pad (mock-mode `cinema` and `audit-fixes` specs verified).

## Live TV and DVR

- **iptv-org channels** (`IPTV_ORG=on`, `server/src/live/iptvorg.ts`): the open iptv-org channel + stream database becomes one curated M3U (closed / adult channels dropped, best stream per channel, streams needing a custom user-agent or referrer skipped, every playlist probed — about 80 % answer — refreshed daily) that Cinema registers in Jellyfin as an M3U tuner at `/iptv/playlist.m3u` (key-guarded, reachable over the Docker network). Filter with `IPTV_COUNTRIES`, `IPTV_LANGUAGES`, `IPTV_EXCLUDE`, `IPTV_MAX`; add a guide with `IPTV_EPG_URL` (an XMLTV, e.g. your own `ghcr.io/iptv-org/epg` container; channels carry `tvg-id`). Kids profiles see no iptv-org channels until a guide marks them kids. `/healthz` reports `iptv.channels`. Round 23: the Free-TV/IPTV playlist is merged in (deduped by name, country-filtered), major news/sports channels (CNN, ESPN, Fox News, CNBC, NFL/MLB/NBA networks…) are never cut by `IPTV_MAX`, and the guide is filled from epgshare01 XMLTV (`IPTV_EPG*`). CNN/ESPN are cable channels: they appear only if a public stream is listed and reachable.

A source-agnostic layer over **Jellyfin Live TV**: whatever tuners Jellyfin has — an **HDHomeRun** on an antenna
(ATSC 1.0 locals: the big-4 networks' ATSC 3.0 feeds in some markets are encrypted, so the 1.0 signals are the ones that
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

## Title and person facts

The title page shows the TMDB score, a status / next-episode line ("Next episode · S2 E4 · Fri,
  Nov 7 · in 12 days"), a facts block (original language, countries, budget / revenue, studios, networks, release dates,
  keywords that search the catalog) and a Teasers / clips shelf (`shared/facts.ts`, `GET /api/title/...` → `facts`, `videos`).
  Person pages print birth / death with age, birthplace, aliases and an IMDb link. Home, Movies and Shows get a **Coming Soon**
  row (releases in the next 120 days, "Coming Nov 7" under the poster); it skips the findable filter because an unreleased
  title is not on an indexer yet.

---

[← Docs index](README.md) · [Project README](../README.md)
