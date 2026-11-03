# Native player parity (Android TV / Fire TV app vs the web player)

Branch `feat-native-parity`. The native app (`clients/android-tv`) is a WebView around the web app; **Play** hands a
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
| 12 | Chapters (names, ticks on the bar) | MISSING | PARTIAL `[dev]` | P3 | Ticks on `ScrubBar`, chapter name in the scrub preview, Previous goes to chapter start. No chapter list panel and no chapter-jump key |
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
| 26 | Live TV channels (channel bar, zapping, now/next, start over, record) | MISSING | MISSING | P1 | `handOffToNative` returns `false` for `s.live` and `ephemeral`: the web player plays them. See "Live" below |
| 27 | Live pause / timeshift window, "rejoin live" (`liveTimeshift.ts`) | MISSING | MISSING | P1 (with 26) | Depends on 26. ExoPlayer has the machinery (`BEHIND_LIVE_WINDOW`, live offset); the rules in `liveTimeshift.ts` are pure and can be ported when 26 is started |
| 28 | Ad breaks, ad cover, ad box detection | MISSING | MISSING | P3 | Web-only by design: the ads are DOM overlays and `adCover` samples decoded frames in JS. Native hand-off skips pre/mid-roll ads altogether |
| 29 | Venue / sports overlay on live | MISSING | MISSING | P3 | DOM overlay on a live channel; only meaningful once 26 exists. Could stay a transparent WebView layer or be drawn natively from `/api/venue` |
| 30 | Prepare screen (searching / mounting / warming) | n/a | n/a | | Runs before the hand-off in the web app, unchanged |
| 31 | Audio effects (Enhance Dialogue / Reduce Loud Sounds) | MISSING | MISSING | P3 | Web Audio graph. Not possible on passthrough paths anyway. Native alternative: `LoudnessEnhancer`/`DynamicsProcessing` on the decoded path |
| 32 | Sleep timer, Cast, watch party, PiP, stream-info export | MISSING | MISSING | P3 | Web-only controls. PiP/sleep timer are easy later; Cast is not meaningful on the TV itself |
| 33 | Gave-up diagnostics (`diagnoseStream`, `player-gave-up` client log) | n/a | PARTIAL | P3 | A native fault that falls back to the web player is logged by the web recovery path (`recoveryLog` step `new-session`, reason prefixed `native:`); the final give-up page still needs the web player to show it |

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

## What remains and why

1. **Live TV natively (26, 27)**: the biggest gap and the only P1 left. Not attempted: the channel bar, zapping, record
   and now/next UI live in the web page and talk to `/api/live/*`; a native version needs a design decision (keep the
   web UI as a transparent overlay above a native surface, or rebuild the channel bar natively), and live HLS timing
   (liveSafeStart, seekable window, ad-cue tags) can only be tuned on a device with a real feed. The pure pieces are
   ready or trivial to port (`QualityGovernor`, `Recovery`, `liveTimeshift.ts`).
2. **Ads (28) and venue overlay (29)**: DOM overlays; only relevant to live. Deferred with 26.
3. **Chapter list panel / chapter keys (12)**, **PGS external, libass (15)**, **audio effects, sleep timer (31, 32)**:
   low value for personal use; each is self-contained.
4. **Phones/tablets**: new code avoids TV assumptions (no Leanback APIs, platform MediaSession works on phones, the
   trick-play and cards are plain views). `PlayerActivity` still relies on D-pad focus for the controls and has no touch
   handlers; a touch/phone layer (tap to show controls, drag the scrub bar, portrait) is the main missing piece for
   non-TV devices and is better designed together with the manifest `uses-feature` and `screenOrientation` changes.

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
