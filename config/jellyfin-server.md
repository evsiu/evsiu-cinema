# Jellyfin server settings (10.11, i5-1235U iGPU)

What evsiu Media expects from Jellyfin for fast starts, the best audio and sane 4K/8K handling. Paths are Jellyfin's
dashboard (Dashboard → …). The app never asks Jellyfin to transcode unless the device can't play the file: every play
sends the device's own profile (shared/quality/profile.ts), and the BFF picks the audio track itself
(`AudioStreamIndex`, shared/quality/audio.ts).

## Hardware: getting the iGPU to Jellyfin

The i5-1235U has Intel Iris Xe (Alder Lake, Gen12 Xe-LP). Jellyfin runs in the media VM, so the iGPU must reach the VM:

- **Proxmox**: pass the iGPU to the media VM — either the whole device (`hostpci0: 0000:00:02.0,pcie=1`; the host then
  has no console) or an SR-IOV virtual function with the `i915-sriov-dkms` module on host and guest (12th gen
  supports SR-IOV; it is out-of-tree and unverified on this box).
- **Docker** (media VM): `devices: [/dev/dri:/dev/dri]` and `group_add: ["<render gid>"]` (`getent group render`).
- Check with `docker exec jellyfin /usr/lib/jellyfin-ffmpeg/vainfo --display drm --device /dev/dri/renderD128`:
  the list must include `VAProfileHEVCMain10` and `VAProfileAV1Profile0` under `VAEntrypointVLD` (decode) and
  `VAEntrypointEncSliceLP` (low-power encode).

## Playback → Transcoding

| Setting | Value | Why |
|---|---|---|
| Hardware acceleration | **Intel QuickSync (QSV)** | full Gen12 decode/encode path |
| QSV device | `/dev/dri/renderD128` | |
| Enable hardware decoding for | **H264, HEVC, MPEG2, VC1, VP8, VP9, AV1, HEVC 10bit, VP9 10bit, HEVC RExt 8/10bit** (not 12bit) | Gen12 decodes HEVC 10-bit and AV1 up to 8K; MPEG-2 is the antenna's codec |
| Prefer OS native DXVA or VA-API hardware decoders | off | QSV decoders on Linux |
| Enable hardware encoding | on | |
| Enable Intel Low-Power H.264 / HEVC hardware encoder | **on** (both) | LP (VDEnc) is the fast path on Alder Lake; on by default on recent Linux kernels with GuC/HuC firmware |
| Allow encoding in HEVC format | on | the TV and Apple devices take HEVC; keeps 10-bit HDR when tone mapping isn't needed |
| Allow encoding in AV1 format | **off** | Alder Lake has no AV1 encoder (Arc / Meteor Lake and later) |
| Enable VPP tone mapping | on | Intel's fixed-function HDR→SDR, cheapest path; used only for SDR-only clients |
| Enable tone mapping (OpenCL) | on, algorithm **BT.2390** | fallback for what VPP can't do (e.g. Dolby Vision profile 5) |
| Transcode path | **`/transcode`** (tmpfs, 2 GB — RAM-CACHE.md) | segments never touch the NVMe, and starting a transcode doesn't wait on disk |
| Enable throttling | **on** | after the client has enough buffered, ffmpeg slows down — less heat, more headroom for a second stream |
| Throttle after (seconds) | 180 | |
| Enable segment deletion | **on**, keep 720 s | the 2 GB tmpfs can't hold a whole film's segments |
| Encoder preset | auto | |
| H.265 / H.264 CRF | defaults (28 / 23) | only for the rare full transcode |
| Max muxing queue size | 2048 | remuxes with many audio tracks |
| Deinterlacing method | **BWDIF**, "Double the frame rate when deinterlacing" **on** | ATSC 1.0 locals are 1080i (KTVK, KPNX): 60i → 60p for sports |
| Enable fallback font / subtitle extraction on the fly | on / on | text subtitles become WebVTT for the player; image subtitles are drawn by the app (never burned in unless asked) |

Audio (same page): **Allow audio passthrough of DTS / TrueHD** is about Jellyfin's own clients — evsiu Media's device
profiles decide per device. **Downmix audio boost** 1, **stereo downmix algorithm** "AC-4" (only for stereo
clients): the standard Lo/Ro weights, the same as the app's own sidecar fold-down, so a title is equally loud on every
stereo device. Boost 2 plays about 6 dB hotter with peaks over full scale (clipping); Dave750 is 3 dB quieter.

### 8K

There is no global "max resolution" in Jellyfin: the client's DeviceProfile decides. evsiu Media caps Width/Height at
the panel (3840×2160 for the S95 and other UHD TVs, 7680×4320 only for an 8K panel — shared/quality/caps.ts), picks the
4K version when a title has both, and labels the rest ("8K file on a 4K screen — the NAS is scaling it down", with
"Play the 4K version"). Gen12 QSV *decodes* 8K HEVC 10-bit and AV1; whether the i5-1235U sustains a real-time 8K → 4K
HDR transcode (with tone mapping) is **unverified** — assume it does not, and keep 4K versions for 4K screens
(config/seerr.md, config/recyclarr.yml).

## Playback → Streaming / Resume

| Setting | Value |
|---|---|
| Internet streaming bitrate limit | 16 Mbps (the upload is 18 Mbps; evsiu also caps per profile) |
| Minimum resume percentage / maximum / minimum duration | 5 % / 90 % / 300 s (matches the app's resume rule) |

## Live TV

- Tuner: HDHomeRun (auto-discovered) — **Allow hardware transcoding** on, **Import favorites only** as you like.
- M3U (FastChannels): set **Simultaneous stream limit**; the BFF closes live streams on stop (`POST /LiveStreams/Close`).
- Guide: Schedules Direct (or XMLTV).
- DVR: recording path on `tank` (e.g. `/mnt/media/recordings`), **Pre-padding 1 min, post-padding 5 min** (sports run
  long), **Save recording NFO** on.
- Deinterlacing comes from the transcoding settings above (BWDIF, double rate).

## Libraries (the on-demand ones on the AltMount/rclone mount)

- **Trickplay**: off for on-demand libraries (it would read every file from Usenet); on for kept libraries.
- **Chapter images**: off for on-demand libraries.
- **Real-time monitoring**: on for the AltMount mount path, so a fresh import flips to "Ready" within a poll.
- **Media segments** provider (intro/credits): on; the BFF fetches segments in parallel with PlaybackInfo.
- Metadata: TMDB provider ids on (the BFF's TMDB index).

## Checking

`Dashboard → Activity`: a play from the app shows **Direct playing** for files the device takes as is, **Direct
streaming (audio transcoding)** for TrueHD/DTS on the TV, and never a video transcode for a 4K HDR10/HDR10+ file on the
S95. `GET /api/admin/headstore` (admin) shows the BFF's head store and PlaybackInfo cache hits.
