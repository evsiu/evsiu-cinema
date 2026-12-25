# Native player parity (Android TV / Fire TV app vs the web player)

Branches `feat-native-parity` (VOD parity), `feat-native-live` (live TV, touch, chapter list; on top of it) and `feat-native-gaps` (the remaining gaps: live captions, Start over / Record / guide refresh / logo, phone layout + PiP + swipes, sleep timer, sound adjustments, PGS audit). The native app (`clients/android-tv`) is a WebView around the web app; **Play** hands a
BFF session to `PlayerActivity` (Media3 ExoPlayer) through `window.evsiuNative.play(spec)` (`web/src/native/handoff.ts`).
Everything that is not the video itself (browse, title page, Prepare screen, profile, settings) stays web.
Progress/stop events flow back as `window.__evsiuNativeEvent` and are reported to the BFF by the web app.

Legend: **HAVE** = equivalent exists, **PARTIAL** = exists with a gap, **MISSING** = absent. "Before" is `integration`
`acd8a1a`; "Now" is this branch. Priority = value to the owner (P1 daily use, P2 regular, P3 rare / niche).
`[dev]` = written without a device or Android SDK (CI compiles it, never run on hardware): see "Not verifiable" at the end.

Where the logic is pure it lives in `clients/android-tv/core` (plain Kotlin, tests in `core/src/test`, run with
`GRADLE_HOME=/opt/gradle-8.14.3 clients/android-tv/core/localtest/run-local-tests.sh`).

## Parity table

| # | Web player feature | Before | Now | Prio | Notes |
|---|---|---|---|---|---|
| 1 | Direct play + HLS playback, resume position, start/progress(10 s)/pause/stop reports | HAVE | HAVE | P1 | `ProgressClock`, `PlayerEvents` |
| 2 | Audio passthrough (AC-3 / E-AC-3 JOC / TrueHD / DTS-HD) | HAVE (better than web) | HAVE | P1 | ExoPlayer `AudioCapabilities`; Info panel says "passthrough" or "decoded" |
| 3 | HDR10 / HDR10+ / HLG / Dolby Vision | HAVE (better than web) | HAVE | P1 | decoder to display; Info panel shows the transfer |
| 4 | Frame-rate matching | HAVE (web cannot) | HAVE | P1 | `Surface.setFrameRate` (12+), display modes below; Info panel toggle |
| 5 | Resume prompt ("Resume / Start over") | PARTIAL | HAVE | P1 | Native asked whenever `startSec > 5`; the web asks only if Settings → ask-resume and not arriving by Next/Start over. `handOffToNative` now takes `askResume` from the same condition (`afterStart`). |
| 6 | Skip Intro / Recap / Preview / Credits segments | PARTIAL | HAVE | P1 | Native also showed a Skip button for `Commercial` markers; the web does not. `Segments.active` now ignores them. Outro with a next episode = "Next Episode" |
| 7 | Up-next card + 10 s autoplay countdown, "Watch credits", Settings → autoplay next | PARTIAL | HAVE `[dev]` | P1 | Before: jumped at the end of the file, no card, ignored the setting. Now `UpNext`/`UpNextController` (credits start = Outro segment, else a late "credits" chapter, else last min(40 s,10 %)); card with Play now / Watch credits; Back dismisses; countdown pauses with the picture; autoplay off = no card and no advance at EOF |
| 8 | "Still watching?" after N autoplayed episodes | MISSING | HAVE `[dev]` | P2 | Streak counted in `bridge.ts` (`nativeStreak`), sent as `prefs.stillWatching`; native pauses and asks (Keep watching resets the streak) |
| 9 | Next episode button / key; `flow=1` navigation | PARTIAL | HAVE | P1 | Native opened the next episode without `flow=1`/lane so the web could show Resume? for it. Now `&flow=1[&lane=]` |
| 10 | Previous episode | MISSING | HAVE `[dev]` | P2 | `spec.prev`; button, Previous key and MediaSession; within the first 5 s = previous episode, later = previous chapter / restart (`TransportRules.previous`) |
| 11 | Trick-play thumbnails on scrub | MISSING | HAVE `[dev]` | P1 | `TrickplaySpec.tile` (same maths as `shared/resume.ts trickplayTile`) + `TrickplayLoader` (sprite sheets from the BFF proxy, same-origin only, RGB_565, ~40 MB LRU, next sheet prefetched) + `TrickplayView` (glass frame, time, chapter). Label only until the sheet arrives; also when the server has no trickplay |
| 12 | Chapters (names, ticks on the bar) | MISSING | HAVE `[dev]` | P3 | Ticks on `ScrubBar`, chapter name in the scrub preview, Previous goes to chapter start, and (`feat-native-live`) a Chapters button (shown with 2+ chapters) opening a list panel with times; the panel scrolls when long. Still no dedicated chapter-jump key (Previous covers going back) |
| 13 | Subtitles: external VTT/ASS, embedded text, on/off, per-profile default language | HAVE | HAVE | P1 | Ordinal matching of embedded tracks by language (`SubtitlePick`) |
| 14 | Subtitle size / style (Settings small/medium/large, plain/shadow/box) | PARTIAL (one fixed look) | HAVE `[dev]` | P2 | Profile settings are sent as `prefs.subtitleSize/Style`; "Text size" item in the subtitles panel (stored on the device, wins over the profile) |
| 15 | PGS (bitmap) / ASS rendering | PARTIAL | PARTIAL `[dev]` | P3 | `feat-native-gaps` audit: embedded PGS/DVB in a direct-played file is rendered by Media3 and **is listed** in the subtitles panel; selecting it used to do nothing (the BFF gives PGS tracks a URL, so the old ordinal count, which only counted URL-less tracks, never found the container track). Now `SubtitlePick.embeddedOrdinal` counts all tracks of the language in index order, and a track that is not in the stream (a transcode has no PGS) turns text off and says so. External sidecars: SRT arrives from the BFF as WebVTT (`Stream.vtt`), ASS/SSA as-is; both are side-loaded (`SubtitlePick.sideLoaded`). External PGS stays unsupported (bitmaps are only read from the container; burn-in sessions come from the BFF). **libass is not feasible natively**: it is a C library with no Media3 module and no Maven artifact; Media3's `SsaParser` draws ASS as styled text (colours, bold/italic, alignment; no karaoke, drawing commands or fonts), and the web keeps libass-wasm |
| 16 | Audio track pick (BFF choice, picker panel) | PARTIAL | HAVE `[dev]` | P2 | Native only applied the BFF's `audioIndex` and did nothing without one. `AudioPick.best` (port of `audioPick.ts`, extended: profile language, channels, TrueHD/DTS-HD/Atmos/DD+/DTS/DD/AAC rank, playable tracks only) now fills that gap using `prefs.audioLang` (effective title/profile language). Panel labels use codec + 5.1/7.1 |
| 17 | Info panel (what reaches TV/soundbar, quality path) | HAVE | HAVE | P2 | Better than web for passthrough/display facts |
| 18 | Playback speed | HAVE | HAVE | P3 | Cycle button 1 / 1.25 / 1.5 / 2 / 0.75× |
| 19 | Key mapping for Fire / Shield / Google TV remotes | HAVE | HAVE | P1 | `KeyMap`. Long-press acceleration 10 s → 30 s (≈1.5 s) → 60 s (≈4 s), ±10 min keys, Menu/Info, Captions, Audio-track key. Previous key now = `TransportRules` |
| 20 | Volume, audio focus, becoming-noisy pause | HAVE | HAVE | P2 | Focus via `setAudioAttributes(…, true)`, `setHandleAudioBecomingNoisy`. System volume (no in-player volume: the web's 0-100 slider is a browser concern) |
| 21 | Error recovery: retry, new session, fallback | MISSING | HAVE `[dev]` | P1 | Before: any error toasted and closed (web went "back"). Now `core/Recovery.kt` (port of `shared/player-recovery.ts`): network → retry in place 0.5/1/2 s, 401/403/404/410 or retries used up → `error{recover:"resession"}` → web `resession()` starts a new BFF session and **hands it back to native** (no Resume question); decode/format faults → one retry, then `recover:"web"` → H.264-only session in the **web player**; after 2 resession hand-backs without 10 s of healthy progress in between, the web player takes over (`bridge.ts` `MAX_NATIVE_FAULTS`). Old web builds ignore `recover` and just go back |
| 22 | Stall watchdog, long-pause re-session | MISSING | HAVE `[dev]` | P2 | 20 s without progress while wanting to play → retry → new session; resume after > 30 min (HLS) / 4 h (direct) pause → new session first |
| 23 | Quality governor (two stalls step the cap down, climbs back up, 10 min back-off) | MISSING | PARTIAL `[dev]` | P2 | `core/QualityGovernor.kt` is an exact port with tests, driven by rebuffers and `setMaxVideoBitrate`. Only acts on streams that expose ≥ 2 video renditions with known bitrates; BFF VOD transcodes are single-rendition today, so this matters once live channels play natively |
| 24 | MediaSession (lock screen / voice / remote media keys) | MISSING | HAVE `[dev]` | P1 | Platform `android.media.session.MediaSession` (no new dependency): title, duration, position, play/pause/seek/ffwd/rewind/prev/next/stop. "Alexa, pause/resume/skip" on Fire TV and the system now-playing on phones. Foreground key events are still handled first by the activity |
| 25 | Watching mini-player / dock that survives navigation | MISSING | MISSING | P3 | By design: the native player is a full-screen activity. Back returns to the web page |
| 26 | Live TV channels (channel bar, zapping, now/next, start over, record) | MISSING | HAVE `[dev]` (see 35-38) | P1 | (history of `feat-native-live`:) `feat-native-live`: native live HLS, compact channel bar (number, name, LIVE, now with progress, next), channel up/down (keys, buttons, Next/Previous on remotes without channel keys) with a 600 ms debounce. Start over, Record, the channel logo, guide refresh and captions came later (rows 35-38). Only when the app advertises `live:1` and the channel needs no venue overlay (and, in an app without `ads:1`, none of your ads; see row 28) |
| 27 | Live pause / timeshift window, "rejoin live" (`liveTimeshift.ts`) | MISSING | HAVE `[dev]` | P1 | `core/Live.kt` `LiveShift`: port of `liveResumeTarget` / `pauseTimeLeft` / `pauseNote`, window-clamped seeking, behind-live (8 s) and the Go live button; `BEHIND_LIVE_WINDOW` rejoins live |
| 28 | Your own ads on live: cover for the channel's own breaks only (relay `#EXT-X-EVSIU-AD`, CUE-OUT/IN, SCTE-35 date ranges), back to back until the break ends; no pre-roll, no clock break, no count, no Skip; ad box | MISSING (web-only by rule) | HAVE `[dev]` (`native-ads`, needs `ads:1`) | P2 | See "Ads on live" below. **In an app without `ads:1` a live session whose profile has ads on still stays in the web player.** Films and episodes get their pre-roll and mid-roll ads natively in an app that advertises `adsvod:1` (`native-ads2`). Channels without signalling (CNN) get no ads |
| 29 | Venue / sports overlay on live | MISSING | MISSING (by rule, final) | P3 | DOM/SVG overlay fed by the web app's game feed and accuracy gate. **A channel with a linked live game whose overlay would be drawn stays in the web player** (rule below). Why it is not native: see "Venue overlay: web-only" below |
| 30 | Prepare screen (searching / mounting / warming) | n/a | n/a | | Runs before the hand-off in the web app, unchanged |
| 31 | Audio effects (Enhance Dialogue / Reduce Loud Sounds) | MISSING | HAVE `[dev]` (API 28+, decoded audio) | P3 | Items at the end of the Audio panel. `core AudioFx.plan` maps the web graph to `DynamicsProcessing` (Dialogue: pre-EQ below 90 Hz -12 dB, 1.8-4 kHz +6 dB; Reduce Loud Sounds: limiter stage -30 dB, 10:1, 4 ms / 250 ms, +4 dB make-up = the web's 1.6x). Disabled with the web's reason on passthrough tracks and below Android 9 (hidden there). Choice stored on the device (`Prefs`), re-applied on every audio-session change. Shaping is an approximation: EQ bands are shelves, not the web's peaking filter |
| 32 | Sleep timer, Cast, watch party, PiP, stream-info export | MISSING | PARTIAL `[dev]` | P3 | **Sleep timer** (moon button, Off / End of episode|movie / 15 / 30 / 60 min, "Sleep in 12:30" pill; at expiry pause + toast; End-of-episode suppresses the up-next card and autoplay, like the web; live offers only the timers) and **PiP** (phones/tablets only, see 39) are native now. Cast, watch party and stream-info export stay web-only (Cast is not meaningful on the TV itself) |
| 33 | Gave-up diagnostics (`diagnoseStream`, `player-gave-up` client log) | n/a | PARTIAL | P3 | A native fault that falls back to the web player is logged by the web recovery path (`recoveryLog` step `new-session`, reason prefixed `native:`); the final give-up page still needs the web player to show it |
| 34 | Touch (phones / tablets): tap to show/hide, tap or drag on the bar, double-tap left/right, play/pause button | MISSING | HAVE `[dev]` | P2 | `feat-native-live`, no Leanback dependency. See "Touch" below. D-pad behaviour unchanged |
| 35 | Live closed captions (CEA-608/708) and a subtitle button on live | MISSING | HAVE `[dev]` | P2 | The subtitles button appears on a live channel once the player reports a supported text track; its panel is a Captions list (\"Captions CC1\", \"Captions (708 service 2)\", or the track's own name; `CaptionLabel`) with Off and Text size. Choosing one is remembered on the device and re-applied to the next channel (`Prefs.liveCaptions`); off otherwise. Media3's HLS extractor declares one CEA-608 channel when the playlist says nothing about closed captions, so Jellyfin/ffmpeg playlists without `CLOSED-CAPTIONS` should still expose CC1 **if the captions survive the relay's remux in the H.264 SEI**; that is the on-device question |
| 36 | Start over on live | MISSING | HAVE `[dev]` | P2 | Button next to Go live. With `livectl`: the programme's recording when the web app found one (`session.live.startOverId`; the app sends `startover`, the web navigates to `/play/<id>?restart=1` exactly like `LiveBar`, and hands the recording back through the same path as a zap). Otherwise (and in older web builds) inside the DVR window the relay serves: `LiveShift.startOver` seeks to the programme's start (`windowMs - (wall - start)`), or to the window's start with a toast when the programme began earlier; hidden when the window is under 30 s or you are already there |
| 37 | Record / Stop recording on live | MISSING | HAVE `[dev]` | P2 | Needs the sign-in the app does not have, so the app sends `record{programId,on,timerId}` and the web app calls `source.record` / `cancelRecording` (same calls and messages as `LiveBar`, `web/src/native/liveCtl.ts`), answering through `evsiuNative.liveUpdate()`; the app toggles its label on the answer and toasts the message. Only shown when the web app sent `live.ctl` and the programme has an id |
| 38 | Guide refresh and channel logo in the channel bar | MISSING | HAVE `[dev]` | P2 | `GuideRefresh`: the app asks (`guide`) 60 s after tuning, every 60 s, and as soon as the programme on screen ends (not more often than every 15 s). The web app fetches `getLiveGuide({hours:3})`, picks now/next by the wall clock (`guideSnapshot`) and answers with `liveUpdate`. The logo is `logoUrl` (the image proxy at `w=240`, no sign-in) loaded by `LogoLoader` (single thread, 4 MB LRU, same-origin only like `TrickplayLoader`); the channel name shows until it loads or when the logo is a printed one |
| 39 | Phones: portrait layout, picture-in-picture, display cutouts, brightness / volume swipes | MISSING | HAVE `[dev]` | P3 | See "Phones" below. TVs: nothing changes |
| 40 | Sleep timer, sound adjustments, PGS/ASS | | | | see 31, 32, 15 |
| 41 | Live TV volume boost on a TV (web: gain 1.7, about +4.6 dB behind a -10 dB / 3:1 limiter) | MISSING | HAVE `[dev]` | P2 | `AudioFx.liveBoostDb(live, tv)` feeds the same `DynamicsProcessing` limiter stage; decoded audio only, adds to the night-mode make-up gain |

## What was implemented on this branch

Core (pure Kotlin, 36 new tests, 68 total, all passing locally): `Trickplay.kt` (sprite math, chapters), `UpNext.kt`
(credits detection, countdown controller, Previous rule), `Recovery.kt` (policy, ExoPlayer error-code mapping, stall
watch), `QualityGovernor.kt`, `AudioPick.kt` (audio choice, labels, subtitle look), `PlaySpec.kt` (`trickplay`,
`chapters`, `prev`, `prefs`, new `PlayerEvents.RECOVER_*`).

App (`PlayerActivity`, `TrickplayView`, `TrickplayLoader`, `ScrubBar`, layout/strings, `Prefs`): scrub preview,
chapter ticks, up-next card, Still watching, Previous episode button, recovery with retries and fail-over events, stall
watchdog, long-pause re-session, governor wiring, MediaSession, subtitle size/style, audio pick fallback, Commercial skip.

Web (`bridge.ts`, `Player.tsx`, `tests/unit/native-bridge.test.ts`): extra spec fields (all optional, ignored by
older apps), `NativeHandoffOpts`, autoplay streak, `flow=1`/`restart=1` navigation, error fail-over
(`onFault` → `resession(…, toNative)`), resume prompt condition. All of it is inert when `window.evsiuNative` is absent
(tested).

Compatibility: app and server update independently. New app + old web: the new spec fields are absent, every default
reproduces the previous behaviour (autoplay on, no thumbnails, no Still watching), the `error` event has no `recover`
so old web code goes back. Old app + new web: unknown JSON fields are ignored; `recover` is never sent.

## Live TV (`feat-native-live`)

**Contract (all additive, old/new combinations stay safe).** The app advertises `window.evsiuNative.features()` = `"live:1,touch:1,chapters:1"` (see the later sections for the flags added since)
(`NativeBridge.FEATURES`). `bridge.ts` `hasNativeLive()` is true only when that list has `live:1`.

| Web | App | Result |
|---|---|---|
| new | old (no `features()`) | live goes to the web player exactly as before |
| old | new | the old web never hands over a live session (`s.live` returned false); nothing changes |
| new | new | live is handed over unless the rule below keeps it in the web player |

**When a live session stays in the web player** (`web/src/native/liveGate.ts`, `liveNativeBlock`, unit-tested; decided per channel, per play, and
again after every zap):

1. the app does not advertise `live:1`;
2. it is a tile preview (`session.preview`): those are `<video>` tiles inside the page (and the server caps them at `PREVIEW_MAX_BW`, a full-screen play is never capped);
3. **ads** (only while the app does **not** advertise `ads:1`): `settings.ads` and `adsOverLive` are both on (the cover of the channel's own breaks is the only ad on a live channel: `adsPre`/`adsEvery` are for films and episodes), which is the same predicate `Player.tsx` uses. With `ads:1` the native player runs them itself (next sections);
4. **venue overlay**: `session.live.game` is set and `venueWanted(game, sportsView, spoilerFree, now)` is true (the component's own predicate; it is false once the programme link expired, with spoiler-free mode, or with the profile's overlay mode `off`).

Everything else, including "ads switched on in Settings but not over live channels", plays natively. The native request adds `?ads=1` (so the relay tags the channel's
breaks) only when the app advertises `ads:1`, ads are on and the channel's own breaks are to be covered; otherwise the relay does not tag ad cues for it.

**Session lifecycle (BFF).** The BFF session is started by the web page as always (`startPlayback`), then handed over with `spec.live`
(channel id/number/name, now/next as epoch ms, the zapping lineup, `safeStart` = `liveSafeStart`). Events flow back like VOD: `start` on the first frame,
`progress` every 10 s (the keepalive that keeps the profile's screen in use), `pause`, `stop`. The web page reports them with `reportPlayback`
(ephemeral live sessions send start/progress/stop, as before). A stop closes the channel's Jellyfin live stream. Errors use the existing recovery
(`error{recover}` -> new session handed back to native, or the web player), except `BEHIND_LIVE_WINDOW`, which silently rejoins live (max 5 per healthy stretch).
Live is exempt from the long-pause re-session (the web player skips it as well); a playlist that ends counts as a stall (new session).

**Zapping without flicker.** Channel keys (CH+/-, Page Up/Down, +/-), the two buttons in the transport and, on remotes without channel keys, Next / Previous
move a highlight in the channel bar; after 600 ms of quiet (`ChannelZap`) the activity stops its stream, sends `stop` then `zap{channelId}` and shows "Tuning...".
`bridge.ts` navigates to `/play/<id>?channel=1` (same route as the web zap), the page starts the session and calls `play()` again; because `PlayerActivity` is
`singleTop` and in front, Android delivers that to `onNewIntent`, which swaps the session in place. If the new channel needs ads/venue the web player takes it and
calls `closePlayer()` so the waiting native player closes; if nothing arrives within 20 s the player closes with a toast.

**Playback details.** `MediaItem.LiveConfiguration` target offset 15 s (web: 5 segments), min 6 s, max 60 s, speed fixed at 1x (a speed change drops passthrough
and the web player is always 1x on live; a viewer who fell behind uses Go live). Initial bandwidth estimate 20 Mbit/s (web: `abrEwmaDefaultEstimate`);
`liveSafeStart` channels start on the lowest rendition (`setForceLowestBitrate`) and ABR is released after 12 s of clean playing. Tunneling is off for live.
The existing quality governor works on live masters (>= 2 renditions with bitrates). The stall watchdog follows the position in the stream
(window position + `positionInFirstPeriodMs`), because the position inside a sliding window barely moves while playing.

**Timeshift.** The bar is the DVR window the relay serves (`Player.duration`); the left label is "-m:ss" behind live (nothing within 8 s), the right "LIVE" or the
Go live capsule. Left/Right scrub (10 s, then 30 s, 60 s), touch scrub, +/-10 s and the media-session seek work inside the window (last second excluded).
Paused: the centre text becomes the web's pause note ("Paused, 12 s behind live. Resumes from here for about 20 s more"); resuming a spot that left the window rejoins live with a toast.

**Not native / differences.** (`feat-native-live` left Start over, Record, the logo, guide refresh and captions in the web player; `feat-native-gaps` moved them over, see "Live extras" below.)

## Touch (`feat-native-live`)

`PlayerActivity` has no Leanback dependency and no D-pad change. `dispatchTouchEvent` feeds `core/TapTracker`: one tap shows/hides the controls (delayed 300 ms to tell it from a
double tap), a second tap in the left third seeks -10 s, in the right third +10 s (keep tapping to add up, with a "+20 s" hint), in the middle plays/pauses. A tap outside an
open list closes it (not the resume question). Taps on the transport, a panel, Skip or the up-next card go to those views. The scrub bar takes a tap or a drag
(`ScrubBar.onTouchScrub`, same preview as the D-pad scrub, committed on lift) and is 44 dp tall on touch devices. The play/pause button was already clickable.
Orientation: `PlayerActivity` is `fullSensor` since `feat-native-gaps` (portrait layout, see "Phones"); system bars are hidden (swipe from the edge shows them briefly).
Only the scrub thumb keeps the ring + dot; no other styling was touched (another branch removes circle-in-circle elsewhere).

## Live extras (`feat-native-gaps`)

**Contract (additive).** `NativeBridge.FEATURES` = `live:1,touch:1,chapters:1,livectl:1,cc:1,pip:1,sleep:1,gestures:1,fx:1`. Only `livectl:1` (and, since `native-ads`, `ads:1`) matter to the web app
(`hasNativeLiveCtl()`); the others document what the build can do.

| Web | App | Result |
|---|---|---|
| new | old (no `livectl:1`) | the spec has no `live.ctl`/`logoUrl`/`startOverId`; the web never expects the new events |
| old | new | `live.ctl` is absent, so the app hides Record, never asks for a guide, and Start over uses only the DVR window; captions, sleep timer, PiP, swipes and sound work (they need no web help). An old web build would ignore the `guide`/`record`/`startover` events anyway |
| new | new | everything |

Web to app: `evsiuNative.liveUpdate(json)` (a `@JavascriptInterface`; `PlayerHub.liveUpdate` to the open activity on the UI thread): `{"type":"guide","channelId","now","next"}` and
`{"type":"record","programId","ok","recording","timerId","message"}`. App to web (new `PlayerEvents`): `guide`, `record`, `startover`. Programmes in the spec now carry `id`
and `timerId`. A Start over from a recording uses the zap hand-over: the app sends `stop`, then `startover`, shows "Starting over...", and `onNewIntent` accepts the next session
(a recording, so the activity switches from live to VOD in place); if the web player takes it instead, `closePlayer()` closes the waiting native player (same as a zap).

Pure logic (all in `core`, tests in `NativeGapsTests.kt`): `LiveShift.startOver`, `GuideRefresh`, `LiveUpdate.parse`, `SleepTimer`, `AudioFx`, `CaptionLabel`, `SwipeAdjust`, `Pip`,
`SubtitlePick.embeddedOrdinal/sideLoaded`. Web: `web/src/native/liveCtl.ts`, `tests/unit/native-live-ctl.test.ts`.

## Phones (`feat-native-gaps`)

- **Portrait**: `screenOrientation=fullSensor`. In portrait on a touch device the play cluster stays on top and the live actions + icon buttons move into a second, horizontally scrolling
  row; the panel spans the width, skip / up-next sit above the taller transport. Landscape and TVs keep the original one-row layout (nothing is moved unless a touch device is in portrait).
- **Picture-in-picture**: `supportsPictureInPicture`; a PiP button (touch devices where `FEATURE_PICTURE_IN_PICTURE` exists) and Home while playing enter PiP with the video's aspect
  (`Pip.aspect`, clamped to Android's 1:2.39..2.39:1). Controls are hidden in the small window; dismissing it stops playback as before. **Not automatic on TVs** (Home keeps stopping the
  stream and freeing the BFF screen); Fire OS builds without the feature skip it silently (no button).
- **Cutouts**: `layoutInDisplayCutoutMode=shortEdges` (API 28+), the picture fills the screen, the controls are padded by the cutout's safe insets.
- **Swipes**: a vertical drag that starts on the left half changes the window brightness, on the right half the media volume (`SwipeAdjust`: a full-height drag = 120 % of the range, up raises it),
  with a glass HUD (`Brightness 60%`). Ignored on devices with fixed volume and for drags that start on the controls or an open list; taps and double-taps are unchanged.

## Ads on live (`native-ads`)

**Contract.** `NativeBridge.FEATURES` now ends in `,ads:1`. `bridge.ts` `hasNativeAds()` is true only when that flag is present. `liveNativeBlock(session, settings, supportsLive, now, supportsAds)`
has the new last argument; with `supportsAds = false` (every older app, and every app outside the shell) it behaves exactly as before, so an old installed app keeps sending ad channels to the web player.

| Web | App | Result |
|---|---|---|
| new | old (no `ads:1`) | channels with the cover of their own breaks stay in the web player, as before |
| old | new | the old web never hands over an ad channel; nothing else changes |
| new | new (`ads:1`) | the channel is handed over with `spec.ads`; the web player is not involved (no web ads run) |

**Spec.** `spec.ads = { list: [{id,name,url}], overLive: true }` (the older `pre` / `everyMin` fields are no longer sent; an installed app reads them as 0 and the new app ignores them, so no `ads:2` flag was needed) (only for a live session, only when ads are on and the ads folder has files). `list` is `source.getAds()`
(fetched in `Player.tsx` `afterStart` next to the zapping lineup, 2.5 s cap; a cold list means no ads for that one play). `overLive` is always true when ads are sent. The stream URL gets `&ads=1`, so the relay (`adsWanted`) tags ad segments exactly as for the web player.
Ad files are the BFF's `/api/ads/file/<id>` (no sign-in, as for the page's `<video src>`); the app refuses any ad that is not on the chosen server's origin.

**What the app does** (`PlayerActivity` "your own ads" section; pure logic in `core/AdCues.kt`, `AdBreaks.kt`, `AdBox.kt`, 32 new tests in `AdsTests.kt`):

- **Reading the cues.** Media3 keeps every `#EXT...` line of the loaded media playlist (`HlsManifest.mediaPlaylist.tags`, in order, `#EXTINF` included). `AdCues.spans` groups them per segment, applies
  the web's `cueFromTags` (port of `web/src/player/ads.ts`: `EXT-X-EVSIU-AD[:OFFSET,END]`, `CUE-OUT[:DURATION]`, `CUE-OUT-CONT`, `CUE-IN`, `DATERANGE SCTE35-OUT/IN` with `START-DATE` against `PROGRAM-DATE-TIME`) and the
  same break rules as `Player.tsx` `onCue`: a break starts at the first cue / ad segment, `OFFSET` delays the cover into the segment (splice-accurate), tagged segments end it at the first clean one or at `END`,
  a bare CUE-OUT ends at the CUE-IN, and no break outlasts its announced length (300 s when none) + 4 s. The result is a list of spans in window milliseconds; the activity checks the playhead against them every 250 ms
  (the page's `FRAG_CHANGED` is the same moment: the segment under the playhead). A bare-CUE-OUT break whose first segment slid out of the live window is carried (`AdCarry`) until its bound.
- **Break** (`LiveAdPlanner`): the playhead inside a span (`overLive`) is covered until the span ends, nothing else starts one. Joining mid-break starts the cover at once. The tick is 50 ms (HUD 250 ms), the web's poll.
  Ads run back to back (`AdRun`: the next pick is chosen ahead, never the previous ad, also across breaks through `AdMemory.lastShown`); three failed ads in a row end the break (and the same span is not started again).
- **UI**: tag `Ad · 0:06`, the pill `Back to live in m:ss` (the channel announced its length) / `Back to live when the break ends`, a progress hairline, ads at 0.4 volume. No Skip, no count. Every key waits (volume keys work); Back leaves the player.
  At the end the channel (and its sound) is back at once and the ad fades out over 250 ms.
- **How it is drawn.** A second `ExoPlayer` plays the ad into a `PlayerView` on a **texture view** (no second hardware plane; the web needed to hide the channel's `<video>` on a TV for that reason). The channel keeps playing underneath;
  its audio renderer is disabled for the break (a passthrough track has no volume) and its captions hidden; it comes back exactly at the live position when the break ends, like the page's channel-marked breaks.
  The ad player takes no audio focus (it would pause the channel's player).
- **Ad box.** The ad starts in the window found for this channel last time (`Prefs.adGeo`), else on the whole screen. `AdSampler` needs no frames from before the break: it takes 8 `PixelCopy` frames (128 x 72) of the video surface during it,
  `AdBox.detect` (port of `shared/ad-box.ts detectAdBox`) finds the moving window, `AdBox.confirm` trusts it once 2 of the last 3 measurements agree, and the measurement repeats every 6 s through the break. `AdBox.frameRect/placed` lays it over the letterboxed picture; a window close
  to 16:9 crops the ad to fill it (`RESIZE_MODE_ZOOM`), any other shape (a letterbox band, a column) shows the whole ad (`RESIZE_MODE_FIT`). The bottom pill is hidden in a window. A surface that cannot be read leaves the ad full screen.

**Differences from the web player (please check).** None left in the list of the first `native-ads` round: marks, pre-fetch and film ads were added in `native-ads2` (next section). Still different on purpose: no L-bar squeeze-back (needs a Stick test, see `sports-ads.md` section 5); the stinger and the ad's fade run on `alpha` / translation views, not CSS.

## Ads, second round (`native-ads2`): sports parts, channel marks, next-ad prefetch, film ads

**Contract.** `NativeBridge.FEATURES` now ends in `,ads:1,adsvod:1`. `adsvod:1` = the app plays the ad before a film or episode and its mid-roll ads. The web (`bridge.ts` `hasNativeVodAds`, `vodAdsActive`, `nativeVodAds`; `Player.tsx` `afterStart`) sends them only to such an app:
`spec.ads = { list, overLive: false, pre: 0|1, everyMin }` from the profile's existing settings (`ads`, `adsPre` "Ad before a film or episode", `adsEvery` "Ad breaks in films and episodes": 0 never, -1 automatic, minutes). The ad folder is fetched before the hand-off with the same 2.5 s cap as for live; a cold list means no ads for that play.
`spec.live.sports` = `isSportsLive(session.live)` (a linked game or a sports programme). Old app + new web: no film ads (the app has no `adsvod:1`, and ignores the fields); new app + old web: no `ads` for films, `sports` false, so nothing new happens. A recovery's fresh session of the same title does not replay the pre-roll or retake a mid-roll point (`AdMemory`, also in the process of the hub).

| Gap | Now |
|---|---|
| Sports ad parts (corner "AD" tile, lower-third "Brought to you by", banner strip, stinger) | `SportsAdView` (programmatic views over the ad layer) driven by `core/SportsAds.kt` `SportsAdDirector` + `SportsAdLayout` (same maths and tests as the web). Positions come from the safe area (5 % on a TV, 1.5 % on a phone; or the channel's own ad window when the sampler found one) and avoid the channel's marks; only `alpha` and `translation` animate, with hardware layers; no animations at all when the system animator scale is 0. Only `spec.live.sports` channels. Same rules as web: only the channel's own cue marks start and stop a break, random non-repeating creatives, abrupt end, no skip, no count. The "Back to live" pill moves to the top centre on a sports break so it is not under the banner |
| L-bar / scaling the channel | **Not built.** `SportsAds.NATIVE_CAN_SQUEEZE = false`, so every layout is the plain cover. `PlayerActivity.applySqueeze` is the one documented hook (today it only resets the scale); `docs/sports-ads.md` section 5 says what to do after a Stick test |
| Channel logos / bugs over the ad window | `AdSampler` keeps a ring of the last 6 programme frames (one 128 x 72 `PixelCopy` every 600 ms between breaks) and, with the frames of the break, runs `AdBox.findBugs` (port of `findBugs`) after each window vote. `AdGeo` stores the marks next to the window (`Prefs.adGeo`, older stored values read as no marks). While the ad sits in a window, `AdMarks` redraws each mark as a small `ImageView` fed by `PixelCopy` of just that rectangle of the channel's surface at 8 fps (`MarkPlacement`); the first break of a channel already starts with the marks of the last one |
| Next-ad prefetch | A live break loads the ad after the current one into the ad player's playlist (`AdPrefetch`), so back-to-back ads switch with no gap; played items are dropped. A film's mid-roll ad is chosen and loaded (paused) 25 s before its seam |
| Film / episode pre-roll and mid-rolls | `core/VodAds.kt` is a port of `shared/ad-breaks.ts` (`planBreaks`, `breakTick`, `suggestEveryMin`, `AdMemory`) with tests; `PlayerActivity` holds the picture (`playWhenReady = false`), plays ONE ad full screen (never the one before it), "Your show starts right after" / "Back to your show right after", **Skip ad** after 5 s (button, or OK / Enter / Play). The pre-roll lets the film load behind the ad and reports `start` only when the ad is over; mid-roll seams are the web's (chapters / commercial markers, never an intro, recap, credits, the first or last 5 min), a seek over a seam takes it |

Pure logic (all in `core`, tests in `NativeAdsTests.kt`): `AdBox.findBugs`, `AdGeo`, `MarkPlacement`, `AdsSpec` (`pre`, `everyMin`, `anyVod`), `AdMemory`, `AdRun` (`AdKind`), `AdSkip`, `AdPrefetch`, `VodAds`, `VodBreaks`, `SportsAdDirector`, `LiveSpec.sports`. Web: `tests/unit/native-live.test.ts`.

## Venue overlay: web-only (final)

`PlayerVenue` is `LiveVenue` + `LivePitches` (`web/src/components/VenueScene.tsx`, `venueSurfaces.tsx`, `PitchZone.tsx`: SVG rink / half court / diamond with tilt and ping animations, a pitch zone) over the game feed
(`source.getGameDetail`, re-read every 20 s with the profile's session header, which the app does not have) and the accuracy gate in `shared/venue.ts` (`venueGate`, staleness, side/surface checks, spoiler-free and overlay-mode rules).
Doing it natively means: relaying the feed through the bridge (a new event/answer pair like the guide), **porting the gate** (a second copy of an accuracy rule that is deliberately conservative and single-sourced today, so any drift would show
wrong plays), re-drawing three sports surfaces plus the pitch zone with canvas paths and animations, and keeping all of it right per sport and per `sportsView` setting, none of it testable without the Android SDK or a device. The alternative, a transparent
WebView above the video surface, costs a second WebView (memory on a Stick) and cross-layer focus handling. The overlay is a corner scene that is only drawn when the programme is linked to one live game with confidence,
so the cost of leaving it web-only is small: **such a channel stays in the web player** (`liveVenueActive`, unchanged). Revisit only if the owner wants it on the Stick.

## What remains and why

1. **Venue overlay (29)**: stays in the web player by rule (above). Ads (28) are native in apps that advertise `ads:1` (film ads: `adsvod:1`), with the channel's marks redrawn over the ad window; only the sports L-bar is open.
2. **libass, external PGS** (15): not feasible natively (above).
3. **Cast, watch party, stream-info export** (32): web-only; not meaningful on the TV itself.
4. **PiP on TVs** (automatic): deliberately off (it would end the stop-on-Home behaviour that frees the BFF screen).
5. **Server side**: nothing changed. If the relay's playlists carry captions only in the H.264 SEI and Media3 shows no CC track, the fix would be a `CLOSED-CAPTIONS` declaration in the relay's master playlist (and the web player's hls.js would then also see it).

## Not verifiable without a device (please check on hardware)

### Ads on live (`native-ads`)

CI compiles the app; none of it ran on a device. Re-read against Media3 1.11.1 (`HlsManifest.mediaPlaylist`, `HlsPlaylist.tags`, `PlayerView` texture surface, `TrackSelectionParameters.Builder.setTrackTypeDisabled`) and `PixelCopy` (API 24).

- **Tags reach the app**: on a channel with `adsOverLive` the relay's `#EXT-X-EVSIU-AD` (or CUE-OUT) must show up in `HlsPlaylist.tags` and `AdCues.spans` must find the break. If no break ever starts, log `(p.currentManifest as HlsManifest).mediaPlaylist.tags` first.
- **Playhead against the tags**: the span times assume window position 0 = start of the first segment (Media3's live window). If the cover starts or ends a fraction of a segment off, this is the assumption to check (`Timeline.Window.positionInFirstPeriodMs`).
- **Audio swap**: the channel's sound must stop when the ad starts and come back at the end without a long gap or a stall (disabling the audio renderer on a muxed TS stream, also with passthrough).
- **Two players**: the ad (H.264 mp4) must start quickly on a Fire TV Stick while the channel decodes; picture on the texture view, no flicker of the channel's frame at the start and end; fade in/out.
- **No ad on tune-in**: tuning or zapping onto any channel plays the channel at once, with no ad and no clock break.
- **Alignment**: on Cheddar / LiveNOW / CBS LA / a Pluto channel the ad starts within a frame or two of the real break and the channel is back at its end (check both edges, and tuning in mid-break).
- **Ad box**: on a news channel that squeezes its ads into a window: first break full screen, the next ones start in the window; check `PixelCopy` returns real frames on the Stick (if it returns black or fails, the ad stays full screen).
- **CNN-like channels** (no markers): never an ad.
- **Back / keys during an ad**: Back leaves the player (the stop is reported); channel keys, seek keys and the media session do nothing meanwhile.

CI compiles the app; I could not (no Android SDK / Media3 jars in the sandbox). Every edit was re-read against the
Media3 1.11.1 API, but these need an eyes-on test:

- Scrub preview: thumbnail crop and position over the bar, first-sheet latency on a cold cache, memory on the Stick 4K.
- Up-next card focus handling (Left/Right between the two buttons, Back dismisses, skip button hidden meanwhile).
- Recovery: unplug Ethernet mid-play (expect spinner then resume), restart the BFF mid-play (expect 401/404 → new
  session handed back), play a file the device cannot decode (expect web player, H.264-only).
  `p.stop(); p.seekTo(pos); p.prepare()` as the stall retry is the part most worth watching.
- MediaSession: "Alexa, pause", remote play/pause while the card or a panel has focus.
- Subtitle size cycling and the box/plain styles on real subtitles.
- `ExoFault` code numbers are the public `PlaybackException.ERROR_CODE_*` values written from memory of the API; the
  `HttpDataSource.InvalidResponseCodeException` lookup assumes `media3-datasource` is on the app classpath through
  `media3-exoplayer` (it is an `api` dependency there).

### Live, touch and chapters (`feat-native-live`): please check on hardware

CI compiles the app; none of this ran on a device. Re-read against Media3 1.11.1 (`MediaItem.LiveConfiguration.Builder`, `Timeline.Window.getDefaultPositionMs/getPositionInFirstPeriodMs`,
`DefaultBandwidthMeter.Builder.setInitialBitrateEstimate`, `DefaultTrackSelector.Parameters.Builder.setForceLowestBitrate`, `ExoPlayer.Builder.setBandwidthMeter`).

- A live channel starts natively on Fire TV and Shield (needs ads off or `adsOverLive` off, and no venue-linked game). Time to first frame vs the web player; the 15 s target offset may be too far behind (tune `LiveShift.TARGET_OFFSET_MS`).
- `Player.duration` and `Window.defaultPositionMs` on the relay's playlists: if the relay's playlist has no usable window (very short, or reports `TIME_UNSET`), the bar stays empty, Go live never shows, and seeking is disabled (`clampSeek` returns null). Also confirm "behind live" reads about 0 right after tuning.
- Stall watchdog on live: no false "stall" after 20 s of healthy playing (it uses stream position, not window position).
- Pause 30 s, resume (note text, in-place resume); pause until the spot leaves the window (expect "Back at live" toast, no error screen); `BEHIND_LIVE_WINDOW` fallback.
- Zapping: CH+/-, Page Up/Down, the two buttons, Next/Previous on an Alexa remote; five quick presses tune once; the web `/play/<id>?channel=1` route hands the session back to the same activity (no second player, no flash of the page). Zap to a channel that needs ads (Settings -> ads on): the web player must take over and the waiting native player must close.
- Back out of a live channel returns to the live page; the BFF screen is freed (stop reported) both on Back and after a zap.
- Touch (phone/tablet or a touch Fire tablet): tap, double-tap thirds, hint position, scrub drag with trick-play, tap outside a list, rotation to landscape on entry, system bars hidden. On a TV (no touch) nothing changes.
- Chapters panel: the list scrolls and focuses the current chapter; select seeks.

### `feat-native-gaps`: please check on hardware

CI compiles the app (and runs lint, `abortOnError`); none of this ran on a device. Re-read against Media3 1.11.1 and the Android SDK (`DynamicsProcessing`, `PictureInPictureParams`, `WindowInsets.getDisplayCutout`).

- **Live captions**: on a news channel with captions: does the subtitles button appear, and does CC1 show text? If the button never appears, the relay's remux drops the SEI captions (see "What remains" 5). Turn captions on, zap: they stay on; Off stays off.
- **Start over (window)**: after ~10 min on a channel, Start over seeks to the programme start; for a programme older than the window it goes to the window start and toasts. Check the window the relay really serves (`Player.duration`), and that the bar position/label agree.
- **Start over (recording)**: on a channel being recorded (web shows Start over in `LiveBar`): the native player shows "Starting over...", the recording plays from 0:00, Back returns to the live page. If the web player takes it instead, the native player must close.
- **Record**: Record -> toast "Recording X", label becomes "Stop recording"; Stop -> toast "Stopped recording X". After the programme rolls over the label resets. Check the recording shows in the web Recordings page.
- **Guide refresh**: leave a channel open across a programme boundary; the now/next lines roll and refresh within ~15 s (and a guide change within a minute). Logo: appears instead of the name for a channel with a real logo; falls back to the name for printed logos.
- **Subtitles**: a film with embedded PGS (Blu-ray rip, direct play): choose the PGS track, the bitmap subtitles show; choose it in a transcode: toast "isn't available", text off. External SRT/ASS: pick them, they show. ASS styling: expect plain styled text.
- **Sleep timer**: 15 min (use a short value while testing: temporarily change `SleepTimer.MINUTES`) pauses with a toast; End of episode: no up-next card at the credits, the player closes at the end and does not autoplay.
- **Sound**: Audio panel -> Enhance dialogue / Reduce loud sounds on a decoded (AAC/stereo or transcoded) track: audible change; on a passthrough track: the toast with the reason. 5.1 decoded tracks may not be processed (the effect is configured for 2 channels).
- **Phone**: portrait: the second button row scrolls, panel spans the width; rotate while playing; Home enters PiP with the right aspect and the play/pause media keys still work; the notch does not cover the title or buttons; left/right vertical drags show the HUD and change brightness/volume; a single tap and double taps still work. On the Fire TV and Shield nothing visible changes (no PiP button, no swipes, one-row transport).

### Ads, second round (`native-ads2`)

CI compiles the app; none of this ran on a device.

- **Sports parts**: on a sports channel's break, the corner tile, lower-third, banner and stinger appear on the web's timings, inside the safe area, off the channel's marks; no stutter of the ad video while they slide (alpha / translation on hardware layers); nothing drawn over the top-right "Ad · 0:06" tag.
- **Marks over the window**: on a channel that squeezes its ads into a window (first break full screen, later ones in the window), the logo / score bug appear in place over the ad and follow the channel's picture; `PixelCopy` with a source rectangle on the SurfaceView must return the right crop (the code assumes the surface is the picture's frame, as `PlayerView` `fit` makes it). If the crop is shifted, `MarkPlacement` is the place. Cost: 8 fps copies of a few small rectangles on the Stick, plus the ring's one 128 x 72 copy per 600 ms between breaks.
- **No gap between ads**: a break longer than two ads (`#EXT-X-CUE-OUT:120`) switches creatives with no black or frozen frame (two-item playlist on the texture view).
- **Pre-roll**: a film starts with one ad, Skip ad appears after 5 s and OK skips it; the film's first frame is ready at once afterwards; the web's progress shows no `start` before the ad is over; a Resume / Start over answer comes first. Back during the ad leaves.
- **Mid-roll**: a break at a chapter seam about every N minutes (Settings), the ad was already buffered (no spinner), the picture resumes at the same spot, a seek over a seam shows nothing, and the next episode starts clean.
