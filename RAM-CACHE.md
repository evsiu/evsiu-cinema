# RAM hot cache and the start path (96 GB host)

Where the time goes when someone presses Play, what the RAM tier changes, and how the head store shares the host's
96 GB with everything else. The numbers come from the start-path simulation ([SIMULATION.md](SIMULATION.md),
`npm run sim`) calibrated with a local page-cache / tmpfs / disk microbenchmark (`scripts/headbench.ts`); time and scale
estimates built on them are in [ESTIMATES.md](ESTIMATES.md); the host/LXC half of the memory design (budget table, hook,
host tuning) is [deploy/MEMORY.md](deploy/MEMORY.md).

**Round 8 changed the design: no tmpfs cache.** The round-5 plan kept a 24 GB head store in `/dev/shm` inside a 40 GB
media VM. tmpfs is shared memory: the kernel can only swap it, never drop it, so it held 24 GB whether or not anyone
was watching and was the first thing to get OOM-killed when the AI VM or a burst needed RAM. The head store is now
**files on the NVMe cache volume kept warm in the page cache**, steered by an elastic memory controller, with a 2 GB
pinned tier for the title playing now and the next one.

## The start path

```
Play ─► BFF /api/play ─► Jellyfin PlaybackInfo ─► session ─► player
          │              (cached in the BFF for                │
          │               head-store titles)                   ├─ GET bytes=0-        MKV header (EBML, Tracks)      ~1 MB
          │                                                    ├─ GET bytes=-N        Cues / seek index at the END  ~2 MB
          └─ cold file: reads the last 2 MiB now ──────────────┘   (round 8: already local when the player asks)
                                                               └─ GET first cluster   2.5 s of picture to start      3–30 MB
each byte is served by the first tier that has it:
  1. head store, pinned (tmpfs, 2 GB)   now playing + the next one                        ~0.04 ms + 6 GB/s
  2. head store, page cache             head ≈ 45 s × peak bitrate + last 32 MB, as files   ~0.04 ms + 6–8 GB/s
     (files on NVMe, warm in RAM)       on NVMe; RAM while the controller allows it
  3. head store, evicted                the same files after the kernel took the pages     ~0.3 ms + NVMe (no FUSE)
  4. rclone VFS cache (NVMe)            anything read before (--vfs-cache-mode full)       ~0.3 ms + FUSE
  5. NzbDav → Usenet                    ~700 KB articles, RTT 46 ms + server time each     0.1 s … several s
```

For a 90 GB 4K IMAX remux the head is 45 s × 100 Mbps ≈ 563 MB; with the 32 MB tail that is ~0.6 GB per title.
A 1080p WEB-DL head is ~113 MB. The library mix in ESTIMATES.md averages ≈ 236 MB per entry.

What the simulation says (20 Usenet connections, p50 / p95 time to first frame on the LAN, `npm run sim` round 8):

| | Cold (Usenet) | rclone NVMe-warm | Head store, evicted | **RAM-warm (page cache)** |
|---|---|---|---|---|
| 1080p WEB-DL, 223 Mbps | 736 ms / 1.20 s (round 7: 1.05 / 1.49 s) | 338 / 496 ms | 170 / 198 ms | **170 / 198 ms** |
| 4K IMAX remux, 223 Mbps | 1.74 / 2.17 s | 714 / 886 ms | 540 / 626 ms | **540 / 625 ms** |
| 4K IMAX remux, 22 Mbps evening | 10.8 / 15.9 s | 714 / 868 ms | 540 / 626 ms | **540 / 625 ms** |

Cold WEB-DL got faster in round 8 because `/api/play` now fetches the Cues in parallel with the header (−294 ms p50 on
the median line for 1080p, −232 ms for 4K WEB-DL; remuxes and the evening line are bandwidth-bound and unchanged —
SIMULATION.md has the full before/after table).

RAM-warm meets "≤ 1 s for every class" with room to spare; most of what is left is decoder/audio init (TrueHD
passthrough) and the player's own buffering, not storage. **An evicted head (pages dropped under memory pressure) starts
almost exactly as fast** — a 30 MB start buffer is ~20 ms from NVMe — so the RAM budget decides how many starts are a
few ms faster, not whether anything waits for Usenet. rclone's NVMe cache is ~0.2 s behind (FUSE + Jellyfin's
PlaybackInfo round trip). **No tier fixes the evening line for remuxes**: 22 Mbps cannot feed a 55–71 Mbps average.
Those need hours of pre-warm (or the "Play now" lane's WEB-DL).

## The head store (BFF, round 8)

`server/src/playback/headstore.ts` + `server/src/playback/memctl.ts`, enabled by default in `MODE=live`.

- **What is kept**: for each candidate title, the first `HEADSTORE_HEAD_SEC` (45) seconds at the file's peak bitrate
  (from Jellyfin's media info; 1.6 × the average when unknown, capped at 120 Mbps) and the last `HEADSTORE_TAIL_MB`
  (32) MB, copied by reading through the same rclone mount Jellyfin uses. **Head and tail are filled in parallel**,
  written to `<id>.head.part` / `.tail.part`, fsynced, renamed.
- **Where**: `HEADSTORE_DIR` (`/heads` → `/srv/cache/heads` on the NVMe XFS cache volume; default `$CACHE_DIR/heads`,
  never `/dev/shm`), disk budget `HEADSTORE_GB` (200 in deploy/compose.yml, default 64). Files **survive restarts** and
  are re-adopted when the same file is a candidate again (partial `.part` files are deleted at start).
- **Candidates** (score, half-life 6 h): playing now (never evicted), Up Next / Continue Watching for every profile,
  the next episode after the one in progress, the top of My List, the hero items on the home screen, and a title
  focused for 300 ms (`/api/hint`, sent by the client's dwell prefetch). A cold play's own file is filled
  `HEADSTORE_PLAYING_DELAY_SEC` (20) after Play, from rclone's cache, so it never competes with the first frame.
- **RAM tiers**:
  - *warm* (page cache, elastic): the highest-priority ready entries whose sizes fit the controller's budget. Warming =
    reading the file through one reusable 1 MiB buffer (no anonymous memory grows with the cache). Leaving the budget =
    `posix_fadvise(DONTNEED)` through GNU `dd iflag=nocache count=0` (verified here: drops 511 of 512 MiB), or
    `vmtouch -e`; without either (Alpine's busybox `dd`) the drop is left to the kernel's LRU — still safe, only less
    targeted. The image should `apk add coreutils` (reported to the Dockerfile owner). Every
    `HEADSTORE_REWARM_MIN` (10) minutes, when calm, the warm set is re-read (the kernel may have taken pages quietly).
  - *pinned* (`HEADSTORE_PINNED_DIR` tmpfs, `HEADSTORE_PINNED_GB` = 2): copies of the playing title(s) and the very
    next one (next episode / focused / continue), so a pressure spike mid-film cannot push them out. Under PSI ≥ 5 %
    only the playing title stays pinned. Off when `HEADSTORE_PINNED_DIR` is unset.
- **Eviction (disk)**: leftovers from before a restart first (oldest), then LRU by score × recency.
- **Serving**: the stream proxy answers a range from the store when it lies inside the head or tail and splices
  store + upstream Jellyfin in one 206 response when it straddles the edge (`x-evsiu-head: ram;<bytes>`); the pinned
  copy is used when there is one.
- **PlaybackInfo cache**: direct-play PlaybackInfo responses are cached per item + device-capability key (10 min, LRU).
- **Smart start**: the planner (`shared/quality/smartstart.ts`) receives `localBytes` (what the head store holds), so a
  head-store remux needs no head-start wait even when the line could not keep up on its own.
- **Cold plays**: `/api/play` starts reading the last `WARM_TAIL_MB` (2) MiB of the file in parallel with the start
  (`server/src/playback/warm.ts`), unless the head store has the tail. Saves ≈ 0.3–0.4 s at p50 on cold WEB-DL starts on the
  median line (SIMULATION.md "the cold-start Cues read").

## The elastic memory controller

`server/src/playback/memctl.ts` (decision function `step` in `shared/sim/memctl.ts`, shared with the pressure simulation).
Every `MEM_INTERVAL_MS` (2 000) it reads:

| Source | Env (deploy/compose.yml) | Used as |
|---|---|---|
| the LXC's `/proc/meminfo` (lxcfs) | `MEM_MEMINFO=/host/meminfo` | MemAvailable − 2 GB margin (− the 12 GB floor when there is no host view) |
| the whole host's meminfo | `MEM_HOST_MEMINFO=/host-stats/meminfo` | MemAvailable − `MEM_FLOOR_GB` (12) |
| cgroup memory files | `MEM_CGROUP_DIR=/host-cgroup` (+ the container's own `/sys/fs/cgroup`, `MEM_SELF_CGROUP_DIR`) | `min(memory.high, memory.max)` − usage + reclaimable file cache − 2 GB (cgroup v1 files too) |
| PSI | `MEM_PSI=/host-cgroup/memory.pressure` (default: the cgroup's, else `/proc/pressure/memory`) | "some" avg10 and the rate over the last interval from `total` |

**headroom** = the smallest of those. MemAvailable already counts our page cache as available, so headroom is "what
the head store may hold while everyone else still has the floor".

| Condition (checked every tick) | Action |
|---|---|
| PSI now ≥ 5 % (`MEM_PSI_STOP`) | budget × 0.6 (at most the headroom), **prefetch off**: no new fills except the playing title, no warming, the warmer's read-ahead shrinks to 120 s of content |
| headroom < 0 (below the floor) | budget = headroom (→ 0), prefetch off — our pages are advised out first, at once |
| PSI now ≥ 0.5 % (`MEM_PSI_SHRINK`) | budget × 0.6 (at most the headroom) |
| avg10 still ≥ 5 % from a spike that is over | prefetch off, no further shrinking |
| budget > headroom, no pressure | follow the headroom down |
| avg10 < 0.1 % for 10 s and no pressure for 30 s | grow by half the gap to the headroom (burst), at least 256 MB |
| after a pressure shrink | for 10 min growth stops at the last level that drew no pressure (no AIMD sawtooth) |

The first reading after a start counts as calm, so the store bursts into idle RAM right away. Tested
(`tests/unit/mem-controller.test.ts`, fast-check): always within [0, headroom]; pressure acts in the same tick; no
growth inside the hold window; one-directional convergence under constant input within 40 ticks; at most one
pressure episode per 10 min against a plant that pushes back at a threshold; monotone convergence against a plant
whose MemAvailable falls as the cache grows.

Status: `/healthz` → `memory` (warm/pinned/disk bytes, budget, prefetch, mode, PSI, headroom); `/api/admin/headstore`
→ the full snapshot incl. every source the controller read.

## Under pressure (simulated and measured)

- **Pressure simulation** (SIMULATION.md "Memory pressure", `shared/sim/memory.ts`): Immich ML +6 GB, a Nextcloud
  preview burst, the AI VM pinning 24 GB (with the hook as written, with a stepped hook, without it), ZFS ARC growth,
  and all at once. **No OOM kill with the page-cache store in any scenario**; the round-5 tmpfs store gets an OOM kill
  when everything happens at once. The controller is never in the way when a burst lands (or gets out within 8 s
  when the AI-VM hook is missing — an uncontrolled store keeps re-warming for minutes), and the kernel reclaims less
  than half as much as with an uncontrolled store.
- **Real cgroup experiment** (`scripts/sim-memexp.ts`, run by `npm run sim` as root): a real HeadStore +
  MemController in a 1 GiB memory cgroup kept 719 MiB of heads warm; a 640 MiB anonymous balloon in the same cgroup
  ran to completion with **0 OOM kills** — the controller cut its budget within one tick (0.5 s at the experiment's
  500 ms tick), advised the heads out (warm 719 → 0 MiB), and re-warmed them 2.3 s after the balloon exited; all 7 heads
  still served byte-identical data. The same heads as 640 MiB of tmpfs: the balloon was **OOM-killed**. (cgroup v1 here;
  v1 has no per-cgroup PSI, so that run steers on headroom only.)
- **AI-VM hook**: one write of memory.high 52 → 34 GB makes the kernel reclaim ~20 GB inside the LXC at once and
  throttles every task there (simulated PSI ≈ 20 %); stepping it down at ≈ 2 GB/s keeps PSI < 0.5 %.

## The host side

The host recipe (unprivileged LXC instead of a media VM, ZFS ARC cap, zram, LXC `memory.high`/`memory.max`, the
AI-VM hook, `evsiu-hoststats`) and the 96 GB budget table with the AI VM on and off are in
[deploy/MEMORY.md](deploy/MEMORY.md). In short: pinned VMs (TrueNAS 20 GB, AI VM 24 GB while on) are fixed; the
media LXC is a cgroup limit (56 GB, 38 with the AI VM); inside it the containers use 6–10 GB of anonymous memory and the
rest is elastic page cache — the head store's share of it is what this controller steers.

- **Jellyfin `/transcode`** stays a 2 GB tmpfs (segments are written once and deleted; disk would be slower and wear
  the NVMe). It counts toward Jellyfin's own container limit.
- **`evsiu-cinema` `mem_limit` (48 GB)**: page cache is charged to the container that first reads a file, so this limit
  is also the ceiling of the warm head store; the controller reads it from the container's own cgroup.

### rclone (NVMe second tier)

```sh
rclone mount nzbdav: /mnt/remote --allow-other --vfs-cache-mode full \
  --cache-dir /mnt/nvme/rclone-cache \
  --vfs-cache-max-size 200G --vfs-cache-max-age 48h --vfs-cache-min-free-space 20G \
  --vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M --buffer-size 64M --vfs-read-ahead 256M \
  --dir-cache-time 30s --poll-interval 0
```

The VFS cache lives on NVMe, not in RAM: it has to hold whole films that are being pre-warmed (a remux needs hours of
evening lead time), which RAM cannot. The head store sits in front of it for the first seconds. (deploy/compose.yml is
authoritative for the flags actually deployed.)

### NzbDav

- 20 connections is enough for the median line (≈ 190 Mbps sustained); more only helps read-ahead, never the start.
- **Adaptive start** (modelled in the simulation): a thin line (evening p10) starts 3–4× faster when only ~3 articles
  are in flight until the first frame, instead of every connection reading ahead and splitting 22 Mbps twenty ways.
  If your NzbDav version has a per-stream connection limit, keep it low (≈ 4) and let the global pool be 20. (Whether
  NzbDav exposes such a setting is unverified.)

### ZFS ARC (kept library on `tank`)

TrueNAS's ARC lives inside its pinned 20 GB VM: heads of kept 4K files read once stay in ARC there; nothing to tune for
the head store. The Proxmox host's own ARC is capped at 4 GB (deploy/MEMORY.md).

## Precompute at import (status)

| Item | Status |
|---|---|
| PlaybackInfo / media probe | Jellyfin probes at import; the BFF caches PlaybackInfo responses (RAM, 10 min) |
| Head + tail of candidates | BFF head store (this document) |
| Trickplay | off for on-demand (it would read the whole file); on for kept libraries |
| Keyframe index / chapters | from Jellyfin's probe (chapters) and the MKV Cues (read from the head store's tail); no separate index is built |

## The client side of the start path (round 6)

What happens between pressing Play and the first frame, after the round-6 pass (measured before → after with
`scripts/ttff.mjs`, see BENCHMARKS.md):

| Step | Before (round 5) | Now |
|---|---|---|
| Play focused ≥ 600 ms on the title page | pre-warm request for On-demand titles only | also a **hint** for Ready titles (head + tail into the head store, PlaybackInfo computed for this device), and the player and **hls.js** chunks are loaded |
| Play pressed | player chunk → `/api/play` → only then `import('hls.js')` | hls.js already loading in parallel with `/api/play` |
| `/api/play` in the BFF | ledger check → PlaybackInfo → media segments, one after the other | PlaybackInfo, the ledger check, media segments (and the live channel's now/next) **in parallel**; a direct play never waits for the ledger; still exactly one PlaybackInfo per Play (contract-tested) |
| Is the start of the file local? | only the RAM head store counted | the head store, else **rclone's VFS cache metadata** (`RCLONE_VFS_META_DIR`) — an NVMe-warm head plans at once instead of waiting ~0.6 s for the first ingest measurement |
| While the NAS measures | nothing on the client | the `<video>` element already opens the stream (header, first cluster, decoder init) hidden, and simply starts playing |
| Local file / lower-quality choice | one warm-status round trip | none |
| First bytes of a cold direct play | `bytes=0-` passed to Jellyfin as is (rclone opens a whole-file read) | the BFF asks for **0–2 MB first**, then the rest as soon as half of it has arrived; the browser still sees one 206 (`FIRST_RANGE_MB`, contract-tested byte-exact) |
| Connection to the BFF | same origin: already warm | same origin: already warm; the packaged TV app (BFF on `http://<nas>:8095`) gets a `<link rel=preconnect crossorigin>` on the Play dwell |
| Audio | Jellyfin's default track (often TrueHD, i.e. a conversion on the TV) | the best track this device plays as is, sent as `AudioStreamIndex` — on the S95 the DD+ Atmos (or AC-3) track when the file has one, so no audio conversion and no transcode start-up |

Direct play stays first everywhere: Chrome/Safari get the progressive file (no playlist/segment round trips); HLS
(fMP4, or TS for Tizen) only when Jellyfin has to remux or transcode. The stream proxy is same-origin with the app, so
the browser's connection to it is already warm (keep-alive); the head store answers the first ranges. Upstream,
the BFF's `fetch` (undici) keeps its connections to Jellyfin alive between requests. A seek or stop cancels both
upstream ranges.

### Samsung native player (AVPlay) — for when it is wired

The web build plays through `<video>` on Tizen. The AVPlay path (needed for HDR10+/Atmos metadata fidelity on some
models) should start like this — documented, not run (no TV here):

```js
const av = webapis.avplay;
av.open(url);                                           // the same /api/stream/<token>/… URL
av.setDisplayRect(0, 0, 1920, 1080);
av.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', 2);   // start after 2 s buffered
av.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', 4); // after a stall
av.setTimeoutForBuffering(20);
if (startSec) av.seekTo(startSec * 1000);               // before prepare: no second buffering pass
av.setListener({ onbufferingcomplete() {}, onstreamcompleted() {}, onerror(e) {} });
av.prepareAsync(() => av.play(), (e) => fallbackToVideoElement(e));
```

`prepareAsync` (not `prepare`) keeps the UI responsive while AVPlay probes the stream; open + prepare can start on the
600 ms dwell over Play exactly like the hint above. Parameter names are from Samsung's AVPlay API reference and are
unverified on the S95.
