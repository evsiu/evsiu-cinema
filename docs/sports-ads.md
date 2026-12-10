# Sports ads: broadcast-native breaks (branch `sports-ads`)

Request: ads on sports that match up with the game and feel like the broadcast: banners, borders, icons, animations over or around the picture.
All creatives are the house placeholder videos of the ads folder (section 6); there is no ad network.
Note: the project doc `sports-research-5` (accuracy gate) could not be opened from this session; the gate's rules were read from `shared/venue.ts` and `shared/venue-link.ts`.

## 1. Break signals

| Source | Used | Why |
|---|---|---|
| Channel marks: CUE-OUT/CUE-IN, DATERANGE SCTE35, relay `#EXT-X-EVSIU-AD`, fMP4 emsg (`shared/ad-cues.ts`, `ad-spans.ts`) | **Yes, the only trigger** | Frame-accurate against the picture the viewer sees (audit section 5/6). Timeouts, period breaks and halftime on a signalling channel are exactly such breaks. |
| Game-state feed (timeout, period end, halftime, pitching change) from the ESPN scoreboards / game detail | **No. Left off.** | Evidence is missing, not negative: nothing in the repo measures the feed's delay against the stream. What exists: the scoreboards are cached 20 s (`livegame.ts`), the venue gate accepts a feed up to 45 s old (`MAX_AGE_MS`), and an HLS channel plays ~20-30 s behind the live edge (audit section 6, measured on the NAS). Those delays differ per channel and are of the same size as a timeout. A break started from the feed would fire early or late by a random amount, over live action or after the game came back. |
| Clock / pre-roll on tune | No | Removed in `ads-precise`; a pre-roll has no break to line up with. |

To turn the feed on later, the rule is: measure per channel the offset between "feed says period ended" and the CUE-OUT (or the picture) on at least a dozen real breaks, state p95, and use the feed only to *predict* (pre-warm the creative), never to start the cover, until p95 is below the smallest break (a timeout, ~20 s) with margin. Channels that carry no marks (CNN-like, most sports restreams) keep getting **no ads**; that is the existing rule and this change does not break it.

What this change does with the one signal it has: the announced length of the break (CUE-OUT `DURATION`, or the remainder from CUE-OUT-CONT) classes it, `classifyBreak`:
`short` <= 45 s (timeout / TV timeout class), `standard` 45-150 s (ordinary commercial break), `long` >= 150 s (period end, halftime), `unknown` (no announced length). The class only picks formats; it never starts or stops anything.

## 2. Formats

| Format | What it is | When |
|---|---|---|
| Plain cover (`full`) | The ad video fills the picture, or the channel's own framed window (detected box). Existing behaviour. | Unknown length, TV, phones in portrait, framed channel window, every other creative of a `long` break. |
| L-bar squeeze-back (`lbar`) | The channel's picture is scaled to 70 % into the top-left of the safe area (CSS `transform`, transform-origin 0 0); the ad video fills the two edges left over (a `clip-path` evenodd hole shows the channel through) and the bottom row is a sponsor banner with "Back to live in m:ss". | `short` and `standard` breaks; alternate creatives in `long`; only where the device can show two video surfaces. |
| Corner icon (bug) | Small "AD" tile, 5 % of width (28-72 px). | Whole creative (>= 5 s). |
| Lower-third | "Brought to you by <sponsor>" slides in from the left, 4.5 s. | Plain cover, creative >= 8 s, after the stinger. |
| Banner strip | Sponsor strip along the bottom (top when the bottom is taken by a channel mark), 5 s, style rotates slide / sweep / rise. | Plain cover, creative >= 12 s, at ~55 % and never overlapping the lower-third. (In an L-bar the bottom row *is* the banner, on all the time.) |
| Stinger | Dark wipe with a gold edge and the sponsor name over the cut into a creative: 700 ms at the start of a break, 450 ms between creatives and at timeout-class starts. | Creative >= 3 s. The ad already plays under it; nothing waits for it. |
| "Brought to you by" on replays / highlights | **Designed, not built.** The lower-third already has the wording. | Needs a "replay is on air" signal; neither the channel marks nor the feeds carry one, and the title regex in `venue-link.ts` (`replay|highlights|...`) is a link filter, not a signal. |

Ends are abrupt by design: when the channel's break ends, the cover goes (the channel's picture and sound are restored first, `AdBreak.finish` removes the squeeze in the same call, the existing 250 ms fade of the ad on top is unchanged). A creative that is still running is cut. There is no outro stinger because the end of a break is only known when it happens (or to segment accuracy), and an outro that waits would cover content.

## 3. Layout rules (`shared/sports-ad-layout.ts`)

* **Safe area** = the picture frame (object-fit contain rect of the channel's video, so letterbox bars are excluded) or the detected window (`detectAdBox` + `confirmBox`, reused unchanged), inset by 5 % on a TV (overscan / title-safe) and 1.5 % elsewhere. Every part of ours stays inside it (unit-tested).
* **Channel marks** (`findBugs`: score bug, logo, clock kept through the break) are obstacles: the banner moves to the other edge or is narrowed between marks (dropped below 40 % width), the corner icon takes the first of bottom-right / top-left / bottom-left / top-right that is clear (none clear = none drawn), the lower-third takes the other side or is dropped. Nothing of ours is ever drawn over a mark.
* **Never over live action**: parts only exist inside a channel-marked break, and in an L-bar the live picture is *not covered* at all (it is moved, whole). The bottom of the safe area is used by the banner because broadcast score bars sit there during play, not during a break; if a mark is detected there, it wins.
* **TV**: one video plane (the existing reason `AdBreak` hides the channel on a TV). So on a TV: no L-bar, the channel window is ignored, our video fills the screen, and the parts are DOM siblings above it inside the 5 % margin.
* **Phone / touch**: L-bar needs a stage at least 1.3:1; portrait gets the plain cover. Sizes derive from the safe area (banner 10 % high, clamped 40-96 px; lower-third 12 %, clamped 44-88 px). The ad HUD ("Ad · 0:06") stays top right; nothing of ours is drawn there (the icon avoids it by corner order).
* **Fire TV (Chromium 85 WebView)**: animations are CSS only and only `transform` / `opacity` (no filters, no layout animation, no `backdrop-filter` on the new parts); `prefers-reduced-motion` turns the stinger off and the transitions off. `clip-path` is used only on the non-TV L-bar.

## 4. Rotation (`planBreak`, `pickCreative`, `pickVariant`)

Random pick from the pool, never the creative that played before (also across breaks: the break's `lastCreative`), a single-creative pool repeats it. Each layout can have its own pool (`pools`); today both draw from the one ads folder, because the folder holds video files only. Banner styles rotate the same way with their own memory. The break runs back to back until the channel says it is over: no count anywhere, no skip on live. When the channel announces the break's length, each next ad is picked to FIT the time left (`pickFit` in web/src/player/ads.ts, `AdPick.fit` natively: a small search over the ad lengths keeps the end gap as small as the folder allows), and a gap no ad fits holds the last frame dimmed with "Back to live in 0:0x" instead of showing the channel's own ad. `planBreak` returns the whole plan to the announced end (last creative marked `clipped`); `AdBreak` uses the same functions one creative at a time because the real end is the channel's. A creative whose length is unknown is planned as 15 s until the video's metadata arrives, then the chrome timings are recomputed from the real length.

## 5. Device matrix

| Device | Ad cover | Sports parts | Status |
|---|---|---|---|
| Browser desktop / tablet / phone landscape (web player) | web `AdBreak` | **All formats** | Built, unit + e2e tested |
| Phone portrait (web) | web | Plain cover + icon + lower-third + banner (no L-bar) | Built |
| Fire TV / Android TV webview-only (web player) | web | Plain cover + parts, no L-bar | Built; needs a device for look and performance |
| Tizen / webOS (web player) | web | same as TV | Built, untested on device |
| Native Media3 player (installed app with `ads:1`) | **Kotlin**: a second ExoPlayer on a `PlayerView` in the activity layout (`PlayerActivity`); the app has **no WebView** in the player | Plain cover + corner icon + lower-third + banner + stinger (`SportsAdView`); **no L-bar** | Built (`native-ads2`), CI-compiled only; needs a Stick for look and cost |

**Native decision: the overlay must be Kotlin.** `PlayerActivity` is native views; the page (and so any HTML overlay) is not alive while the native player is up, and `native-player-parity.md` rejects a transparent WebView over the surface (second WebView on a Stick, focus across layers). The only sports channels that stay in the web player are those with a linked live game and the venue overlay on (`liveNativeBlock` 'venue'), which get everything above. Every other sports channel plays natively and today gets the plain cover only.
What is done: the pure logic is ported to `clients/android-tv/core/SportsAds.kt` (`SportsAds`: classify, layoutFor, chromeScript, planBreak; `SportsAdLayout`: the same geometry; `SportsAdDirector`: the per-creative layout / banner style / on-off state) with the same cases as the TypeScript tests (`SportsAdsTests.kt`, `NativeAdsTests.kt`).
`native-ads2` draws it: `app/.../SportsAdView.kt` (corner "AD" tile, lower-third, banner strip, stinger; programmatic views above the ad window, only `alpha` / translation animate, on hardware layers, none when the system animator scale is 0), positioned by the layout calculator from the safe area (5 % TV / 1.5 % phone, or the channel's own window) and kept off the channel's marks (`AdBox.findBugs`, redrawn over a window by `AdMarks`). It runs only for `spec.live.sports` channels (`isSportsLive`: a linked game or a sports programme, sent by the web), inside the same break rules as the plain cover: only the channel's own cue marks start and stop it, random non-repeating creatives and banner styles (also across breaks, `AdMemory.lastVariant`), abrupt end, no skip, no count selector. Unlike the web's TV, the native ad is a texture view over the channel's own surface, so the channel's window is honoured on a TV too (`SportsAdLayout.layout(boxOk = true)`).

**What is NOT done: the L-bar.** It scales the channel's `PlayerView` (a hardware `SurfaceView` plane) into a corner while the ad plays on a second plane (texture view), and how a Fire TV Stick composes a scaled video plane next to a texture view (flash, stall, wrong crop, HDR / passthrough side effects) is unverified. The hook:
- `SportsAds.NATIVE_CAN_SQUEEZE` (core, `false`): fed to `layoutFor` through `nativeCaps`, so no break ever asks for `LBAR`; a test pins this.
- `PlayerActivity.applySqueeze(out)`: the only place that would scale the channel. Today it only resets scale / translation. Its KDoc lists the rest: flip the flag, set `pivot 0,0`, `scale = out.squeezeScale`, `translation = (squeezeX, squeezeY)` on `playerView`, call it with `null` at the end of the break (`closeSports` does), and punch the hole `out.main` into `ad_stage` (the web's evenodd `clip-path`). The layout calculator already returns all of it (`SportsLayoutOut.ad / main / squeeze*`, tested).
- Test on a Stick first: scaled surface next to a texture view, the 300 ms transition, the hole, and that the channel's sound and HDR mode do not change.

## 6. Honesty

* Creatives are the videos of the ads folder (the house placeholders, or what you import in Settings > Ads > Your ads; the mock serves one `demo-ad.webm`). Sponsor names shown on the banner / lower-third are those files' names. No ad server, no tracking, no impression reporting, no real sponsors.
* Alignment is only as good as the channel's marks (segment-accurate, splice-accurate with PTS offsets). A channel without marks gets nothing. The game feed is deliberately not a trigger (section 1).
* Not measured on a device: the look and frame rate of the wipe and the L-bar transition on a Fire TV Stick, `clip-path` cost in Chromium 85, and the native views (their frame rate on a Stick, and `PixelCopy` of the marks).

## 7. Code map

`shared/sports-ads.ts` (classes, layout choice, chrome script, planner, rotation), `shared/sports-ad-layout.ts` (geometry),
`web/src/player/SportsAdChrome.tsx` + `app.css` (`.sa-*`), `web/src/player/AdBreak.tsx` (`sports`, `announcedSec`; squeeze, hole, parts),
`web/src/player/Player.tsx` (passes `sports = isSportsLive(session.live)` and the announced length); tests `tests/unit/sports-ads.test.ts`,
`e2e/sports-ads.spec.ts`, `clients/android-tv/core/.../SportsAdsTests.kt`, `NativeAdsTests.kt`; native views `app/.../SportsAdView.kt`, `AdMarks.kt`, `PlayerActivity.kt` (ads section). Settings: `ads` + `adsOverLive`; no count. The creatives are managed in Settings > Ads > Your ads (server/src/ads/library.ts): an imported video's name is the sponsor shown here.
