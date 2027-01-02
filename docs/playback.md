# Playback: quality, start-up and the media path

Everything between pressing Play and the first frame: the per-device Jellyfin profile, the two quality lanes, server-side warming, smart start, subtitles, pre-warming, the RAM head store and the progress ledger that keeps resume points across evictions.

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

### One version per title

Each title has one version: whatever the arrs' quality profile grabbed (4K first, see `deploy/truenas/best-quality-profile.py`).
Requests always go to Seerr's regular server (`is4k: false`). One TMDB id maps to the Jellyfin items for it; the BFF
plays Seerr's `jellyfinMediaId`, else the first item. (The old second "Best quality" lane on a separate 4K server, and
the "Default version" setting, were removed in Dec 2026: no install has that server.)

### Server-side pre-buffering (warming)

Media lives on Usenet behind AltMount (SABnzbd API, import strategy SYMLINK), mounted with rclone (FUSE, `usenet:` WebDAV remote); a cold read is only
as fast as the Usenet ingest (often 20–60 Mbps in the evening). Buffering that in the browser would need gigabytes of RAM
on a TV, so the BFF does it on the NAS instead: it mounts `/mnt/remote` **read-only** (same paths as Jellyfin) and, on
Play, reads the file sequentially from the start position into rclone's VFS cache (`server/src/playback/warm.ts`). At most
`WARM_MAX_JOBS` files warm at once, warming never runs more than 80 % of `VFS_CACHE_MAX_GB` ahead of playback, it follows
the reported position, and it is cancelled on stop. The player's own buffer stays small: hls.js `maxBufferLength` 60 s,
`maxBufferSize` 120 MB, `backBufferLength` 20 s. rclone must keep what was warmed:

```
rclone mount usenet: /mnt/remote --allow-other --vfs-cache-mode full \
  --vfs-cache-max-size 30G --vfs-cache-max-age 3h --vfs-cache-min-free-space 20G \
  --vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M --buffer-size 64M --vfs-read-ahead 256M \
  --dir-cache-time 1s --poll-interval 0
```

### Smart start

The rate that matters is **R = min(R_ingest, R_client)**: R_ingest is measured from the warming reads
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

### A converted film changes quality by itself
Jellyfin makes one quality per play. When the picture is converted (a 4K film on a phone, a line away from home) the server lists up to four
lower ones beside it (`server/src/playback/ladder.ts`) for a player that asks with `ladder=1`. Each is a Jellyfin session of its own, because
Jellyfin names its files after the session and not after the bitrate; only the one being loaded is converted. The player
(`web/src/player/ladder.ts`) goes down when the line gives less than the film takes and little is loaded, and back up once there is room. What the
film takes is learned from its own pieces, and the lower ones are counted from what is really sent, not from the far higher limit in Jellyfin's
address. Not offered: files played as they are, Original when picked, previews, downloads, Safari's own HLS player (iPad, Mac). `QUALITY_LADDER=off` turns it off.

### Subtitles

Off unless you pick one (`SubtitleStreamIndex = -1`, so Jellyfin never burns in a default track). Text
tracks go out as WebVTT; ASS/SSA keep their styling through `@jellyfin/libass-wasm` (the renderer jellyfin-web uses); PGS
(Blu-ray image subtitles) are fetched raw (`Stream.pgssub`) and drawn on a canvas by a small decoder in `shared/subs/pgs.ts`
(cross-checked pixel for pixel against ffmpeg's decoder in the tests). Formats the browser can't render (DVD/VobSub, …)
are offered as **Burn in** with a warning that the video will be re-encoded; nothing is burned in without that choice.

### Pre-warming and eviction

Opening an On-demand title's page (or resting on Play ≥ 600 ms) quietly requests the *Play now* version,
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

## Instant starts: the RAM head store

The BFF keeps a **RAM head store** (tmpfs): the first ≈ 45 s at peak bitrate + the last 32 MB of everything in every
profile's Up Next, next episodes, the top of My List, the home heroes and any title focused for 300 ms, and caches
Jellyfin's PlaybackInfo. The stream proxy serves those ranges from RAM. The start-path simulation
([SIMULATION.md](../SIMULATION.md), `npm run sim`) puts RAM-warm time-to-first-frame at **0.2–0.6 s p95 for every class
up to the 4K IMAX remux**; cold WEB-DL starts take ~1.5 s p95 on the median line. Memory layout, compose / Proxmox
snippets and the transcode tmpfs: [RAM-CACHE.md](../RAM-CACHE.md).

## 8K, best audio per device, faster starts

- **8K, honestly**: a device gets 8K (≤ 7680×4320) only when it decodes it (Samsung 8K panel / MediaCapabilities);
  everything else is capped at its panel. When a title has both, a 4K screen gets the 4K version; an 8K-only file on a
  4K screen is never transcoded silently — the quality line says "8K file on a 4K screen — the NAS is scaling it down"
  and offers **Play the 4K version**. Radarr/Sonarr have no 8K tier, so 8K is an optional custom-format profile.
- **Best audio per device** (`shared/quality/audio.ts`): language first, then object audio (TrueHD Atmos > DTS:X > DD+
  Atmos), then lossless (DTS-HD MA ≈ TrueHD ≈ FLAC ≈ LPCM, 7.1 before 5.1), then lossy — only among what the device
  plays as is; commentary never picked; the BFF sends the choice as `AudioStreamIndex`. On the S95 that means the DD+
  Atmos / AC-3 track when the file has one (Samsung has no TrueHD/DTS), on the Shield TrueHD Atmos bitstreamed.
- **Server config, delivered**: [`config/recyclarr.yml`](../config/recyclarr.yml) (Radarr + Sonarr, Best available 4K first, Play now WEB-2160p
  and Best Remux-2160p from TRaSH trash_ids, TRaSH audio scores, HDR10+ boost, no DV without an HDR10 base, optional
  8K) — validated against Recyclarr's JSON schema; [`config/jellyfin-server.md`](../config/jellyfin-server.md) (QSV on the
  i5-1235U, low-power encoders, tone mapping, tmpfs transcode path, throttling, segment deletion, Live TV
  deinterlacing); [`config/seerr.md`](../config/seerr.md) (regular + 4K servers, optional 8K).
- **Faster starts** (measured before → after in BENCHMARKS.md): hls.js preloaded on the 600 ms Play dwell, the BFF's
  upstream calls in parallel (one PlaybackInfo per Play), NVMe-warm heads detected from rclone's VFS metadata, the
  `<video>` element opening the stream while the NAS measures, a cold play's first upstream range small (2 MB) then
  the rest, and a preconnect to the BFF on the dwell when it is on another origin (the packaged TV app). RAM-cache layout and AVPlay notes: [RAM-CACHE.md](../RAM-CACHE.md).
- **Simulation** now includes 8K WEB (~62 Mbps) and 8K remux (~128 Mbps) on both lines over gigabit, Wi-Fi 6 and the
  TV's 100 Mb port ([SIMULATION.md](../SIMULATION.md)): 8K WEB fits everywhere on the median line; the 8K remux needs more
  than the TV's Ethernet and hours of pre-warm on the evening line — and an 8K display.
- **Validation**: [FEATURES.md](../FEATURES.md) traces every promised feature to the tests that prove it; animation and
  transition tests (durations, easings, end states, reduced motion, frame pacing) and 25 visual-regression baselines.
- **Key path and motion**: the round-5 key-latency "regression" was measured properly (7 interleaved runs, round-3
  release as control): no round-5 feature moved it; most of it was the machine. A trace still found one full layout per
  D-pad press (the focus shadow / caption appearing by opacity 0 → 1 creates a stacking context in Chromium) — now
  isolated — and the hero's parallax / per-key work while off screen. Ken Burns is off on glass-lite (TVs: hero 30 → 60
  fps in the sandbox) and pauses off screen. Focus is no longer taken back from the user: Back restores the card, a
  page's initial focus yields to that and to early presses, and Up from the hero reaches the tab bar mid-scroll.

## Continue Watching per profile: the progress ledger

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
is a few KB per profile, and [MAINTAINERR.md](../MAINTAINERR.md) explains the keep-while-watching rule the ledger feeds
(any profile active in the last 30 days, or mid-way and idle < 60 days, plus the next 2 episodes; tagged
`evsiu-keep` in Radarr/Sonarr; `GET /api/admin/protected`).

---

[← Docs index](README.md) · [Project README](../README.md)
