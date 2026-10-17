# RAM hot cache and the start path (96 GB host)

Where the time goes when someone presses Play, what the RAM tier changes, and how to lay out the host's 96 GB. The
numbers come from the start-path simulation ([SIMULATION.md](SIMULATION.md), `npm run sim`) calibrated with a local
tmpfs-vs-disk microbenchmark (`scripts/headbench.ts`).

## The start path

```
Play ─► BFF /api/play ─► Jellyfin PlaybackInfo ─► session ─► player
                         (cached in the BFF for                │
                          RAM-warm titles)                     ├─ GET bytes=0-        MKV header (EBML, Tracks)      ~1 MB
                                                               ├─ GET bytes=-N        Cues / seek index at the END  ~2 MB
                                                               └─ GET first cluster   2.5 s of picture to start      3–30 MB
each byte is served by the first tier that has it:
  1. RAM head store (tmpfs, the BFF)   head ≈ 45 s × peak bitrate + last 32 MB          ~0.04 ms + 6 GB/s
  2. rclone VFS cache (NVMe)           anything read before (--vfs-cache-mode full)     ~0.3 ms + FUSE
  3. NzbDav → Usenet                   ~700 KB articles, RTT 46 ms + server time each   0.1 s … several s
```

For a 90 GB 4K IMAX remux the head is 45 s × 100 Mbps ≈ 563 MB; with the 32 MB tail that is ~0.6 GB of RAM per title.
A 1080p WEB-DL head is ~113 MB.

What the simulation says (20 Usenet connections, p50 / p95 time to first frame on the LAN):

| | Cold (Usenet) | NVMe-warm | RAM-warm |
|---|---|---|---|
| 1080p WEB-DL, 223 Mbps | 1.05 / 1.49 s | 338 / 496 ms | **170 / 198 ms** |
| 4K IMAX remux, 223 Mbps | 1.75 / 2.17 s | 714 / 886 ms | **540 / 625 ms** |
| 4K IMAX remux, 22 Mbps evening | 10.8 / 15.9 s | 714 / 868 ms | **540 / 625 ms** |

RAM-warm meets "≤ 1 s for every class" with room to spare; most of what is left is decoder/audio init (TrueHD
passthrough) and the player's own buffering, not storage. NVMe-warm is close behind — the RAM tier's main win over NVMe
is that it also skips the FUSE layer and Jellyfin's PlaybackInfo round trip. **Neither tier fixes the evening line for
remuxes**: 22 Mbps cannot feed a 55–71 Mbps average. Those need hours of pre-warm (or the "Play now" lane's WEB-DL).

## The head store (BFF)

`server/src/headstore.ts`, enabled by default in `MODE=live`.

- **What is kept**: for each candidate title, the first `HEADSTORE_HEAD_SEC` (45) seconds at the file's peak bitrate
  (from Jellyfin's media info; 1.6 × the average when unknown, capped at 120 Mbps) and the last `HEADSTORE_TAIL_MB`
  (32) MB, copied by reading through the same rclone mount Jellyfin uses.
- **Candidates** (score, half-life 6 h): playing now (never evicted), Up Next / Continue Watching for every profile,
  the next episode after the one in progress, the top of My List, the hero items on the home screen, and a title
  focused for 300 ms (`/api/hint`, sent by the client's dwell prefetch).
- **Eviction**: LRU by score × recency when the store exceeds `HEADSTORE_GB`.
- **Serving**: the stream proxy answers a range from RAM when it lies inside the head or tail and splices RAM +
  upstream Jellyfin in one 206 response when it straddles the edge (`x-evsiu-head: ram;<bytes from RAM>` header).
- **PlaybackInfo cache**: direct-play PlaybackInfo responses are cached per item + device-capability key (10 min, LRU);
  every play still gets its own PlaySessionId.
- **Smart start**: the planner (`shared/quality/smartstart.ts`) receives `localBytes` (what the head store holds), so a
  RAM-warm remux needs no head-start wait even when the line could not keep up on its own; the BFF's warmer begins
  reading after the local head.

## RAM layout for the 96 GB host

| Consumer | RAM | Notes |
|---|---:|---|
| Proxmox host | 4 GB | ZFS on the host only for the boot pool |
| TrueNAS VM | 22 GB | ARC for `tank`: kept 4K files' heads stay in ARC after the first play |
| Media VM (Docker: Jellyfin, NzbDav, rclone, *arr, evsiu-cinema) | 40 GB | ≈ 26 GB of it is the hot cache (see below) |
| AI VM (later, RTX 3090) | 24 GB | model weights live in VRAM; system RAM for the runtime and context |
| Headroom | 6 GB | |

Inside the media VM (40 GB):

| Use | Size | How |
|---|---:|---|
| evsiu head store | 24 GB | tmpfs `/heads` in the evsiu-cinema container (`HEADSTORE_GB=24`) |
| Jellyfin transcode temp | 2 GB | tmpfs for audio-only conversions (TrueHD → E-AC-3 for the TV) and remote transcodes |
| zram swap | 4 GB | zstd, so a burst of transcodes doesn't OOM-kill anything |
| Containers + page cache | ~10 GB | Jellyfin (~2 GB), NzbDav, rclone (buffers: `--buffer-size 64M` × open files), *arr, Seerr |

**One number to change**: when the AI VM needs more RAM, lower `HEADSTORE_GB` (and the tmpfs size) and give the
difference to the AI VM. At 16 GB the store still holds the heads of ~25 4K remuxes or ~140 WEB-DL episodes — more
than every profile's Up Next together.

### Proxmox

```sh
# /etc/pve/qemu-server/<media-vm-id>.conf (or the GUI): 40 GB, no ballooning for the media VM (tmpfs must not be
# squeezed out by the balloon driver)
memory: 40960
balloon: 0
# TrueNAS: fixed 22 GB so ARC sizing is predictable
#   qm set <truenas-id> --memory 22528 --balloon 0
```

### Media VM (Debian/Ubuntu guest)

```sh
# zram swap: 4 GB compressed
apt install zram-tools
printf 'ALGO=zstd\nSIZE=4096\nPRIORITY=100\n' > /etc/default/zramswap && systemctl restart zramswap
# keep swapping as the last resort
sysctl -w vm.swappiness=10 && echo 'vm.swappiness=10' > /etc/sysctl.d/90-swappiness.conf
```

### Docker compose

```yaml
services:
  evsiu-cinema:
    environment:
      HEADSTORE_DIR: /heads
      HEADSTORE_GB: "24"
    tmpfs:
      - /heads:size=25g,mode=0700,uid=568,gid=568     # Docker's default /dev/shm is only 64 MB
    volumes:
      - type: bind                                     # the same rclone mount Jellyfin reads
        source: /mnt/remote
        target: /mnt/remote
        read_only: true
        bind: { propagation: rslave }

  jellyfin:
    tmpfs:
      - /transcode:size=2g,mode=1777                   # Dashboard → Playback → Transcode path = /transcode
    volumes:
      - /mnt/nvme/appdata/jellyfin/config:/config      # metadata + SQLite DB on NVMe
      - /mnt/nvme/appdata/jellyfin/cache:/cache        # image cache warm on NVMe
```

Jellyfin settings: **Transcode path** `/transcode` (RAM). Keep trickplay off for
on-demand libraries (trickplay generation would download the whole file from Usenet).

### rclone (NVMe second tier)

```sh
rclone mount nzbdav: /mnt/remote --allow-other --vfs-cache-mode full \
  --cache-dir /mnt/nvme/rclone-cache \
  --vfs-cache-max-size 200G --vfs-cache-max-age 48h --vfs-cache-min-free-space 20G \
  --vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M --buffer-size 64M --vfs-read-ahead 256M \
  --dir-cache-time 30s --poll-interval 0
```

The VFS cache lives on the NVMe mirror, not in RAM: it has to hold whole films that are being pre-warmed (a remux
needs hours of evening lead time), which RAM cannot. The head store sits in front of it for the first seconds.

### NzbDav

- 20 connections is enough for the median line (≈ 190 Mbps sustained); more only helps read-ahead, never the start.
- **Adaptive start** (modelled in the simulation): a thin line (evening p10) starts 3–4× faster when only ~3 articles
  are in flight until the first frame, instead of every connection reading ahead and splitting 22 Mbps twenty ways.
  If your NzbDav version has a per-stream connection limit, keep it low (≈ 4) and let the global pool be 20. (Whether
  NzbDav exposes such a setting is unverified.)

### ZFS ARC (kept library on `tank`)

TrueNAS with 22 GB gives ARC ~16–18 GB. Heads of kept 4K files read once (by a play or the BFF) stay in ARC; no extra
tuning is needed beyond leaving L2ARC on the 500 GB NVMe for metadata + MFU data.

## Precompute at import (status)

| Item | Status |
|---|---|
| PlaybackInfo / media probe | Jellyfin probes at import; the BFF caches PlaybackInfo responses (RAM, 10 min) |
| Head + tail of candidates | BFF head store (this document) |
| Trickplay | off for on-demand (it would read the whole file); on for kept libraries |
| Keyframe index / chapters | from Jellyfin's probe (chapters) and the MKV Cues (read from the RAM tail); no separate index is built |

## The client side of the start path (round 6)

What happens between pressing Play and the first frame, after the round-6 pass (measured before → after with
`scripts/ttff.mjs`, see BENCHMARKS.md):

| Step | Before (round 5) | Now |
|---|---|---|
| Play focused ≥ 600 ms on the title page | pre-warm request for On-demand titles only | also a **hint** for Ready titles (head + tail into the RAM store, PlaybackInfo computed for this device), and the player and **hls.js** chunks are loaded |
| Play pressed | player chunk → `/api/play` → only then `import('hls.js')` | hls.js already loading in parallel with `/api/play` |
| `/api/play` in the BFF | ledger check → PlaybackInfo → media segments, one after the other | PlaybackInfo, the ledger check, media segments (and the live channel's now/next) **in parallel**; a direct play never waits for the ledger; still exactly one PlaybackInfo per Play (contract-tested) |
| Is the start of the file local? | only the RAM head store counted | RAM head store, else **rclone's VFS cache metadata** (`RCLONE_VFS_META_DIR`) — an NVMe-warm head plans at once instead of waiting ~0.6 s for the first ingest measurement |
| While the NAS measures | nothing on the client | the `<video>` element already opens the stream (header, first cluster, decoder init) hidden, and simply starts playing |
| Local file / lower-quality choice | one warm-status round trip | none |
| First bytes of a cold direct play | `bytes=0-` passed to Jellyfin as is (rclone opens a whole-file read) | the BFF asks for **0–2 MB first**, then the rest as soon as half of it has arrived; the browser still sees one 206 (`FIRST_RANGE_MB`, contract-tested byte-exact) |
| Connection to the BFF | same origin: already warm | same origin: already warm; the packaged TV app (BFF on `http://<nas>:8095`) gets a `<link rel=preconnect crossorigin>` on the Play dwell |
| Audio | Jellyfin's default track (often TrueHD, i.e. a conversion on the TV) | the best track this device plays as is, sent as `AudioStreamIndex` — on the S95 the DD+ Atmos (or AC-3) track when the file has one, so no audio conversion and no transcode start-up |

Direct play stays first everywhere: Chrome/Safari get the progressive file (no playlist/segment round trips); HLS
(fMP4, or TS for Tizen) only when Jellyfin has to remux or transcode. The stream proxy is same-origin with the app, so
the browser's connection to it is already warm (keep-alive); the RAM head store answers the first ranges. Upstream,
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
