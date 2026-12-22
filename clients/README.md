# evsiu Media device clients

Every client talks to the same BFF (`server/`) on the home network and gets a Jellyfin DeviceProfile built from **its
own** capabilities (`shared/quality/`). Video never goes through the Cloudflare tunnel: each client's first run
refuses a tunnel address, and the BFF refuses `/api/play` and `/api/stream` through it.

A feature is built for all of them: [docs/every-device.md](../docs/every-device.md).

## Device matrix

| Device | Client | Picture | Sound | Install | Status |
|---|---|---|---|---|---|
| **Fire TV Stick 4K** (Fire OS 6/7/8; 4K Max) | Android TV app: WebView UI + **Media3 native player** (`android-tv/`) | 4K HEVC Main10, **Dolby Vision 5/8, HDR10, HDR10+, HLG** (when the TV supports them); frame-rate matching via display modes (*Match Original Frame Rate* on) | **DD+ Atmos (E-AC-3 JOC) passthrough**, AC-3; TrueHD/DTS → E-AC-3 5.1 on the NAS (or the file's DD+ Atmos track) | Downloader → `http://<nas>:8095/get/firetv`, or `adb install` ([INSTALL-FIRETV.md](android-tv/INSTALL-FIRETV.md)) | Code complete, core logic tested; APK from CI; **needs the on-TV test plan below** |
| **Fire TV Cube** (2nd/3rd gen) | same APK | as above + AV1 (3rd gen); Ethernet reported as a ~94 Mbps cap | DD+ Atmos passthrough; DTS/TrueHD only if the Cube reports them over HDMI | same | same |
| Fire TV Stick 4K **Select** (Vega OS) | — | — | — | **Can't sideload** (not Android) | Not supported |
| **NVIDIA Shield TV** | same APK | HEVC Main10 4K, Dolby Vision, HDR10, HLG (no HDR10+); *Match content frame rate* | **TrueHD Atmos, DTS-HD MA / DTS:X, DD+ Atmos bitstream** (lossless) | `/get/android` in a browser, *Send Files to TV*, or `adb install` | Code complete; untested on device |
| **Google TV / Android TV** (Hisense, TCL, Sony, Philips TVs; Google TV Streamer, Chromecast with Google TV) | same APK | what the device's decoders and display report (DV/HDR10+/AV1 on the Streamer and on panels that have them) | per HDMI AudioCapabilities (typically DD+ Atmos) | Downloader (Play Store) → `http://<nas>:8473/get/googletv` ([INSTALL-GOOGLETV.md](android-tv/INSTALL-GOOGLETV.md)) | Code complete; runs on the Google TV (Android 14) and Android TV 11 emulator images in CI (`tv-emulators.yml`); untested on a real TV |
| **Samsung S95 (Tizen 7/8)** | packaged web app (`tizen/`, `npm run build:tizen`) | HEVC Main10 4K, HDR10, HDR10+, HLG (DV base layer only) | E-AC-3 Atmos / AC-3 passthrough via the TV | Tizen VS Code extension ([docs/tizen.md](../docs/tizen.md)); CI uploads a .wgt (signed when certificates are in secrets) | Existing; AVPlay engine still a known gap |
| **LG webOS** (webOS 22+) | launcher package (`webos/`) that frames the NAS's own web app (updates with every NAS deploy) | 4K HEVC/AV1, HDR10, HLG (DV base layer only) | DD / DD+ Atmos to the TV or soundbar (Digital Sound Out: Passthrough); no DTS/TrueHD | `ares-install` in Developer Mode ([webos/README.md](webos/README.md)) | Launcher tested in Chromium with the LG user agent (`e2e/webos.spec.ts`); untested on a TV |
| **Apple TV 4K** | native SwiftUI thin client (`apple-tv/`) | HEVC Main10, **Dolby Vision 5/8, HDR10, HDR10+ (3rd gen), HLG**; Match Content | DD+ Atmos (decoded, sent as Dolby MAT); **no TrueHD/DTS** (AVPlayer) → E-AC-3 5.1 | Xcode sideload (free Apple ID: 7 days; $99/yr: 1 year) or TestFlight ([APPLE-TV.md](apple-tv/APPLE-TV.md)) | Compiles in CI (macOS); untested on device. Alternative: Swiftfin / Infuse |
| **Zidoo Z9X 8K** (Android 11) | the same Android app with its own page engine (`gecko` build, GeckoView) + [evsiu Home](https://github.com/evsiu/evsiu-home) | as the box and TV report | lossless passthrough when box and soundbar support it | `/get/zidoo`, `/get/home`, then in-app updates | Pages checked on Gecko in CI, the app on an Android 11 emulator (`tv-emulators.yml`) |
| Browsers, phones, PWA | the web app | per browser ([docs/playback.md](../docs/playback.md#picture-and-sound-quality)) | per browser | open the URL | Existing |

## Fire TV Stick 4K: test plan

What to check on the TV after installing ([INSTALL-FIRETV.md](android-tv/INSTALL-FIRETV.md)), with the soundbar on
eARC. Fire TV settings first: *Match Original Frame Rate* **On**, *Dynamic Range* **Adaptive**, *Surround Sound*
**Best Available**.

| # | Check | How | Pass |
|---|---|---|---|
| 1 | First run refuses the tunnel | Enter `https://media.evsiu.com` from outside the split-horizon DNS, or a tunnel hostname | "goes through the Cloudflare tunnel" message; the LAN address connects |
| 2 | 10-foot layout | Profiles → Home | Full 1920-px TV layout with the left glass sidebar, D-pad focus moving, and Back working (sidebar, then pages). Menu on *Who's watching?* offers *Change server*. |
| 3 | **4K HDR10+ title plays** | Play a 4K HDR10+ film (e.g. a WEB-DL tagged HDR10+) → press **Menu (☰)** / ⓘ | The TV shows its HDR10+ badge. The Info panel says `3840×2160 hevc … HDR10 / HDR10+ (PQ)` and the quality line says *Direct play · 2160p HEVC HDR10+*. The NAS's Jellyfin dashboard shows **Direct Play**, not transcoding. |
| 4 | Dolby Vision | Play a DV profile 8 title | The TV's Dolby Vision badge; Info shows *Dolby Vision* or HDR (PQ) |
| 5 | **Atmos lights up on the soundbar** | Play a title whose track is *Dolby Digital Plus + Dolby Atmos* | The soundbar shows **Dolby Atmos**. Info: `Audio: Dolby Digital Plus Atmos 6ch · passthrough`. For a TrueHD Atmos file, the BFF should pick the DD+ Atmos track if there is one; if only TrueHD exists, expect *E-AC-3 5.1 converted* (no Atmos), which is the documented Fire TV limit. |
| 6 | **Frame rate matches** | Play a 23.976 fps film | The TV briefly blanks and its info banner shows **24p / 23.976 Hz**. Info: `Display: 3840×2160 @ 23.976 Hz`. On return to the UI the TV goes back to 60 Hz. |
| 7 | Seek UI | Left/Right (hold), Rewind/FF keys, Down to the buttons, ⟲10/10⟳ | Glass transport in the app's colours. The scrubber thickens on focus, the seal-coloured target marker appears while holding, and the seek lands about 0.7 s after release. |
| 8 | Subtitles | Subtitles → an embedded SRT, a PGS, and an ASS track | Text in IBM Plex with a shadow; PGS bitmaps; ASS positioned |
| 9 | Skip Intro / Next Episode | An episode with Jellyfin media segments | *Skip Intro* capsule during the intro; *Next Episode* in the credits starts the next episode |
| 10 | **Resume syncs with the web app** | Watch 10+ minutes, press Back to stop. On a laptop, open the web app with the same profile. | Continue Watching shows the title at the same position (±10 s). *Resume* there starts at that point. Then resume on the Fire TV from the web position after watching more on the laptop. |
| 11 | Pause / Home | Pause, wait, press Home | Jellyfin's dashboard shows the session paused and then stopped; the position is saved |
| 12 | Tunneled playback (optional) | Info → Tunneled playback On, play again | Plays with no A/V drift; turn it off again if subtitles disappear |
| 13 | Update in place | Install a newer CI build via Downloader | Installs over the old one and keeps the server setting |

## Hook-ups for the coordinator (web/ and server/)

**Applied in round 8** (all three, exactly as below): `detectCaps()` returns the shell's `nativeCaps()`, the player
hands sessions to `handOffToNative()` (and doesn't pre-buffer under the shell), and `buildApp()` calls
`registerApkRoutes(app)`. Covered by `tests/contract/apk.test.ts` (`/get/firetv` → 302 → APK through the real BFF,
tunnel refused) and `e2e/c8-player.live.spec.ts` (an injected fake `window.evsiuNative`: its caps reach `/api/play`,
the spec it receives, event reporting, `closed` → back). Deploy side still needs `ANDROID_APK_DIR` (or `_PATH` / `_URL`).

The clients work without these. Without them, though, the Android app plays in the WebView's `<video>` (no
passthrough or HDR switching) and the `/get/…` links don't exist. All three were applied to a scratch copy of the
repo: `tsc` for web and server, `npm run lint:compat` and the server bundle all passed, and `/get/firetv` was served
over HTTP.

1. **`web/src/quality/detect.ts`** — use the shell's measured capabilities:
   ```ts
   import { nativeCaps } from '../native/bridge';            // with the other imports
   // first lines of detectCaps():
     if (detected) return detected;
     const nc = nativeCaps();                                 // + these two lines
     if (nc) return (detected = nc);
   ```
2. **`web/src/player/Player.tsx`** — hand the session to the native player, and don't pre-buffer it in the page:
   ```ts
   import { handOffToNative, hasNativePlayer } from '../native/bridge';   // with the other imports
   // first line inside afterStart's callback:
     if (handOffToNative(s, source, nav)) return setPhase('loading');
   // the prebufferEarly line becomes:
   const prebufferEarly = fastLoad() && !hasNativePlayer() && session?.protocol === 'direct';
   ```
3. **`server/src/app.ts`** — the APK links:
   ```ts
   import { registerApkRoutes } from '../../clients/server/apk-routes';   // with the other imports
   // in buildApp(), just before "// SPA (built web app)…" (before the static/notFound handlers):
   registerApkRoutes(app);
   ```
   Deploy side: done in `deploy/compose.yml` — `ANDROID_APK_DIR=/apk`, filled by the `apk-fetch` service from the
   `android-latest` GitHub prerelease (SHA256SUMS-verified; deploy/RUNBOOK.md §11).
4. Optional, for `npm test` coverage: move `clients/server/apk-routes.check.ts` into a vitest under `tests/` (it is a
   plain assert script today, run by CI via `npx tsx`).

New file already in place: `web/src/native/bridge.ts` (inert unless `window.evsiuNative` exists).
