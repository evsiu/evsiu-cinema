# Settings: best picture, best audio, speed, efficiency — every service and every device

What `evsiu-setup apply` sets (marked **set by CLI**), what you set by hand on devices (**by hand**), and why.
Every row says whether it rests on a **fact** (F, with the source) or a **judgment** (J, with the reason); **V** marks
things that are documented but could not be verified on Edison's hardware from this sandbox (menu names differ between
S95 model years and firmware).

## 0. The chain, end to end

```
                    ┌ Play now  (default) ─ Radarr/Sonarr ─ 4K WEB-DL, HDR10+, DD+ Atmos ─────────┐
Seerr request ──────┤                                                                            ├─► Jellyfin ─► device
                    └ Best quality (4K server) ─ Radarr-4K/Sonarr-4K ─ UHD remux, TrueHD Atmos / DTS:X ┘

S95 (Tizen app)  : HEVC 4K HDR10 / HDR10+ direct play · DD+ Atmos bitstream over eARC → Vizio 5.1.4   ← Play now lane
Shield TV Pro    : HEVC 4K HDR10 (+ DV base layer → HDR10) · TrueHD Atmos / DTS-HD bitstream → TV → eARC ← Best lane
phone / browser  : direct play when the codec fits, else QSV HEVC/H.264 transcode, ≤ 8 Mbps away from home
```

Facts the whole design rests on (given in the round-7 brief, consistent with the app's device profiles in
`shared/quality/`): the S95 is a **4K** panel (no 8K decode), apps on it **cannot bitstream TrueHD**, it has **no DTS**
and **no Dolby Vision**; it does HDR10, **HDR10+** and HLG. The Vizio is a **5.1.4** Atmos soundbar on **eARC**. The
Shield is the lossless player. So: HDR10+ + DD+ Atmos is the best the TV can do by itself (Play now), lossless object
audio needs the Shield (Best quality, "Send to Shield").

## 1. Jellyfin server (Jellyfin 12.2, set by CLI)

### Transcoding (`/System/Configuration/encoding`)

| Setting | Value | F/J | Reason / source |
|---|---|---|---|
| Hardware acceleration | **Intel QuickSync** (`qsv`), device `/dev/dri/renderD128` | F | i5-1235U = Alder Lake Iris Xe (Gen 12); Jellyfin docs, Intel HWA page |
| Hardware decoding | H.264, HEVC, MPEG-2, VC-1, VP8, VP9, **AV1**; HEVC 10-bit, VP9 10-bit, HEVC RExt 8/10-bit on; **12-bit RExt off** | F | AV1 decode from Gen 12 Tiger Lake; 10-bit HEVC from Gen 9.5 (Jellyfin docs). MPEG-2 = ATSC antenna. 12-bit RExt is not decoded by Gen 12 |
| Prefer OS native VA-API decoders | **on** | F | Jellyfin docs: "must be checked" for Dolby Vision. *Changed from `config/jellyfin-server.md` (which said off)* |
| Hardware encoding | on; **Intel low-power H.264 and HEVC encoders on** | F | Linux "supports two modes only on Gen 12 ADL+ by default"; ADL-P has `enable_guc=3` by default (Jellyfin docs). `host-tuning.sh` writes `enable_guc=3` explicitly anyway (J: a kernel default change must not silently drop LP mode) |
| Allow HEVC encoding | on | J | TV, Shield, Apple devices take HEVC; keeps 10-bit when no tone mapping is needed |
| Allow AV1 encoding | **off** | F | AV1 encode starts with Arc / Meteor Lake (Jellyfin docs) |
| Tone mapping | VPP **on** (cheapest, Linux-only), OpenCL **on** as fallback, algorithm **BT.2390**, mode/range auto | F/J | Jellyfin docs: VPP "lower power consumption", OpenCL more tunable; BT.2390 is the ITU reference curve |
| Transcode path | **`/transcode`** = 2 GB tmpfs | J | segments never wait on disk; bounded by Jellyfin's 8 GB container limit (MEMORY.md) |
| Throttling | on, after 180 s | J | ffmpeg stops racing ahead once the client has 3 min — cooler iGPU, room for a 2nd stream |
| Segment deletion | on, keep 720 s | J | the tmpfs cannot hold a whole film's segments |
| Encoder preset / CRF | auto / H.264 23, HEVC 28 | J | defaults; full re-encodes are rare (direct play first) |
| Max muxing queue | 2048 | J | remuxes with many audio tracks |
| Deinterlacing | **BWDIF**, double rate | J | ATSC 1080i locals → 60p for sports |
| Subtitle extraction on the fly | on | J | text subs become WebVTT; image subs are drawn by the app, never burned in unless chosen |
| Stereo downmix | Dave750, boost 1 | J | only stereo clients; Dave750 keeps dialogue forward |
| Encoding threads | auto (−1) | J | |

### Server (`/System/Configuration`)

| Setting | Value | F/J | Reason |
|---|---|---|---|
| Internet streaming bitrate limit | **16 Mbps** | F/J | T-Mobile upload ~18 Mbps median (round-6 measurements); the app also caps each profile at 8 Mbps away |
| Resume: min % / max % / min duration | 5 % / 90 % / 300 s | J | matches the app's progress ledger (> 90 % = watched) |
| Quick Connect | on | J | TV / Shield sign-in without typing a password |
| Metrics | off | J | not used |
| Slow response warning | on, 500 ms | J | surfaces NzbDav/FUSE stalls in the log |
| Parallel image encoding | 2 | J | i5-1235U: keep 8 cores for ffmpeg + the stack |
| Trickplay | HW accel + HW encode on, key-frames only, 320 px, 10 s, 10×10 tiles, 1 thread, BelowNormal | J | cheap tiles from key frames, iGPU-encoded; only generated for *kept* libraries |

### Libraries (`/Library/VirtualFolders`, set by CLI)

| Library | Path | Profile |
|---|---|---|
| Movies / Shows | `/mnt/media/movies`, `/mnt/media/tv` | on demand |
| Movies · Best quality / Shows · Best quality | `/mnt/media/movies-4k`, `/mnt/media/tv-4k` (= `LIBRARY_4K_PATHS`) | on demand |
| Sports | `/mnt/media/sports` | on demand |
| Kept movies / Kept shows / Recordings | `/mnt/media/keep/{movies,tv}`, `/mnt/media/recordings` | keep |

| Option | On demand | Keep | F/J | Reason |
|---|---|---|---|---|
| Trickplay extraction (+ during scan) | **off** | on | F | reading a file to make trickplay downloads the whole file from Usenet ([docs/playback.md](../docs/playback.md#pre-warming-and-eviction)) |
| Chapter image extraction | **off** | on (scheduled task, not during scan) | F | same |
| LUFS loudness scan | **off** | off | F/J | reads the whole audio stream; only useful for music |
| Real-time monitoring | **off** | off | F | inotify does not work on NFS or FUSE; Radarr/Sonarr/Sportarr *Connect → Jellyfin* refresh after each import instead. *`config/jellyfin-server.md` said on; the later analysis in docs/playback.md said off — off is right* |
| Media segment provider "Intro Skipper" | **disabled** | enabled | J | fingerprinting reads the first ~25 % of every episode's audio = a Usenet download per episode. *jellyfin-server.md said on for everything; README says off for on demand* |
| Embedded titles / extras titles / episode infos | off | off | J | release names in tags are noise |
| Save local metadata / trickplay with media | off | off | J | keep NFO/trickplay out of the symlink folders |
| Subtitles: skip if embedded / if audio matches, save with media | on | on | J | |
| Metadata | en / US, TMDB | | J | the BFF's TMDB index needs TMDB ids |

### Live TV / DVR (set by CLI when the `.env` values exist)

| Setting | Value | F/J | Reason |
|---|---|---|---|
| Tuner | HDHomeRun at `HDHOMERUN_URL`, HW transcoding on, stream sharing on | F | Docker bridge networking cannot do HDHomeRun's UDP broadcast discovery — the tuner must be added by IP |
| iptv-org channels | `IPTV_ORG=on`: Cinema probes iptv-org's public streams daily and gives Jellyfin one playlist (`/iptv/playlist.m3u`, key-guarded) | C | free live TV; ~80% of links answer, dead ones are dropped; guide via optional `IPTV_EPG_URL` |
| FAST channels | M3U `FAST_M3U_URL` from FastChannels (`fast` profile), 4 "tuners" | J | free ad-supported channels without Sling |
| Guide | Schedules Direct (lineup id) for OTA, XMLTV (FastChannels feed) for FAST | J | SD is the reliable OTA guide (paid); FastChannels exports XMLTV |
| Recording path / padding | `/mnt/media/recordings`, pre 60 s, post 300 s, NFO + images saved | J | sports overrun |

### Plugins
Intro Skipper (repository added, package installed, **restart Jellyfin once**: `docker compose restart jellyfin`). **V**:
whether a Jellyfin-12 build of Intro Skipper is published in its repository at the time you run it; the CLI only warns
if not.

## 2. Devices (by hand)

### Samsung S95 (77", QD-OLED, Tizen) — **V** for menu names (they move between the B/C/D/F model years)

| Setting | Value | F/J | Reason |
|---|---|---|---|
| Picture Mode (films, series) | **Filmmaker Mode** | F/J | disables motion smoothing, sharpening and color "enhancement"; mastering white point (UHD Alliance) |
| Picture Mode in a bright room | Filmmaker Mode + **HDR10+ Adaptive** (ambient-light aware HDR10+) | J | as Edison specified; keeps the HDR10+ dynamic metadata, adapts to daylight |
| Auto HDR Remastering | **off** | J | fakes HDR from SDR; we have real HDR10/HDR10+ versions |
| Contrast Enhancer / Picture Clarity (motion) | off / off (or Custom, blur 0–2, judder 0) | J | no soap-opera effect; 24p stays 24p |
| HDR Tone Mapping | Static (or "Active" in a bright room) | J | Static follows the mastering metadata; Active brightens |
| Color Tone / Color Space / Gamma | Warm2 / Auto / BT.1886 0 (SDR), ST.2084 0 (HDR) | J | Filmmaker defaults; reference targets |
| Brightness Optimization / Eco | off | J | constant picture, no ambient dimming in a dark room |
| Game Mode / Auto Game Mode (ALLM) | off for video | J | Game Mode skips processing the film modes rely on |
| **Input Signal Plus** on the Shield's HDMI port | **on** | F | Samsung requires it for 4K HDR / 4:2:2 12-bit from an external player |
| Sound Output | **Receiver (HDMI-eARC)** | F | the Vizio is on eARC |
| HDMI-eARC Mode | **Auto** | F | |
| Digital Output Audio Format | **Pass-Through** | J | the TV forwards the original DD+ Atmos bitstream untouched (Auto may re-encode) |
| Dolby Atmos Compatibility (HDMI eARC) | **on** | F | lets sources send Atmos to the TV for eARC passthrough |
| Audio delay | 0 | J | lip sync is the soundbar's job (eARC carries the latency) |
| Network | Wi-Fi 6 (5 GHz, 80 MHz) **if** the TV sees ≥ −60 dBm; else Ethernet | F/J | the TV's Ethernet port is 100 Mbps (README); a 4K remux peaks above that; good Wi-Fi 6 is faster. Verify with the app's network check |

### Vizio 5.1.4 soundbar (eARC) — **V** for exact menu names
| Setting | Value | F/J | Reason |
|---|---|---|---|
| Input | HDMI eARC, CEC on | F | volume from the TV/Shield remote |
| Virtual:X / DTS Virtual:X, Night mode, Dialogue enhance | off for movies | J | native Atmos/DTS:X must reach the drivers unprocessed |
| Up-firing / rotating Elevate drivers | Auto (up for Atmos) | J | |
| Channel levels / distance | calibrate once with test tones; rears +1…+3 dB in a large room | J | |
| Firmware | latest | J | eARC/MAT fixes ship in firmware |

### NVIDIA Shield TV Pro (wired) — the lossless lane
| Setting | Value | F/J | Reason |
|---|---|---|---|
| Resolution | 4K 59.94 Hz | J | UI at 60, films switch (next row) |
| **Match content frame rate** | **On** (Always) | J | 23.976 stays 23.976 → no judder; costs a 1–2 s blank at start |
| **Match content dynamic range** | **On** | J | HDR only for HDR content; SDR stays SDR |
| HDR formats | HDR10 (Shield has **no HDR10+**; DV content falls back to its HDR10 base on the S95) | F | Shield supports HDR10 + Dolby Vision, not HDR10+ — so HDR10+ titles look best in the TV's own app |
| Surround sound / formats | Manual: Dolby Digital, DD+, Dolby Atmos, **Dolby TrueHD**, DTS, DTS-HD, DTS:X | J/V | TrueHD Atmos over the TV's eARC works from an HDMI source; **verify DTS** through this TV with a DTS-HD sample: if it is silent, untick the DTS formats and the server converts DTS to E-AC-3 |
| Jellyfin Android TV app | Player ExoPlayer; audio **passthrough/bitstream** for AC-3, E-AC-3, TrueHD (+DTS if the test passes); refresh-rate switching on; max bitrate Auto | J/V | the app hands the bitstream to the Shield; menu names vary by app version |
| AI upscaling | off for 4K sources, "Basic" for 1080p | J | |
| Network | **Ethernet** (gigabit) | J | remux peaks 100+ Mbps |

### Phones, tablets, browsers
| Setting | Value | F/J | Reason |
|---|---|---|---|
| evsiu Media | default device profiles (`shared/quality/`) | — | the app sends what the device decodes; the server only transcodes what it must |
| Jellyfin web/mobile (if used) | max bitrate Auto at home, ≤ 8 Mbps away; "Prefer fMP4-HLS" on | J | the upload is 18 Mbps for the whole house |
| Away from home | **Tailscale**, never the Cloudflare tunnel for video | F | the BFF blocks video through the tunnel (`TUNNEL_STREAMING=block`; Cloudflare terms + upload) |

## 3. Acquisition (set by CLI unless noted)

### Radarr / Radarr-4K / Sonarr / Sonarr-4K
| Setting | Value | F/J | Reason |
|---|---|---|---|
| Quality profiles | Recyclarr, round-6 `config/recyclarr.yml`: *Play now (WEB 2160p)* (HDR10+ boost, DD+ Atmos), *Best quality (Remux 2160p)* (TrueHD Atmos > DTS:X > …), *8K (optional)* | F | TRaSH ids checked by the app's unit tests (contracts/trash-ids.json) |
| Download client 1 | **NzbDav** as SABnzbd, `nzbdav:3000`, priority **1**, category movies / movies-4k / tv / tv-4k — or **AltMount** as SABnzbd, `altmount:8080`, URL base `/sabnzbd` when `USENET_BACKEND=altmount` | F | NzbDav's setup guide; AltMount v0.3.2 source (`app.Use("/sabnzbd")`); Usenet is the fast lane |
| Download client 2 | **qBittorrent** at `gluetun:8080`, priority **2**, same categories | J | fallback when Usenet has nothing |
| Delay profile | Usenet preferred, Usenet delay 0, torrent delay **10 min** (regular) / **60 min** (4K), bypass if highest quality | J | give Usenet a head start without making "Play now" wait long; remuxes are pre-warmed hours ahead anyway |
| Media management | hardlinks on, propers/repacks *prefer and upgrade*, media info on, import extras (srt,ass,ssa,sub,idx,sup), delete empty folders, no recycle bin, rescan after refresh *after manual*, no chmod | J | hardlinks keep kept torrents seeding without a 2nd copy (same NFS export); no Repack/Proper custom formats in the round-6 config, so "prefer and upgrade" is the right switch (TRaSH: set "do not prefer" only when those CFs are used); NzbDav imports are symlinks, a recycle bin would only collect symlinks |
| Naming | TRaSH **Jellyfin** schemes (`[tmdbid-…]` / `[tvdbid-…]` folders), colon *smart*, multi-episode *prefixed range* | F | TRaSH-Guides `docs/json/*/naming` @14a41666; Jellyfin matches the id tags |
| Completed download handling | on, re-download failed (incl. interactive), check every 1 min (Radarr) | J | NzbDav "finishes" in seconds |
| Connect → Jellyfin | Emby/Jellyfin (MediaBrowser), update library on import/upgrade/rename/delete, no notifications | F | replaces real-time monitoring (which cannot work on NFS/FUSE) |
| Tags | `prewarm`, `evsiu-keep` | F | the BFF and the Maintainerr rules (MAINTAINERR.md) |
| Authentication | Forms, *disabled for local addresses* (`*__AUTH__*` env) | J | LAN convenience; Tailscale/remote must log in |
| API keys | pre-seeded via `RADARR__AUTH__APIKEY` etc. | F | Servarr reads `Radarr:Auth:ApiKey` from the environment (src/NzbDrone.Host/Bootstrap.cs `Configure<AuthOptions>(GetSection("Radarr:Auth"))`) |

### Sportarr
Root `/mnt/media/sports`; NzbDav (native **NZBdav** client type) priority 1 + qBittorrent priority 2, category `sports`;
Jellyfin connection; Prowlarr sync through the **Sonarr** application type with categories 5000/5040/5045/5060
(F: Sportarr docs, integrations/prowlarr.md — native Prowlarr support is still in review). **By hand**: leagues/teams.

### Prowlarr
FlareSolverr proxy (`http://flaresolverr:8191/`, 60 s, tag `flaresolverr`); apps Radarr, Radarr 4K, Sonarr, Sonarr 4K,
Sportarr, *full sync*. Every torrent indexer gets **Minimum Seeders 3** (raised if lower or unset, never lowered; `prowlarr.minSeeders` in `desired.json`) so a dead swarm is skipped instead of stalling Play. **By hand**: your indexers (tag Cloudflare-protected ones `flaresolverr`).

### NzbDav (v0.6.4, settings via its backend API)
| Setting | Value | F/J | Reason |
|---|---|---|---|
| Provider | `USENET_HOST`:563 TLS, **20 connections**, pooled | F/J | RAM-CACHE.md: 20 fill the 223 Mbps median line (≈190 Mbps sustained) |
| `usenet.max-download-connections` | 20 (default would be min(pool, 15)) | J | use the whole pool for streaming + queue |
| `usenet.streaming-priority` | 80 (default) | F | streaming wins 80 % of contention with queue processing (ConfigManager.cs) |
| `usenet.article-buffer-size` | default 40 articles (~28 MB per stream) | J | read-ahead per stream; left at default |
| Import strategy | **symlinks**, mount dir `/mnt/remote/nzbdav`, library dir `/mnt/media`, repairs on | F | NzbDav setup guide |
| WebDAV | user `rclone`, password hashed by NzbDav, read-only enforced | F | |
| Radarr/Sonarr instances + queue rules | all four; the 13 rules from NzbDav's guide | F | NzbDav docs/setup-guide.md |
| **Maintenance status** | **the project is archived/unmaintained** (README notice); v0.6.4 includes the 2026-03 auth-bypass fix | F | see deploy/README.md for the fork / AltMount options |

### rclone mount (compose `rclone` service)
| Flag | Value | F/J | Reason |
|---|---|---|---|
| `--vfs-cache-mode full`, `--cache-dir /cache` (NVMe XFS) | | F | needed for seeking; README decision |
| `--vfs-cache-max-size 200G --vfs-cache-max-age 48h --vfs-cache-min-free-space 20G` | | J | holds whole pre-warmed remuxes for the evening line |
| `--vfs-read-chunk-size 32M --vfs-read-chunk-size-limit 32M` | | J | README; fixed chunks match NzbDav's article fetches |
| `--vfs-read-chunk-streams 4` | | J | 9 Dec 2026 live: a cold read of a 42 GB 4K file ran ~10 MB/s on one stream and ~32 MB/s on four, so seeks into unread parts of big 4K files took 4-23 s. Four chunks are fetched in parallel |
| `--buffer-size 64M --vfs-read-ahead 256M` | | J | README decision. NzbDav's guide suggests `--buffer-size 0M` to avoid double caching; 64 MB × open files is bounded anonymous memory (~0.5 GB, inside rclone's 2 GB limit) |
| `--dir-cache-time 30s --poll-interval 0` | | J | new imports appear within 30 s; WebDAV has no change polling |
| **`--links`**, **`--use-cookies`** | | F | **required by NzbDav** (symlinks; no re-auth per request — NzbDav setup guide). *Missing from the flags in docs/playback.md; added here* |
| `--allow-other --uid 568 --gid 568 --umask 002` | | F | other containers (568) must read the mount |

### qBittorrent (through Gluetun/Mullvad)
| Setting | Value | F/J | Reason |
|---|---|---|---|
| Network interface | **tun0** | F | kill switch #2 (Gluetun's firewall is #1); Gluetun's default `VPN_INTERFACE` |
| UPnP / random port | off / off | F | Mullvad removed port forwarding (Mullvad blog, 2023-05-29) — nothing to forward; UPnP on the LAN would be a leak path |
| Queue | 3 downloads, 5 uploads, 8 active, slow torrents not counted | J | |
| Seeding | ratio 1.0 or 24 h, then pause (Cleanuparr / *arr remove) | J | courteous on public trackers, bounded disk |
| Encryption / DHT / PeX / LSD | prefer / on / on / **off** | J | LSD is LAN multicast — pointless on tun0 |
| WebUI | password set by `seed` (PBKDF2), CSRF on, no localhost bypass | F | qBittorrent password.cpp |

### Seerr (v3.5.0)
Jellyfin via API key; library sync with **all** libraries enabled (regular + Best-quality → `status4k`); servers
*Radarr* / *Sonarr* (regular, default) and *Radarr 4K* / *Sonarr 4K* (4K server, default for 4K) with the Recyclarr
profiles; Sonarr: season folders, anime type for anime, **monitor new items: none** (J: pre-warm requests one season at
a time); minimum availability *released*. Roles: **family** = request + auto-approve on both lanes; **kids** = movie/TV
requests, no 4K, approval needed; **guest** = requests need approval. Default quotas 10 movies / 4 seasons per 7 days
(J). Region US.

### Maintainerr (3.30) — MAINTAINERR.md, set by CLI
Per on-demand library (Movies, Shows, both Best-quality libraries): **unwatched pre-warms** (Radarr/Sonarr tag
`prewarm` AND Jellyfin views = 0 AND added > 2 days ago) and **on demand** (tag ≠ `evsiu-keep` AND added > 30 days AND
last viewed > 30 days, OR never viewed). Action delete (= unmonitor + delete the symlink), 1 day in the collection,
*force Seerr* on so the title can be requested again.

### Bazarr, Cleanuparr, Recyclarr, FlareSolverr
Bazarr: Play-now Radarr + Sonarr, language profile English, providers Podnapisi (+ OpenSubtitles.com with an account);
**embedded-subtitles provider off** (J: it reads whole files through Usenet). Bazarr supports one Radarr and one Sonarr,
so Best-quality titles get subtitles only when their Play-now twin has them (J: acceptable — remuxes carry full subs).
Cleanuparr: queue cleaner every 5 min, 3 strikes for failed imports / errored / stuck metadata, private trackers ignored.
Recyclarr: daily cron + one manual `sync` after the first start. FlareSolverr: internal only.

## 4. Network

| Item | Value | F/J | Reason |
|---|---|---|---|
| NAS / LXC | wired to the Nighthawk; LXC on `vmbr0` with a DHCP reservation (.91) | J | "plug it in and it works": no per-app IPs, services by name |
| MTU | 1500 everywhere; Tailscale keeps its own 1280 | J | no jumbo frames on a consumer router; mismatches cost more than they gain |
| Split-horizon DNS | AdGuard rewrites `media.evsiu.com`, `jellyfin.evsiu.com`, `requests.evsiu.com` → NPM's LAN IP | F | SECURITY.md; video never leaves the house at home |
| Remote | Tailscale; check `tailscale netcheck` — on T-Mobile CGNAT a relayed (DERP) path is slow, prefer a direct connection | J | |
| Trusted proxy | `TRUSTED_PROXIES=<NAS_IP>/32` (NPM on TrueNAS) | F | *compose.example.yml used 172.16/12 and `LAN_CIDRS=192.168.1.0/24` — wrong for this network (<LAN_SUBNET>)* |
| Cloudflare | tunnel → NPM only (no direct routes); Cloudflare Access on every tunnel host; video blocked | F | hard-won lesson (scrutiny.evsiu.com); SECURITY.md |

## Sources
- Jellyfin docs, Intel hardware acceleration: https://jellyfin.org/docs/general/post-install/transcoding/hardware-acceleration/intel
- Mullvad, "Removing the support for forwarded ports" (2023-05-29): https://mullvad.net/en/blog/2023/5/29/removing-the-support-for-forwarded-ports
- NzbDav setup guide (nzbdav-dev/nzbdav@0c7d8e21 docs/setup-guide.md) and backend/Config/ConfigManager.cs
- TRaSH-Guides/Guides@14a41666 (naming, profiles); Recyclarr schema @f381ee0f (round 6)
- Servarr `Bootstrap.cs` / `ConfigFileProvider.cs` (env API keys), `*Settings.cs` (download-client and connection field names)
- Sportarr docs/integrations/prowlarr.md, docs/APPLICATION_API.md @66bbf979
- qBittorrent `src/base/utils/password.cpp` (release-5.2.4), WebUI API wiki (5.0)
- Proxmox forum: iGPU passthrough into unprivileged LXC (device passthrough, render gid): https://forum.proxmox.com/threads/solved-igpu-passthrough-into-unprivileged-lxc.158325/
