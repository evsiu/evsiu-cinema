# Live TV start-up (time to first frame)

Branch `live`, 2026-11-02. Code: `server/src/live/livestart.ts` (pure core), the relay in `server/src/app.ts` (`liveRelay`, `startChannel`,
`POST /api/live/warm`), `server/src/live/iptvorg.ts` (history, codec check), `web/src/player/Player.tsx`, `web/src/pages/live.tsx`,
`shared/live/warm.ts`, `scripts/live-bench.mjs`, `scripts/live-sim.ts`.

## 1. What a tile press cost before (file:line at commit a183616)

| # | Step | Wait | Where |
|---|------|------|-------|
| 1 | `POST /api/play` -> `avcUrlFor`: codec check (full master fetch) of the channel's first stream, **before** the token exists and before the relay starts | up to **8 s** on a slow origin, once per 6 h per stream, lost on every restart (cache was memory only), result cached even when it was a timeout | `catalog.ts:1523`, `iptvorg.ts avcUrlFor`, `streamrank.ts:50` |
| 2 | hls.js lib chunk, `loadSource` | one lazy chunk | `player/hls.ts` |
| 3 | Master request -> relay race. The remembered winner was per **play token** (`catalog.liveChosen`), so every new tune-in started the best-ranked stream again, however dead it was | a dead-but-hanging best stream costs **2.5 s** per tune-in, forever; a stream that answered 404 in 80 ms still made the next one wait the **fixed 2.5 s** stagger | `app.ts:1217-1241` |
| 4 | The race counted a stream as the winner when its playlist **headers** arrived (`r.ok`): no body check, no look at renditions or segments | a stream whose playlist answers but whose segments never come was handed to the player: it waited `fragLoadingTimeOut` 25 s x 4 retries | `app.ts:1234` |
| 5 | Master -> rendition playlist -> first segment, three sequential origin round trips behind the player | 2 extra origin RTTs + a browser <-> BFF hop each | hls.js |
| 6 | Read-ahead cached "the newest three" segments of a playlist, but hls.js starts `liveSyncDurationCount` (5) behind the edge, i.e. the 5th from last: the first segment was always a cache **miss** (verified with hls.js 1.7.3 in Chromium against a fake origin) | one more origin round trip + download | `app.ts:1272` |
| 7 | `startLevel: -1` in the live config: hls.js then starts on the **lowest** rendition (to test bandwidth), shows it, then loads the best rendition's playlist and the first segment again (verified in Chromium) | an extra playlist + segment, and a soft first picture | `Player.tsx:741` |
| 8 | Dead channel: every candidate fails -> 504; hls.js retries the manifest 5 x, then the recovery policy retries 3 x, then up to 6 new sessions, each re-running the race | minutes of spinner, then "Lost the connection to the NAS" | `Player.tsx` config, `shared/player-recovery.ts` |
| 9 | undici closes idle connections after 4 s; a live playlist is polled every 6-10 s, so every poll through the VPN proxy paid a new CONNECT + TLS | ~100-400 ms per poll | `egress.ts:10` |
| 10 | The sweep probed every channel again every refresh | wasted sweep time | `iptvorg.ts probeAll` |

## 2. What changed

* **One pass on the server** (`resolveCandidate`): playlist -> the rendition the player starts on (best H.264 up to ~19 Mbit/s) -> that
  rendition's playlist -> the segment hls.js starts on, which lands in the segment cache. The master still lists **every** rendition; the
  rendition playlist and the first segment reach the player from RAM. A candidate only wins when its first segment actually arrived.
* **Race** (`planRace`/`raceCandidates`): a failed candidate starts the next one at once (fail-fast); the stream that delivered last time
  (persisted, `live-history.json`, 12 h) starts at once and the best-ranked one still starts with it, and a better-ranked stream that is
  running gets 1 s (3 s when its playlist already answered) after a worse one finished, so quality is not traded for a few hundred ms.
  Head start for the others: 2.5 s as before when nothing is known, `1.25 x last time + 0.5 s` (2.5-6.5 s) when the channel is known.
  Losers are aborted. A stream that had not delivered after 3 s while another did is tried last for 10 minutes.
* **Fallback, not failure**: if no candidate delivers a first segment in 12 s the best playlist-only answer is returned (as before).
  No candidate at all -> `503 channel_unavailable`; the player shows "This channel isn't on air right now" within seconds instead of retrying
  for minutes; the relay answers retries at once for 12 s.
* **Prewarm** (`POST /api/live/warm`, `shared/live/warm.ts`): the guide asks when the focus has rested 0.5 s on a channel (D-pad tile or
  guide row). One at a time, 1.5 s apart, 10 a minute, a channel once per 8 s, nothing while any stream was served in the last 5 s;
  the result lives 10 s. Client side has its own caps (2.5 s gap, 9 s per channel).
* **Player**: `startLevel: -1` removed (start on the best rendition; `liveSafeStart` makes a channel whose best rendition took > 2.5 s to its
  first segment last time start low and step up, as before), `startFragPrefetch`, manifest retries 5 -> 2, and a 503 from the relay ends in the
  "not on air" message.
* **Smaller**: codec check capped at 2.5 s on the play path (continues in the background, now persisted), proven-alive streams skipped by the
  next sweep for 3 h, 30 s keep-alive to origins through the proxy.

## 3. Measuring

`scripts/live-sim.ts` is a simulation on a fake origin (not the real service). `scripts/live-bench.mjs` measures the real one:
`node scripts/live-bench.mjs --session <token> --all` (about an hour for ~1500 channels at the default pace; `--sample 100` for a quick one).

---

# Second pass: fast start, best end state (branch `live-fast-start`, 2026-11-03)

Goal: the picture of a live channel (and a live sport) appears as fast as possible, a soft first picture is acceptable, and the end state
is always the best rendition (no permanent cap, no new stalls). Everything below was measured first; the changes are the ones that won.

## 4. Where the time goes on the real NAS (read-only, through the file bridge, 2026-11-03)

A python port of `scripts/live-bench.mjs` (login without PIN, `POST /api/play`, master, start rendition, the segment hls.js starts on),
run on the NAS against its own BFF. Milliseconds. "cold" = the first tune-in since the relay last saw the channel.

| channel | run | `POST /api/play` | master (relay resolve) | rendition list | first segment | tile -> first segment |
|---|---|---|---|---|---|---|
| CNN | cold | **3345** | **1647** | 4 | 5 | **5001** |
| CNN | 2nd | 30 | 1081 | 4 | 6 | 1121 |
| ESPN | cold | 41 | 2511 | 4 | 10 | 2566 |
| ESPN | 2nd | 23 | 369 | 2 | 6 | 400 |
| Sport - Pluto TV | cold | 503 | 964 | 4 | 3 | 1474 |
| Sport - Pluto TV | 2nd | 21 | 259 | 4 | 4 | 288 |

Eight random channels, all cold (play / master / total): 35-1441 ms / 544-1597 ms / **930-2698 ms, median about 1570 ms**.
The first segment is always a RAM hit (3-10 ms): the one-pass resolve already works. What a cold tune-in pays is (a) the codec check inside
`/api/play` (a full master-playlist fetch: 400-1440 ms, 3.3 s for CNN), then (b) the same master again inside the relay resolve, then the rendition
playlist and the segment, each a sequential origin round trip.

* **Prewarm works**: a channel warmed 5 s before the press: play 66 + master 2 + rendition 2 + segment 3 = **73 ms**.
* **Bytes do not matter on the NAS side, round trips do**: the same start segment fetched from the origin through the relay, lowest vs a middle
  rung: Ana y los 7 288 kB 148 ms vs 715 kB 160 ms; Pluto Cine Romance 259 kB 133 ms vs 651 kB 181 ms; Shout! Factory 988 kB 600 ms vs 2.9 MB 559 ms.
  So starting the relay on a low rung would not make the first segment arrive sooner at the NAS; it only matters on the last hop (NAS -> player).
* Origin segments are 5-11 s (target duration 3-11 s, 4-12 listed). The relay passes the provider's segments through unchanged (it does not transcode),
  so shorter first segments / `hls_init_time` / `-tune zerolatency` do not apply to this path. They would only matter for Jellyfin's own live transcode
  (the fallback), which this app does not configure.

## 5. First frame in a real browser (`scripts/live-ttff.mjs`)

hls.js 1.7.3 in headless Chromium plays a sliding live window of REAL H.264/AAC MPEG-TS (ffmpeg: 360p 0.9 Mbit/s, 540p 1.8, 720p 2.5, 1080p 4.5;
6 s segments) from a rate-limited origin (40 ms RTT). "First frame" = loadSource -> first painted video frame (requestVideoFrameCallback),
median of 2 runs, with the web player's live settings as the baseline. Stalls = `waiting` events after the first frame in the 8-15 s observed.

| first frame, ms | 20 Mbit/s | 8 Mbit/s | 4 Mbit/s | LAN, CPU x6 |
|---|---|---|---|---|
| **baseline** (what shipped: start on the best rung) | 1818 | 4465 | 7764 | 972 |
| start on the lowest rung (`startLevel: 0`) | 933 | 1302 | 1857 | 654 |
| ... + hls.js ramps by itself | best rung after 7.0 s | 7.4 s | never (line too thin) | 6.7 s |
| start estimate from the link only | 1996 | 4330 | 5040 | - |
| `liveSyncDurationCount` 3 instead of 5 | 2121 | 4211 | 7558 (2 stalls) | - |
| **`progressive: true`** (paint from the first bytes) | 936 | 1153 | 1675 (**4 stalls**) | 859 |
| **progressive + start rung chosen for the known link** | - | 1003 | **946 (0 stalls)** | - |
| progressive + lowest rung | - | 539 | 639 | 654 |
| lowest, then flush to the best after the first segment | best rung at 0.8 s but 2-3 stalls | | | |

What this says:

1. **Almost all of the wait on a thin line is downloading the whole first segment** (a 10 s segment of a 3.5 Mbit/s channel is 4.4 MB).
   `progressive: true` (hls.js's fetch + ReadableStream loader; engines without them keep the XHR loader on their own, Tizen 4 / webOS 4 have no
   AbortController) paints from the first bytes **at full quality**: 4465 -> 1153 ms at 8 Mbit/s, 1818 -> 936 ms at 20 Mbit/s.
2. **Progressive on a too-big start rung stalls** (4 stalls at 4 Mbit/s): the picture outruns the line. Hence the start rung follows the line when
   the page knows it (passive link sampler, the engine's `navigator.connection.downlink`, the profile's remote cap on a remote session): 0 stalls and 946 ms.
   With nothing known it stays the LAN assumption (best rung), as before.
3. **Starting low on the LAN is a bad trade**: 300 ms (CPU x6) for about 6 s of a soft picture on every tune-in. The seamless ramp is one segment long;
   forcing the ramp with a flush gets the best rung at 0.8 s but the flush freezes the picture (2-3 stalls). Not adopted. Start low stays where it paid:
   thin lines (above) and channels whose best rendition was slow last time (`liveSafeStart`, unchanged).
4. Shorter live-edge offset does not shorten the start (sync 3 vs 5: no change), only the latency; it stays at 5 segments for stability.

Reproduce: encode the four rungs (`ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30 -f lavfi -i sine -t 120 -c:v libx264 -preset veryfast -b:v 4500k -maxrate 4500k -minrate 4500k -bufsize 4500k -x264-params nal-hrd=cbr:keyint=180:min-keyint=180:scenecut=0 -c:a aac -f hls -hls_time 6 -hls_list_size 0 -hls_segment_filename r1080/seg%d.ts r1080/index.m3u8`, likewise r360 / r540 / r720), then
`node scripts/live-ttff.mjs --media <dir> --links lan,20,8,4 --cases baseline,progressive,prog_est,prog_low --cpu 6`.

## 6. Server: the press starts the resolve (`scripts/live-relay-bench.ts`)

Real BFF (`buildApp` + `IptvOrg` wired as in production) against a fake origin with a given round-trip time, a never-seen channel each run,
60 ms browser hop between steps, 3 MB segment. Median ms. Old = `af983b9`, new = this branch.

| origin RTT | | `/api/play` | master | rendition | segment | **total** | origin requests |
|---|---|---|---|---|---|---|---|
| 150 ms | old | 155 | 475 | 2 | 7 | **819** | 7 |
| | new | 155 | 257 | 3 | 8 | **600** (-27 %) | 6 |
| 400 ms | old | 406 | 1220 | 3 | 5 | **1814** | 7 |
| | new | 407 | 771 | 3 | 7 | **1373** (-24 %) | 6 |
| 1200 ms | old | 1210 | 3621 | 2 | 5 | **5021** | 7 |
| | new | 905 | 2656 | 5 | 5 | **3747** (-25 %) | 6 |

Two changes, about one origin round trip each plus overlap with the browser:

* **One master fetch instead of two.** The codec check in `/api/play` and the relay resolve fetched the same master playlist one after the other;
  they now share it (`IptvOrg.sharedMaster`, joined while in flight, a master only: a media playlist is polled and always read fresh). The check's
  budget on the play path drops 2500 -> 900 ms (a stream not yet judged by then is taken as H.264 for this play, the check goes on and is remembered, the
  player's no-picture fallback still covers a wrong guess).
* **The press starts the resolve** (`catalog.liveBegin`): `/api/play` starts the one-pass resolve as soon as the play token exists, so it runs while the
  response travels and the player loads hls.js; the relay's first playlist request joins that promise (or uses a fresh prewarm). A channel that is
  not on air still answers `503 channel_unavailable` after one race, not two.

On the real NAS this removes roughly one master round trip (150-1500 ms) from every cold tune-in; the 8-channel median of about 1570 ms
should land near 1.1-1.3 s. Not deployed, so not measured there: re-run `scripts/live-bench.mjs` after the deploy.

## 7. Zapping: the neighbours are ready (`shared/live/warm.ts`, `POST /api/live/warm {ahead:true}`)

Prewarm used to stay silent while anything played, so every channel-up / down press was a cold tune-in (the 1.1-5 s above). Now a channel that has
played for 3.5 s asks for the two channels beside it (channel up, then down; again at 16 s); leaving the channel cancels it, so a viewer who keeps
zapping triggers nothing. Server budget of its own: one at a time, 3 s apart, 4 a minute, a channel once per 15 s, **one** start segment (a normal
warm takes two), result kept up to 30 s but never past ~40 % of the time its playlist covers (the start segment must still be in the origin window).
A pressed neighbour then costs the origin nothing (contract test) and the press measured 73 ms on the NAS.

## 8. Native Android player

`DefaultLoadControl` for live: start playing at 1000 ms buffered (default 2500), 5000 ms after a stall (default), 30/50 s min/max
(`core/Live.kt` `LiveBuffer`, validated by a unit test against the constraints DefaultLoadControl enforces). Expected: the first picture about
1.5 s earlier on a slow line, nothing on a LAN. Already in place and kept: 20 Mbit/s initial bandwidth estimate, `forceLowest` for `liveSafeStart`
channels, chunkless preparation (Media3's default), 15 s live offset. The quality governor is untouched; the end state is the best rendition.
Native zap does not prewarm neighbours (the web page behind the native activity is not reliably running timers): a native zap is a normal
tune-in, which now benefits from sections 6 and the warm prime of the focused tile.

## 9. Considered, not adopted

* Lowest rung first on the LAN (section 5.3) and flush-to-best (stalls).
* `liveSyncDurationCount` 3 (no effect on the first frame).
* Skipping the rendition playlist / segment steps for repeat tune-ins by remembering variant URLs (origin URLs carry tokens; saves one RTT; later).
* Warming favourites at start-up (provider load for a guess; the neighbours + focus dwell cover the real patterns).
* Server-side `-tune zerolatency`, `-probesize`, `hls_init_time`: there is no transcode on this path.

## 10. Only a device can confirm

Fire TV (Chromium 85) first-frame time with `progressive` on the real stick (the CPU x6 run is an emulation), Tizen / webOS fallback to the XHR
loader, the Media3 `bufferForPlaybackMs` gain on a real box, and the NAS numbers after the deploy.
