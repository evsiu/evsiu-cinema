# Audio-language switching: which plays switch in place, which reload (backlog item #12)

| Play | Engine | Switch | Where |
|---|---|---|---|
| Transcoded / remuxed HLS, fMP4 segments, 2+ audio tracks (Chrome, Edge, Firefox, Android, Fire/Android TV, iPad HEVC) | hls.js / Media3 / AVPlayer | **in place**: every language is a BFF-made AAC rendition, `nextAudioTrack` | `server/src/playback/audiohls.ts`, `Player.switchAudio` |
| Samsung Tizen (AVPlay) | AVPlay | **in place**: `setSelectTrack` on the file's own tracks | `player/avplay.ts` |
| **Direct play** where the engine lists the file's audio tracks (Safari macOS / iPadOS / iOS: WebKit `HTMLMediaElement.audioTracks`) | native `<video>` | **in place (new)**: enable one `AudioTrack`, disable the rest. Only when the element's list has the same length as the session's and the languages agree, else the old restart | `player/nativeAudio.ts` |
| Direct play in Chromium / Firefox (no `audioTracks`) | native `<video>` | reload (new PlaybackInfo with `AudioStreamIndex` at the current position, frame held while it restarts) | `Player.switchAudio` |
| **Apple H.264 transcode = MPEG-TS HLS** (iPhone via hls.js on the Managed Media Source, iPad on native HLS) | hls.js / AVPlayer | reload, same as above | gate `not-fmp4` in `server/src/playback/play-latency.ts multiAudioGate` |

## Why the TS case (iPhone) still reloads

The sidecar needs three things that fMP4 gives and Jellyfin's TS HLS does not:

1. **One shared timeline.** The audio renditions are cut from the source file at 3.84 s boundaries and their `tfdt` starts at stream time 0. Jellyfin's TS
   segments carry 90 kHz PTS with an origin offset of their own. hls.js aligns an alternate audio playlist to the main one through the
   playlist's media-sequence/`PROGRAM-DATE-TIME`, not through the container clocks it would need to reconcile here; a constant offset
   between picture and sound of up to several seconds is the likely failure and cannot be seen in a unit test.
2. **Picture without its own sound.** hls.js drops the muxed audio of the main fragments once an alternate audio track is selected
   (`stream-controller.ts`: `const audio = this.altAudio ? undefined : remuxResult.audio`), so on the iPhone's hls.js path TS would be
   tolerated. A **native** HLS player (iPad Safari/AVPlayer, Media3) is not documented to ignore audio muxed into a variant's segments when an
   `EXT-X-MEDIA` group is declared, which is why the fMP4 path strips the audio out of every video segment (`server/src/playback/fmp4.ts`). There is no TS
   equivalent of that stripper (it would have to drop the audio PIDs from the PAT/PMT and every packet of them).
3. **A verified decoder path.** Mixing TS video variants with fMP4 audio renditions in one master is legal HLS but is exactly the combination that
   `shared/quality/profile.ts` avoids for Apple: fMP4 H.264 + E-AC-3 remuxes fetched the first segment and never started on Safari, which is why
   Apple gets TS in the first place.

Because (1) and (3) can only be checked on an iPhone and an iPad, the gate stays. The fix that would make the iPhone switch in place, in
the order it should be tried on a device:

1. iPhone only (hls.js on `ManagedMediaSource`, `preferHlsJs()`), allow the sidecar for a TS transcode: relax `not-fmp4` for `clientClass === 'apple'` *and* a client
   flag that it will use hls.js, serve the TS video as is (hls.js discards its muxed audio), and compare A/V sync at 0 s and after a seek.
2. If sync is off by a constant, shift the audio renditions' `tfdt` by the TS start offset (`shiftTfdt` already exists for seeks).
3. iPad (native HLS) stays on reload until a TS audio stripper exists.

## Direct play

A progressive file has one muxed stream; a browser can only choose among its tracks through `audioTracks`. WebKit has it, Chromium and
Firefox do not (Chromium behind `--enable-blink-features=AudioVideoTracks`), and Media Source Extensions would mean the BFF remuxing the file
into separate audio/video fMP4 streams, which is the sidecar again (a different server path from the HLS one, with its own seek and
start-up cost). Where `audioTracks` is missing the player keeps the reload, which holds the last frame and resumes at the same second.

Device-only: the WebKit in-place switch (audible change without a gap, `audioTracks` order equals the file's) is covered by unit tests of the
mapping, not by a device run.
