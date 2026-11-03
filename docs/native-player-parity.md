# Native player parity (Android TV / Fire TV app vs the web player)

Branches `feat-native-parity` (VOD parity) and `feat-native-live` (live TV, touch, chapter list; on top of it). The native app (`clients/android-tv`) is a WebView around the web app; **Play** hands a
BFF session to `PlayerActivity` (Media3 ExoPlayer) through `window.evsiuNative.play(spec)` (`web/src/native/bridge.ts`).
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
| 15 | PGS (bitmap) / ASS rendering | PARTIAL | PARTIAL | P3 | Embedded PGS/DVB in a direct-played file is rendered by Media3; external PGS is not offered natively (`format=pgs` tracks are dropped); burn-in sessions come from the BFF. Media3 draws ASS as plain text (no libass), the web uses libass-wasm |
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
| 26 | Live TV channels (channel bar, zapping, now/next, start over, record) | MISSING | PARTIAL `[dev]` | P1 | `feat-native-live`: native live HLS, compact channel bar (number, name, LIVE, now with progress, next), channel up/down (keys, buttons, Next/Previous on remotes without channel keys) with a 600 ms debounce. **Not native**: Start over and Record (still the web player's channel bar; they need the page, see "Live TV" below) and the channel logo image. Only when the app advertises `live:1` and the channel needs neither your ads nor the venue overlay |
| 27 | Live pause / timeshift window, "rejoin live" (`liveTimeshift.ts`) | MISSING | HAVE `[dev]` | P1 | `core/Live.kt` `LiveShift`: port of `liveResumeTarget` / `pauseTimeLeft` / `pauseNote`, window-clamped seeking, behind-live (8 s) and the Go live button; `BEHIND_LIVE_WINDOW` rejoins live |
| 28 | Ad breaks, ad cover, ad box detection | MISSING | MISSING (by rule) | P3 | Web-only by design: the ads are DOM overlays and `adCover` samples decoded frames in JS. **A live session whose profile has ads on stays in the web player** (rule below); VOD hand-off still skips pre/mid-roll ads |
| 29 | Venue / sports overlay on live | MISSING | MISSING (by rule) | P3 | DOM overlay. **A channel with a linked live game whose overlay would be drawn stays in the web player** (rule below) |
| 30 | Prepare screen (searching / mounting / warming) | n/a | n/a | | Runs before the hand-off in the web app, unchanged |
| 31 | Audio effects (Enhance Dialogue / Reduce Loud Sounds) | MISSING | MISSING | P3 | Web Audio graph. Not possible on passthrough paths anyway. Native alternative: `LoudnessEnhancer`/`DynamicsProcessing` on the decoded path |
| 32 | Sleep timer, Cast, watch party, PiP, stream-info export | MISSING | MISSING | P3 | Web-only controls. PiP/sleep timer are easy later; Cast is not meaningful on the TV itself |
| 33 | Gave-up diagnostics (`diagnoseStream`, `player-gave-up` client log) | n/a | PARTIAL | P3 | A native fault that falls back to the web player is logged by the web recovery path (`recoveryLog` step `new-session`, reason prefixed `native:`); the final give-up page still needs the web player to show it |
| 34 | Touch (phones / tablets): tap to show/hide, tap or drag on the bar, double-tap left/right, play/pause button | MISSING | HAVE `[dev]` | P2 | `feat-native-live`, no Leanback dependency. See "Touch" below. D-pad behaviour unchanged |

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

**Contract (all additive, old/new combinations stay safe).** The app advertises `window.evsiuNative.features()` = `"live:1,touch:1,chapters:1"`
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
3. **ads**: `settings.ads` is on and any of pre-roll (`adsPre >= 1`), covering the channel's own breaks (`adsOverLive`) or breaks every N minutes (`adsEvery` set: N, or automatic) would run on this session, which is the same predicate `Player.tsx` uses. Ads are DOM overlays and the cover samples decoded frames in JS, so they cannot move native;
4. **venue overlay**: `session.live.game` is set and `venueWanted(game, sportsView, spoilerFree, now)` is true (the component's own predicate; it is false once the programme link expired, with spoiler-free mode, or with the profile's overlay mode `off`).

Everything else, including "ads switched on in Settings but all three triggers off", plays natively. The native request never adds `?ads=1`, so the relay
does not tag ad cues for it.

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

**Not native / differences.** Start over and Record (and the channel logo) stay in the web player's channel bar; the native bar shows number, name and now/next text.
Programme data is the one from tuning (it rolls to "next" when the programme ends, but is not refreshed from the guide). Closed captions embedded in the channel are not listed
(the subtitle button is hidden on live; Media3 renders CEA-608/708 only if selected, which this player does not offer yet).

## Touch (`feat-native-live`)

`PlayerActivity` has no Leanback dependency and no D-pad change. `dispatchTouchEvent` feeds `core/TapTracker`: one tap shows/hides the controls (delayed 300 ms to tell it from a
double tap), a second tap in the left third seeks -10 s, in the right third +10 s (keep tapping to add up, with a "+20 s" hint), in the middle plays/pauses. A tap outside an
open list closes it (not the resume question). Taps on the transport, a panel, Skip or the up-next card go to those views. The scrub bar takes a tap or a drag
(`ScrubBar.onTouchScrub`, same preview as the D-pad scrub, committed on lift) and is 44 dp tall on touch devices. The play/pause button was already clickable.
Orientation: `PlayerActivity` is `sensorLandscape` (the transport is a one-row landscape layout; there is no portrait layout), system bars are hidden (swipe from the edge shows them briefly).
Only the scrub thumb keeps the ring + dot; no other styling was touched (another branch removes circle-in-circle elsewhere).

## What remains and why

1. **Start over / Record / channel logo on live**: need the page (guide, recordings API) or image loading; they remain in the web player's bar.
2. **Ads (28) and venue overlay (29)**: DOM overlays, kept in the web player by rule (above). A native ad player or a transparent WebView layer above the native surface would be the way to lift the rule.
3. **PGS external, libass (15)**, **audio effects, sleep timer (31, 32)**: low value for personal use; each is self-contained.
4. **Phones**: portrait layout (the player is landscape-locked), picture-in-picture, a bigger two-row transport for small screens, cutout insets. Gestures are in; brightness/volume swipes are not.
5. **Live closed captions** (CEA-608/708) and a subtitle button for live.
6. **Guide refresh** for the channel bar while a channel is open (only the programmes known at tuning are shown, rolling now -> next).

## Not verifiable without a device (please check on hardware)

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

- A live channel starts natively on Fire TV and Shield (needs ads off or `adsOverLive`/`adsPre`/`adsEvery` all off, and no venue-linked game). Time to first frame vs the web player; the 15 s target offset may be too far behind (tune `LiveShift.TARGET_OFFSET_MS`).
- `Player.duration` and `Window.defaultPositionMs` on the relay's playlists: if the relay's playlist has no usable window (very short, or reports `TIME_UNSET`), the bar stays empty, Go live never shows, and seeking is disabled (`clampSeek` returns null). Also confirm "behind live" reads about 0 right after tuning.
- Stall watchdog on live: no false "stall" after 20 s of healthy playing (it uses stream position, not window position).
- Pause 30 s, resume (note text, in-place resume); pause until the spot leaves the window (expect "Back at live" toast, no error screen); `BEHIND_LIVE_WINDOW` fallback.
- Zapping: CH+/-, Page Up/Down, the two buttons, Next/Previous on an Alexa remote; five quick presses tune once; the web `/play/<id>?channel=1` route hands the session back to the same activity (no second player, no flash of the page). Zap to a channel that needs ads (Settings -> ads on): the web player must take over and the waiting native player must close.
- Back out of a live channel returns to the live page; the BFF screen is freed (stop reported) both on Back and after a zap.
- Touch (phone/tablet or a touch Fire tablet): tap, double-tap thirds, hint position, scrub drag with trick-play, tap outside a list, rotation to landscape on entry, system bars hidden. On a TV (no touch) nothing changes.
- Chapters panel: the list scrolls and focuses the current chapter; select seeks.
