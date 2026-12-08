# Player and A/V sync: defects (audit 2026-12)

How it was measured: `.github/workflows/av-sync.yml` builds 7 synthetic clips (`tests/av-sync/clips.sh`: a white flash and a 1 kHz
beep at the same instant every 2 s, covering 23.976/24/25/29.97/59.94 fps, H.264/HEVC, AC3/E-AC3/AAC/TrueHD/DTS, MKV and MPEG-TS,
a late-starting audio track and two languages), runs a real Jellyfin 10.11 in Docker plus the BFF's audio sidecar, and measures every
path a player can take (`tests/av-sync/run.ts`: flashes by `signalstats`, beeps by `silencedetect`). The job fails if any served path
is more than 20 ms off. Runs referenced below are GitHub Actions runs on `claude/project-thread-ebxklq`.

## Before / after (worst offset per path, ms; + = audio late)

| path | before | after | how checked |
|---|---|---|---|
| Jellyfin HLS as sent, played by MSE (web, Fire TV, Tizen) | −84 (AC3 23.976), −83 (E-AC3), −80 (AAC), −69 (TrueHD), −68 (TS) | 0 to 1.4 (BFF bakes the edit lists into the fragments) | av-sync 47667761804, 47679536767 |
| sidecar audio + Jellyfin video, from start | −45 to −64 | −3 to +1.4 | same runs |
| sidecar after a seek (7:13) | up to −64 | −1 to 0 | same runs |
| Jellyfin's own converted audio after a seek | +351 (AC3), +821 (DTS), +339 (late-start) | not served any more: every play where Jellyfin converts the audio uses the sidecar, built at Jellyfin's channel count | run 47679536767, rows marked "not served" |
| TrueHD after a seek | +911 | 0 | 47667761804 |
| language switch at 3:00 | −52 (TS clip) | the −52 was the range's last mark, where the range ends (offsets `[0,0,0,0,0,0,0,-52]`): a measurement artifact, harness fixed in `marks.ts` | 47679536767 printed the offsets; the re-run is NOT verified yet (GitHub Actions stopped starting jobs: billing) |
| DTS 59.94 clip, every path | +11 | +11 | the source file itself measures +11 (direct play row): the clip, not the pipeline |

## Defects

| ID | file:line | goal | severity | fix | test |
|---|---|---|---|---|---|
| AV-1 | server/src/app.ts (HLS proxy), server/src/playback/fmp4.ts | lips match on every web / TV player | S1 | MSE ignores MP4 edit lists, so Jellyfin's fMP4 played its B-frame delay and AAC priming as an offset (−69 to −84 ms). The BFF rewrites each fragment's timeline (`trackEdits`, `dropEdits`, `shiftTracks`, `alignToVideo`) so every player, edit-aware or not, gets the same result. | tests/unit/fmp4.test.ts; av-sync rows "jf hls via BFF" |
| AV-2 | server/src/playback/fmp4.ts (shiftTracks) | no crash on Jellyfin's negative start times | S1 | Jellyfin writes a negative 64-bit `tfdt`; it was read unsigned and threw RangeError. Read and written signed. | fmp4.test.ts "signed tfdt round trip"; av-sync 47659797310 crashed, later runs pass |
| AV-3 | server/src/playback/audiohls.ts | the audio sidecar lines up after a seek | S1 | Always input-seek (`-ss` before `-i`), no `-copyts`, `aresample` with `first_pts=0` and hard compensation from 10 ms; the fragment shift accounts for the AAC priming per rendition (ffmpeg's HLS fMP4 writes no priming edit, so 1024 samples = 21.3 ms are assumed for AAC). | audiohls.test.ts; av-sync sidecar rows |
| AV-4 | server/src/playback/play-latency.ts (multiAudioGate) | Jellyfin's late converted audio is never what plays | S1 | Jellyfin's audio conversion starts 0.34 to 0.82 s late after a seek. The gate now sends every play where Jellyfin would convert the audio (not only multi-language ones) to the sidecar. | tests/unit/client-class.test.ts (copy vs conversion, 5.1) |
| AV-5 | server/src/playback/audiohls.ts, server/src/catalog/catalog.ts | 5.1 stays 5.1 through the sidecar | S2 | The sidecar was always stereo. It now encodes at the channel count Jellyfin would have sent (capped at 6) and says so in the master playlist (`CHANNELS`). | audiohls.test.ts; av-sync 47667761804 |
| AV-6 | tests/av-sync/marks.ts | the A/V gate measures only real beeps | S3 | Two artifacts: a `silence_end` where a range simply ends was read as a beep (−560 to −630 ms, then −52 ms). A beep now counts only when the silence after it was seen too. | av-sync run after ee24392 (NOT verified: Actions billing) |
| AV-7 | (reverted) | language switch lead-in | n/a | Tried starting a sidecar job one segment early; it made seeks −580 to −630 ms off (run 47675583929), so it was reverted (3714200). Recorded so nobody retries it. | av-sync 47675583929 |

Not done: the 2-hour drift run (`workflow_dispatch` with `seconds=7200`) has not run; GitHub Actions stopped starting jobs.
