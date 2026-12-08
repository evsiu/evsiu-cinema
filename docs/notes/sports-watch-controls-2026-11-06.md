# Sports Watch stage: sound and player controls (2026-11-06)

Report: "On the sports page, the watch page: the stream should have volume and a play bar on it. You can't hear it at all."

## In 3 lines
- The Sports hub's Watch stage (`web/src/pages/sportsStage.tsx`) showed a **tile preview** (`PreviewVideo`) that was hard-muted by design (`muted`, `volume = 0`, `muted` attribute) and had no controls at all.
- The stage now plays **with sound at the saved volume** and carries one glass control bar: play / pause, live scrub with the DVR window, volume slider + mute, audio-track switch, full screen (opens the full player, which has quality and captions).
- If the browser refuses audible autoplay the picture starts muted, a "Tap to unmute" badge shows, and the first key / click / tap unmutes at the saved level.

## Root cause (proved by reading the code; see the e2e section for what was run)
1. `web/src/pages/sportsStage.tsx` (the Watch view) renders `<PreviewVideo>` from `components/livePreviews.tsx`.
2. `PreviewVideo` is the Live-strip / time-rail tile player. It sets `v.defaultMuted = true; v.muted = true; v.volume = 0`, adds the `muted` attribute and renders `<video muted>`. Nothing ever unmutes it, and the stage had no control bar. So there was never any sound, whatever the volume setting.
3. It was not a codec problem. The server does not strip audio from previews: `trimMasterToTile` (server/src/live/livestart.ts) keeps the `#EXT-X-MEDIA` audio groups and only cuts the video ladder; live playback is requested with AAC stereo (`server/src/upstream/jellyfin.ts` transcoding profile `AudioCodec: 'aac'`, `MaxAudioChannels: '2'`); `-an` appears only in thumbnail / still / break-detect ffmpeg jobs. The full-screen Player (`/play/:channel?channel=1`, reached by "Watch full screen") already had volume, mute, audio picker and a scrub bar. The stage was the only silent surface.
4. Not the cause: the Live strip and the time rail also use `PreviewVideo` and stay muted tiles on purpose (they are small hover pictures). Those are unchanged.

## The fix
- `components/livePreviews.tsx`: `PreviewVideo` takes an optional `sound` prop. Without it nothing changes. With it: the element starts at the stored level, tries an audible `play()`, falls back to muted on `NotAllowedError` and calls `onBlocked`, hands the element and hls.js to the bar (`onMedia`), keeps a 60 s back buffer so the scrub bar has a window.
- `components/StageControls.tsx` (`useStageSound`, `StageBar`) and `styles/watch-controls.css`: the bar, the always-visible sound badge (`70%`, `Muted`, `Tap to unmute`, `No audio from this stream`), media keys.
- `player/watchControls.ts`: the rules, unit tested (`tests/unit/zk-watch-controls.test.ts`).
- `pages/sportsStage.tsx`: wires the hook, the bar and the `sound` prop (4 lines).

### Volume
Same value the main player uses: `localStorage evsiu.cinema.player.volume = {v, muted}` (this device) mirrored to the profile settings `playerVolume` / `playerMuted` after 400 ms. Element level uses the main player's taper (`playerGain`, v^1.5). A stored `0` that is not marked muted reads as 50, so the stage never starts silent unless the person muted.

### Autoplay policy
1. Try an audible play at the saved level.
2. Refused: start muted, badge turns into a white pulsing "Tap to unmute".
3. First `keydown` / `pointerdown` / `touchstart` anywhere lifts the mute (and re-plays inside the gesture). A mute the person chose is never lifted by a key press.

### Keys
- D-pad: the bar is two focus rows under the picture (scrub row, control row). Scrub: Left / Right seek 10 s, OK = back to live, Up / Down leave. Volume slider: Up / Down change the level (the main player's convention), Left / Right leave. OK on the speaker mutes.
- Media keys while the stage is on screen: MediaPlayPause / Play / Pause (also keyCodes 179, 415, 19), MediaRewind / FastForward (412 / 417), AudioVolumeUp / Down / Mute and Tizen 447 / 448 / 449, and `m`.
- Mouse: hover reveals the bar; wheel over the volume changes it. Touch: a tap on the picture raises the bar for 4 s; the badge is always there.

### No-audio detection
After 5 s of real, audible playback, `webkitAudioDecodedByteCount === 0` (Chromium / WebKit) or an empty native `audioTracks` list shows "No audio from this stream" with **Retry** (new session) and **Switch audio** (when hls.js lists more than one track) and posts one `stage-no-audio` entry to `/api/client-log` (channel, decoded bytes, track count, level audio codecs, breadcrumbs). Engines with neither signal say nothing (no guess).

## What this does not do
- Quality and captions are not in the stage bar. The stage is a tile-sized rendition (720p-class cap); the full-screen button opens the full player, which has both.
- Only the stage got sound. The time-rail and Live-strip tiles stay muted.

## Needs a real-device audio check
Everything below was run only in headless Chromium with the mock reel; none of it proves sound reaches a speaker.
- Fire TV (WebView Chromium 85): audible autoplay vs the muted fallback; `webkitAudioDecodedByteCount` exists; Up / Down on the slider; remote media keys.
- Samsung Tizen (and LG webOS): same, plus whether 447-449 reach the page; the tile path uses hls.js or the native engine, not AVPlay.
- iPad / iPhone Safari: native HLS (`audioTracks`), muted-first policy, `touchstart` unmute, the hardware volume still wins on iOS (the app level multiplies it).
- A real sports channel with multiple audio renditions (switch button) and one with none (the detection path, never exercised against a real silent feed).

## Tests run (mock / headless Chromium)
- Unit: `tests/unit/zk-watch-controls.test.ts` (16). Full `npx vitest run`: 279 files / 3830 tests pass. `npm run typecheck`, `npm run lint:compat` clean. `b9-budget` passes.
- E2E `e2e/zk-watch-controls.spec.ts` (6): bar + slider + mute + play/pause + scrub present; `muted=false`, `volume=0.512` for a saved 64 %; decoded audio bytes > 0 on the stage; other tiles stay `muted, volume 0`; mute / slider write `evsiu.cinema.player.volume`; refused autoplay gives the `tap` badge and any key unmutes; a person-set mute stays; Fire TV UA: media keys, volume key step, arrow-key walk play -> mute -> slider (Up raises 5) -> full screen -> scrub.
- Regression: r28-player 6/6, r35-mini-player 1/1, r42-live-previews 9/12 (see below).
- Failing both on this branch and on a clean `rel-zj` build (not caused by this change): r42 phone / iPhone / refused-muted (the Live page star step times out), b5-app-layout tv1080 (`home .bt-title` clipped), c8-player.live (a click times out). cursor.spec TV tests flip between runs on both builds (the full Player's skip-segment button gets the cursor); b5 tv720 passes.
