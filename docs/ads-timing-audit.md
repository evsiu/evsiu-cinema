# Ad timing precision audit

Scope: `shared/ad-breaks.ts`, `web/src/player/Player.tsx` (ads section), `web/src/player/AdBreak.tsx`, `web/src/player/ads.ts`,
`server/src/ads/adtrack.ts`, `server/src/ads/scte35.ts`, `server/src/live/livehls.ts` (`tagSegments`, `markAdSegments`).

## 1. How break positions are chosen

### VOD (films, episodes)
- Pre-roll (films and episodes only): `settings.adsPre` (Off/On, one ad) before the picture starts (`adHold` keeps the video paused).
- Mid-rolls: `planBreaks()` once per `dur` change. Target every `everyMin` minutes (setting, or `suggestEveryMin`: 8 / 12 / 25 min by running time).
  Each target is moved onto the nearest seam (chapter start or `Commercial` segment start) within `min(240 s, every/3)`; never in the
  first 5 or last 5 minutes, never before an Outro minus 30 s; points inside Intro/Recap/Outro/Preview (+-2 s) move to `endSec + 3`;
  points closer than 60 % of the spacing to the previous one are dropped. Values are rounded to whole seconds.
- Trigger: a 500 ms `setInterval` compares `video.currentTime` with the plan (`dueBreak`, 8 s window). A point passed by more than
  8 s counts as taken (a seek past it skips it).

### Live
- Channel-marked breaks (the ONLY ads on a live channel, see section 6): hls.js `LEVEL_UPDATED` hands every fragment's tag list to
  `cueFromTags` (CUE-OUT, CUE-OUT-CONT, CUE-IN, DATERANGE SCTE35-OUT/IN, relay tag `EXT-X-EVSIU-AD`); `adSpans` (`shared/ad-spans.ts`,
  ported to `AdCues.spans` in Kotlin) turns them into spans on the player clock, and a 50 ms poll of `video.currentTime` starts the
  cover when the playhead enters a span and stops it when it leaves. The cover starts when the first ad fragment *plays*, not when it is
  loaded, and a viewer who tunes in during a break joins it at once.
- Channels with SCTE-35 only in the TS: `AdTracker.mark()` reads each segment once, follows out/in across the window and tags ad
  segments `EXT-X-EVSIU-AD`. Pluto-style stitched ads are tagged by URL pattern (`markAdSegments`).
- Channels with no markers: **no ads** (section 6). There is no pre-roll on tune-in and no clock break any more.

## 2. What happens at the end of a break

| Case | Behaviour |
|---|---|
| VOD / pre-roll | Main video is paused (`v.pause()`) at the trigger; `resumeMain()` calls `play()` from the same `currentTime`. No seek, so **no overlap and no skipped content**. |
| Live, channel-marked | Main video keeps playing muted, hidden on TV. Cover ends on CUE-IN, on the first non-ad fragment (`frag` mode), or after announced length + 4 s. Content resumes exactly at the segment edge, nothing is skipped (the live picture never paused). |
| Live, abrupt end | The ad is cut at once (main video restored first, then a 250 ms fade of the ad over it), so no real content is covered. |

## 3. Defects

### Fixed in this change (with tests in `tests/unit/ads-timing.test.ts`)
1. **Pre-roll repeated after every audio/subtitle switch and every recovery.** Each `startPlayback` creates a new `playSessionId`, and
   `VideoPlayer` is keyed on it, so `preDone` (a ref inside it) was reset. `takenBreaks` was reset the same way, so a session that
   resumed within 8 s after a taken mid-roll point showed that break a second time. Now `AdMemory` lives in `PlayerPage` and is passed
   down; keyed by item id so the next episode starts clean.
2. **SCTE-35 segmentation_descriptor misparsed whenever `delivery_not_restricted_flag = 0`.** The parser skipped an extra 8 bits, so
   `segmentation_duration`, UPID and `segmentation_type_id` were read from the wrong offset: breaks were missed or got a wrong length.
   The five delivery bits are present in both flag states.
3. **SCTE-35 component loop skipped 49 bits per component instead of 48** (`component_tag` 8, reserved 7, `pts_offset` 33).
4. **`planBreaks` could land inside the next blocked stretch.** After moving a point out of a Recap it was not re-checked against an
   Intro that starts right behind it (ad inside the intro). Now it clears consecutive blocks.
5. **Failing ad files spun forever in a live break** (`count 0` appends a new ad on every `onError`, and each new ad prefetches the
   next). `AdBreak` now gives up after three consecutive failures. (Not unit-tested: component behaviour; covered by tsc/lint only.)

### Open (not fixed; need a design decision or real stream data)
1. **(FIXED, see section 5)** ~~SCTE-35 `pts_time` / `pts_adjustment` are ignored.~~ `AdTracker` puts the break at the segment that *contains the message*.
   Cue messages normally precede the splice point by several seconds, so the ad cover can start 1-2 segments early and show less of the
   content than intended. Fix needs the segment's PTS (from the TS PES header) compared to `pts_time + pts_adjustment`.
2. **Whole-segment granularity at the end.** With a announced length, the break ends when `left <= 0.5` at a segment boundary, so with
   10 s segments a 15 s break covers 20 s (up to one segment minus 0.5 s of real content is covered). Inherent to segment-level
   tagging unless the player seeks inside the segment.
3. **VOD break starts up to ~0.5 s (poll) late, plus rounding.** The 500 ms interval fires after `currentTime >= p`; plan values are
   `Math.round`ed (a chapter at 600.6 becomes 601). The picture is paused a fraction past the seam, never before it.
4. **Seek just past a point (within 8 s) triggers the break** instead of counting it as skipped, contradicting the code comment.
   `dueBreak` has no notion of "jumped" vs "played through"; would need the previous tick's time.
5. **A 3 s+ main-thread stall on a TV can push playback > 8 s past a point** and silently drop that break.
6. ~~Clock-based live break pauses the live video.~~ Gone: there is no clock break on live any more.
7. **Live break can outlive the channel's break if the ad list is cold.** `startBreak` awaits `getAds()` once; if the CUE-IN arrives
   before it resolves, `setAdStop(true)` is reset by `setAdStop(false)` and the ad plays until the length timer. Rare (needs a
   multi-second `/api/ads`).
8. **`AdTracker` can store a wrong "enter" state** for a segment when the read budget (5 s, 4 parallel) ran out and an unread
   segment's events were missing while later segments were already recorded. Self-heals when the segment slides out; only visible
   with slow origins.
9. **`ads=1` playlist rewrite and the player's `FRAG_CHANGED` cover both depend on hls.js**; Safari's native player never covers
   channel breaks (documented in `hls.ts`).

## 5. Splice-accurate timing (SCTE-35 PTS)

Design, end to end:

1. **Parse** (`server/src/ads/scte35.ts`): `parseSpliceInfo` now returns `ptsSec` = `splice_time().pts_time + pts_adjustment` (33-bit,
   90 kHz, seconds) for splice_insert (program splice, not immediate) and time_signal (the descriptor events share the command's
   time). Immediate splices have no `ptsSec`. `segmentStartPts(ts)` reads the PTS of the first video PES (any PES as fallback) of a
   segment: that is the clock `pts_time` is on. `ptsDelta` compares two values across the 33-bit wrap.
2. **Place** (`server/src/ads/adtrack.ts`, `placeEvent`): an event goes to the segment whose first-picture PTS is the last one <= the
   splice PTS, with the offset into it. A splice beyond the last visible segment covers nothing yet (it is applied when the playlist
   grows). With no timestamps (no PES PTS readable) it falls back to the segment carrying the message, as before.
3. **Announced length** counts from the splice (`left = duration + offset`), not from the start of the segment.
4. **Expose**: the relay already passes `EXT-X-CUE-OUT/IN`, `EXT-X-DATERANGE` and `EXT-OATCLS-SCTE35` through untouched (it only
   rewrites URI lines) and skips tracking when they are present. For TS-only SCTE-35 it tags segments
   `#EXT-X-EVSIU-AD[:OFFSET=<s>][,END=<s>]`; OFFSET = the splice lies that many seconds into this (first ad) segment, END = the break
   ends that many seconds into this (last) segment. Plain `#EXT-X-EVSIU-AD` (no PTS available) is unchanged.
5. **Client** (`web/src/player/ads.ts` `cueFromTags`, `Player.tsx` `onCue`): `startOffset` (relay OFFSET, or a DATERANGE
   `START-DATE` minus the segment's `PROGRAM-DATE-TIME`) delays the cover start by that long after the segment starts playing;
   `endOffset` ends it inside the last segment. No offsets -> exactly the previous behaviour (cover at segment edge); no cues at all
   -> clock break as before.

6. **fMP4 / CMAF (`server/src/ads/emsg.ts`)**: playlists with `EXT-X-MAP` carry SCTE-35 as ISO-BMFF `emsg` boxes (scheme
   `urn:scte:scte35:2013:bin`, v0 and v1). `parseEmsgBoxes` is a pure top-level box walker; the box timing is authoritative (v0:
   `presentation_time_delta` after the start of the segment holding it; v1: absolute `presentation_time`, both over the box's
   `timescale`), the section's own `pts_time` is dropped. A segment's start is the video traf's `tfdt` over the `mdhd` timescale of
   the init segment (`parseInit`, fetched once per init URL; without an init the emsg timescale stands in, CMAF requires them equal).
   The tracker then runs the same placement/offset/END pipeline as for TS. There is no probe (an emsg exists only in cue-carrying
   segments), so every new fMP4 segment of an ads-wanted channel is read once (they are in the segment cache anyway). TS behaviour is unchanged.

Remaining limits: end of an announced-length break is still rounded to a segment edge when no `in` event carries a time; a v0 emsg in a
segment without a `moof`/`tfdt` cannot be dated and falls back to the segment carrying it; `FRAG_CHANGED` is the playhead's segment, so a hidden-tab throttled timer can start the
cover late.

## 6. Precise live ads (branch `ads-precise`)

### What the real streams carry (measured on the NAS, 2026-11-03)
- **CNN** (`CNNFAST_GB` on CloudFront, and the alternate `p13.usnlive.com` feed): the media playlist has only `EXT-X-TARGETDURATION`,
  `MEDIA-SEQUENCE`, `DISCONTINUITY-SEQUENCE:0`, one `PROGRAM-DATE-TIME` and `EXTINF` lines. No CUE-OUT/IN, no DATERANGE, no
  DISCONTINUITY. The TS PMT lists only `0x1b` (video) and `0x0f` (AAC), no `0x86` SCTE-35 PID. PTS, SPS, ADTS and PIDs are continuous
  across a whole ad break (the ads are stitched upstream into one constant-bitrate stream). **CNN carries no machine-readable break
  signal.** The breaks look different in each feed (full-screen letterboxed ads with a small bug and a "CNN.com" strip on the FAST feed,
  squeeze-backs in a window with an animated frame on the USN feed), and a visual detector gave a false positive on a plain studio frame
  of the real feed, so it is not a trigger either. Per the rule "never fake alignment": **no ads run on CNN-like channels.**
- **Cheddar**: `#EXT-X-CUE-OUT:DURATION=120` on a 4.004 s segment, then `#EXT-X-CUE-OUT-CONT:ElapsedTime=4.004,Duration=120,SCTE35=...`
  on every following segment, then `#EXT-X-CUE-IN`.
- **LiveNOW from FOX**: `#EXT-X-CUE-OUT:119.987`, `#EXT-OATCLS-SCTE35`, `#EXT-X-ASSET`, `#EXT-X-CUE-OUT-CONT:...ElapsedTime=108.675,Duration=119.987,...`
  and three `#EXT-X-CUE-IN` on a 0.7 s segment (the 6.0 s segment is split 5.3 + 0.7 at the splice, so the break ends 5.3 s into it).
- **CBS News Los Angeles**: `#EXT-X-DISCONTINUITY` + `#EXT-X-CUE-OUT:140.007` on a 5.005 s segment.
- **Pluto-style channels** (MTV Spankin' New, CBS News New York): the relay tags the stitched-in ad segments `#EXT-X-EVSIU-AD` by URL pattern.
- NBC (`ELE_RATING`/`ASSET` only), Fox Business, CNN International, CNN Originals, CNN en Espanol, ABC News Live, Newsmax: nothing.
- **Lead time**: the CUE-OUT sits on the first ad segment and the player plays about five segments behind the live edge, so the tag is
  known 20-30 s before the break is on screen.

### Why the ad played at the start and missed the real break
1. `adsPre` defaulted to 1 and a live tune ran `claimPreRoll` / a pre-roll: an ad on every tune, signalling or not.
2. `adsEvery` raised a "clock break" on quarter-hour marks, unrelated to the channel's own breaks.
3. A pre-roll or clock break has no "before" frames, so the old `detectAdBox(during, before)` could never find a window: the ad went
   full-screen over the border, bugs and lower-thirds (and on a TV the web player also hides the main video).
4. The old "outside the window must be still before and during" proof rejected real squeeze-backs, whose frame is animated chrome.
5. A channel with no signalling (CNN) never entered the cover-on-tags mode at all.

### What changed
- **Live ads exist only as covers of the channel's own marked breaks** (web `Player.tsx`, native `LiveAdPlanner`). No pre-roll, no
  clock break. A break already running on tune is joined at once at the right position (`ElapsedTime`/`Duration` of CUE-OUT-CONT are
  parsed into `elapsed`/`total` so the announced end stays right).
- **Back to back until the break ends**: no count anywhere (settings `adsPre` is Off/On for films only, `adsEvery` is films only; the
  `count`/`everyMin`/`pre` fields are gone from the live spec). `AdBreak` pre-picks the next ad, never repeats the previous one, also
  across breaks (`lastShown`); a single-ad folder repeats.
- **Abrupt end**: the main video and its sound are restored the moment the span ends; the ad then fades out over 250 ms (none on TV).
- **Ad box needs no "before" frames** (`shared/ad-box.ts` `detectAdBox(during)`, Kotlin `AdBox.detect(during)`): adaptive density
  threshold, motion inside the window and a bounded amount outside it, 2 of the last 3 measurements must agree (`confirmBox`/`AdBox.confirm`),
  repeated every 6 s through the break. Windows far from 16:9 (letterbox bands, columns) show the whole ad (`contain`) instead of cropping it.
- Tested against real frames of the FAST feed (`tests/fixtures/ad-frames/real-cnn-frames.json`) and a synthetic copy of the USN squeeze-back
  with animated chrome (identical generator in TS and Kotlin tests).

### Compatibility
No `ads:2` flag was needed: the new web sends `ads: {list, overLive: true}` only. An installed app reads the missing `pre`/`everyMin` as 0
and so runs only the covers, which is the new behaviour. A new app ignores `pre`/`everyMin` from an older web. A web player without a
signalling channel simply never starts a break.

### Needs a device
Fire TV `PixelCopy` returning real frames of the video surface and the box placement on a real squeeze-back; the 250 ms fade; and
break alignment on Cheddar / LiveNOW / CBS LA / Pluto channels on the real stick.

> Update: a conservative picture-based detector for the two CNN feeds exists since branch `break-detect`; see docs/ads-break-detection.md (measurements, limits, `BREAK_DETECT` switch).
