# Live tile previews: what plays where

Tiles for live channels and live games (Live "Live now" strip, Sports hub Watch stage, the Sports time rail on the hub / league / team / game /
F1 pages) show a muted picture of the channel. VOD trailer panels (hover / D-pad dwell on a poster) share the muting and `<video>` attributes.

Code map

| Part | File |
|---|---|
| device class, engine, policy, tile rung, page budget (pure, unit-tested) | `shared/live/previewDevice.ts`, `tests/unit/preview-device.test.ts` |
| browser adapter: reads the device, one budget for the page, failure memory | `web/src/components/previewBudget.ts` |
| the tile `<video>` (`PreviewVideo`), sessions, `useLivePreviews` | `web/src/components/livePreviews.tsx` |
| TV focus plan, first-frame budget, retry window | `web/src/components/livePreviewPlan.ts` |
| surfaces | `LivePreviewStrip.tsx`, `SportsTimeline.tsx`, `pages/sportsStage.tsx` |
| server: warm / prime at the tile rung, master trimmed to the tile rung | `server/src/live/livestart.ts` (`PREVIEW_MAX_BW`, `trimMasterToTile`), `server/src/app.ts` (relay, `/api/live/warm`) |
| Playwright | `e2e/r42-live-previews.spec.ts` |

## Device matrix

`previewPolicy()` decides per device. "Engine" is the player's own rule (`web/src/player/hls.ts` `preferHlsJs`), so a tile never takes a
different path from the full-screen player on the same device. Budget = previews that may play at once across every surface on the page.

| Device | Engine | Budget | Trigger | Notes |
|---|---|---|---|---|
| Fire TV Stick / Fire TV app (WebView Chromium 85, `AFT*`, `evsiuCinemaTV`) | hls.js (MSE) | 1 | D-pad dwell (250 ms strip, 450 ms rail, 500 ms stage) | Stick 4K has one decoder that does one stream well; neighbours are only warmed on the server |
| Android TV / Chromecast UI (`BRAVIA`, `Android TV`, `SHIELD`) | hls.js | 1 | D-pad dwell | |
| Samsung Tizen | native HLS (its UA says Safari, not Chrome) | 1 | D-pad dwell | cannot cap levels from script: relies on the server-trimmed master |
| LG webOS (`Web0S`) | hls.js (Chrome in UA) | 1 | D-pad dwell | |
| iPhone, iOS 17.1+ | hls.js on `ManagedMediaSource` | 2 (1 if weak) | in view, touched tile first | |
| iPhone, iOS < 17.1 (no MSE) | native HLS | 2 (1 if weak) | in view | `playsinline` + `muted` as attributes, not only properties |
| iPad | native HLS | 3 (2 if weak) | in view | iPadOS desktop-UA is detected by touch |
| Android phone (Chrome) | hls.js | 2 (1 on <= 2 GB / <= 4 cores) | in view | |
| Android tablet | hls.js | 3 (2) | in view | |
| macOS Safari | native HLS | 4 | in view, hovered tile first | |
| Desktop Chrome / Edge / Firefox | hls.js | 4 (2 on <= 4 cores) | in view, hovered tile first | |
| any browser in a window <= 760 px | as above | at most 2 | | the room of a phone |

Page-wide: Live strip + Watch stage + time rail share ONE budget (`arbitrateSlots`): every surface gets its first channel (the surface touched
last first), then the remaining slots go in the same order. On a TV the surface the D-pad is on holds the single decoder and the others fall back.

## When a tile keeps its still (no `<video>` at all)

Reason is exposed as `data-preview="still:<reason>"` on the strip / rail / stage (and `data-device`, `data-engine`).

| Reason | When |
|---|---|
| `reduced-motion` | `prefers-reduced-motion: reduce` |
| `autoplay-off` | Settings -> Autoplay previews is Off |
| `save-data` | Data Saver (`navigator.connection.saveData`) |
| `no-playback-engine` | no MSE / ManagedMediaSource and no native HLS |
| `autoplay-blocked` | a muted `play()` was refused (iOS Low Power Mode, strict policies): final for the session, no retry loop |
| `main-player` | the docked mini player is playing on a TV or phone-sized window (desktop / tablet: budget capped at 2); full screen: previews are not mounted |

The still is the channel's own mark on its measured ground (`ChannelLogo`: whole, `object-fit: contain`, never cropped, so 1:1 / 4:3 / wide logos
all keep their aspect). The `<video>` is transparent until a frame has been painted, so there is never a black tile.
Not built: an ffmpeg still / animated thumbnail of the live picture. It would need a server still endpoint per channel; the logo + program title is
the fallback today.

## A tile's life

1. Surface asks `useLivePreviews(owner, wanted, onScreen)`: `wanted` = channels in view (strip row window, rail window, stage selection), best first.
2. Gates: surface on screen (IntersectionObserver), tab visible (`visibilitychange`), policy `stream`, channel not in its 30 s failure cool-down.
3. `usePreviewGrant` takes the page budget; sessions start per channel (`startPlayback({ preview: true, maxBitrateMbps: 4 })`), dropped ones stop at once.
4. Server: the first playlist request of a preview token uses the primed channel (`/api/live/warm` with `preview: true`, the neighbours of the focus), and the master playlist is cut to ONE
   tile rendition (`trimMasterToTile`): best H.264 up to 5 Mbit/s, a rung of at most 540p preferred (`pickTileRung`, shared with the client). Native-HLS players cannot cap levels themselves.
5. `PreviewVideo`: muted / inline attributes set before `play()`, hls.js capped at the same rung with a short buffer (8 s); first painted frame (`requestVideoFrameCallback`, else the clock moving)
   fades the picture in; `waiting` for 1.2 s hides it again.
6. Failure paths all end in the still and free the decoder: fatal hls.js error, `error` event, no painted frame in 14 s (longer than the server's 12 s start-up race), a stall longer than 15 s, a refused `play()`.
   The tile is retried after 30 s.

## Defects fixed in this pass

- The rail and the Watch stage had no failure handling: a dead channel kept its session, hls.js retrying, and a decoder, for good. Now they fail to the still like the strip.
- No page-wide budget: on a TV the Watch stage and the rail below it could both stream (two decoders on a Stick). One shared budget now.
- The first-frame give-up only looked at "has a size"; a paused / refused element has a size and never paints, so the tile held its decoder. It now waits for a painted frame.
- Frozen streams (stall that never recovers) kept the decoder; dropped after 15 s.
- `muted` / `playsinline` were only React properties; Safari and older WebViews read the attributes. Also `disablePictureInPicture`, `disableRemotePlayback`, `x-webkit-airplay="deny"`.
- Previews ignored reduced motion, Autoplay previews, Data Saver, the docked mini player, and a hidden tab (the IntersectionObserver does not fire on tab hide).
- The Live strip streamed tiles scrolled out of its row on a phone; it now plays only tiles inside the row window.
- Hover / touch priority: the tile the pointer is on takes the slot first (strip + rail); on TVs focus does.
- VOD trailers from the NAS (`Preview.tsx`) asked `canPlayType('application/vnd.apple.mpegurl')` directly: current Chrome answers "maybe" and then cannot demux TS, so the trailer died. It now uses the player's `needsHlsJs` rule.
- Tile rung: 720p-class (4.5 Mbit/s) was decoded for a ~400 px tile; now a 480p-class rung is preferred, and the master is trimmed so Safari / Tizen / webOS do not start on or adapt up to 1080p.

## Defects fixed 9 Dec (tiles that "don't always work")

Found by sweeping 70 free channels through the real strip on the live NAS (Edge, desktop and Fire TV paths).
- Pluto TV `ts_aes` channels (Crunchyroll, South Park Coleccion, ...) never played, in a tile OR full screen: their CDN labels the AES key
  `application/vnd.apple.mpegurl` and gzips it, so the relay parsed the key as a playlist and answered `502 Not a playlist`. The file name now
  decides (`isPlaylistResponse`: `.key` / `.ts` / ... are media), the key goes out as `application/octet-stream`, and a decoded gzip body is never
  sent (or cached) with the encoded content-length (`expectedLength`).
- Chromium can present the first frame before the element reaches HAVE_CURRENT_DATA; the one `requestVideoFrameCallback` then found
  readyState 1 and was never re-armed, so a tile that played without stalling stayed on its logo and gave up. The watch now goes on frame by
  frame (and `timeupdate` re-arms it) until the picture is on.
- A failed session start (`/api/play` blip) was retried only when the set of wanted tiles changed, i.e. never on a desktop strip or a focused TV
  tile: now retried after 2 s and 6 s while the tile is still wanted.

## Server-made thumbnails for devices with no decoder

A device whose policy is `still` with `engine: 'none'` (no MSE and no native HLS) gets a picture instead of only the channel logo:
`GET /api/live/thumb?name=<channel>&kind=still|anim` (server/src/live/livethumb.ts). The BFF resolves the channel the way a tile preview does
(`startChannel`, tile-sized rendition), takes the first segment out of its RAM cache and pipes it to `ffmpeg` on stdin (no ffmpeg network
access, so the egress proxy / auth stays the relay's): one JPEG frame (`still`) or ~2 s of 5 fps animated WebP (`anim`, 320 px wide; the
client asks for `still` under reduced motion / Data Saver). In-memory cache, 60 s TTL (120 s for an animation, `LIVE_THUMB_TTL_MS`), at most 150
entries (`LIVE_THUMB_MAX`), one ffmpeg at a time (`LIVE_THUMB_CONCURRENCY`), failures remembered for 2 min. **No ffmpeg run at all** when
every stream of the channel is known down, the channel has no stream, or ffmpeg is not installed (probed once; the Dockerfile installs it:
`apk add ffmpeg`). Every "no" is a `204`, and the tile keeps its logo.

## What only a device can confirm

- Fire TV Stick 4K: one stream is smooth at the 480p rung and the second tile (neighbour) never starts; the Watch stage and the rail hand the decoder over cleanly.
- Tizen / webOS native-HLS behaviour with the trimmed master (single-rung master + separate audio group), and `requestVideoFrameCallback` absence on older firmware (the `timeupdate` path).
- iPhone: `ManagedMediaSource` path on iOS 17.1+, native path on older iOS, Low Power Mode refusing autoplay.
- Real channel ladders with and without `RESOLUTION` (without it the rung is the best H.264 up to 5 Mbit/s, i.e. the old rule).
