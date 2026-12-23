# evsiu Media for Android TV, Google TV, Fire TV and NVIDIA Shield

A small Android app that hosts the evsiu Media web UI in a WebView. It's the same React app that runs in the browser
and on the Samsung TV. Playback goes to a **native Media3/ExoPlayer** player, which a WebView can't match on these
boxes.

- Install on Fire TV: [INSTALL-FIRETV.md](INSTALL-FIRETV.md).
- Google TV, Android TV and Shield: open `http://<nas>:8095/get/android` in a browser, use *Send Files to TV*, or
  `adb install -r` the APK from the CI artifact.

```
 ┌──────────── MainActivity (WebView) ────────────┐        ┌──────── PlayerActivity (Media3) ────────┐
 │ http://<nas>:8095/?layout=tv  (hosted web app)  │        │ ExoPlayer + PlayerView (surface, subs)   │
 │  window.evsiuNative ── capabilities() ─────────┼─ DeviceProbe → :core CapabilityMapper → MediaCaps │
 │                     ── play(specJson) ─────────┼──────▶ direct-play / HLS URL from the BFF session  │
 │  window.__evsiuNativeEvent(json) ◀─ PlayerHub ◀┼────── start · progress(10 s) · pause · stop · ended│
 │  web/src/native/bridge.ts → /api/playback/report (BFF) — resume & ledger exactly as the web player   │
 └─────────────────────────────────────────────────┘        └──────────────────────────────────────────┘
```

## What the native player does

| | How |
|---|---|
| Right stream | The web app calls `/api/play` with the box's **real** capabilities (`evsiuNative.capabilities()`). The BFF builds the Jellyfin DeviceProfile with the existing builder (`shared/quality/profile.ts`). The native player receives the session's `/api/stream/<token>/…` URL, either direct play or fMP4 HLS. It needs no headers and no token. |
| Audio passthrough | `AudioCapabilities` (Media3) reports what the HDMI sink accepts: AC-3, E-AC-3, **E-AC-3 JOC (Atmos)**, AC-4, DTS, DTS-HD, DTS:X (UHD P2), TrueHD. These are mapped to `passthrough` / `losslessBitstream` / codec flags. Jellyfin then sends TrueHD and DTS untouched to a Shield, and converts them for a Fire TV Stick. ExoPlayer's `DefaultAudioSink` bitstreams by itself whenever the sink supports the encoding. HDMI hot-plug resets the cached capabilities. |
| HDR | `Display.HdrCapabilities` (plus `Display.Mode.getSupportedHdrTypes` on API 34+) and a hardware **dolby-vision** decoder → HDR10, HDR10+, HLG and DV ranges in the profile (DV profile 5 only if the decoder lists `dvheStn`). On an SDR TV, no HDR ranges are sent and the NAS tone-maps. |
| Frame rate | Android 12+: `Surface.setFrameRate(fps, FIXED_SOURCE, CHANGE_FRAME_RATE_ALWAYS)`. Fire OS 6/7/8 and Android ≤ 11: picks a display mode with `preferredDisplayModeId` (`:core FrameRateMatcher`: same resolution, exact rate first, then the smallest whole multiple, never 24.000 for 23.976). Fire OS needs *Match Original Frame Rate* turned on. On the Shield, use *Match content frame rate*. You can turn this off in the player's Info panel. |
| Tunneled playback | Option in the player's Info panel (`DefaultTrackSelector.setTunnelingEnabled`). Off by default. Applies from the next play. |
| Subtitles | SRT/VTT/ASS/SSA/PGS **embedded** in direct-played files (ExoPlayer renders them, styled in IBM Plex with a drop shadow). Side-loaded **VTT/ASS** from the session's subtitle URLs. Side-loaded PGS (`.sup`) isn't supported by Media3, but the same track is embedded in the MKV during direct play. |
| Transport | Glass panel in the app's tokens: scrubber, elapsed/remaining, quality line, ⟲10 ▶ 10⟳ · Subtitles · Audio · Info. There are no trickplay thumbnails. **Left/Right** seek ±10 s, holding speeds up to 30 s and then 60 s. **Down** goes to the buttons, **Back** hides the transport and then closes. The Skip Intro, Recap and Credits capsule (or *Next Episode*) comes from Jellyfin media segments. |
| Remote keys | Play/Pause, Rewind/Fast-forward, Next/Previous, Stop, Menu/Info, Captions, Audio track (`:core KeyMap`) |
| Resume | Asks "Resume from 1:23:45 / Start from the beginning" like the web player. Reports start, every 10 s, pause and stop through the page, so Jellyfin's resume point, the progress ledger and Continue Watching all update. |
| Next episode | At the end, or with *Next Episode* during credits, the app returns to the web app on `/play/<show>?episode=<next>`. |

**Device class.** `shared/quality/caps.ts` has no `android-tv` class. The app reports **`cls: "generic"`**, the
same class `shieldCaps()` uses for a Shield, plus an extra `native` block (`platform`, `model`, `deviceClass`:
`firetv-stick`, `firetv-cube`, `shield`, `google-tv` or `android-tv`) that the profile builder ignores. With
`generic` and `nativeHls: true`, `buildDeviceProfile` produces:

- every container ExoPlayer reads as direct play;
- fMP4 HLS with keyframe-aligned segments for transcodes;
- E-AC-3 5.1 as the conversion target when E-AC-3 plays, otherwise AAC 5.1;
- only the HDR ranges the TV shows.

`scripts/check-caps-profile.ts` runs the Kotlin mapper's golden outputs through the real builder in CI. The one
cosmetic side effect is the Jellyfin DeviceProfile *Name*, which reads "evsiu Media (generic)". A first-class
`android-tv` class would need a change in `shared/quality/` (the coordinator's area).

## Layout

```
clients/android-tv/
  settings.gradle.kts, build.gradle.kts, gradle.properties, gradle/libs.versions.toml, gradlew, gradle/wrapper/
  core/   plain Kotlin/JVM, no Android APIs: Json, Caps (MediaCaps + CapabilityMapper), CodecLevels, KeyMap,
          FrameRateMatcher, ServerCheck (first-run rules + origin lock), PlaySpec/PlayerEvents/Segments/SubtitlePick
          src/test: 32 tests + golden capability JSON (Fire TV Stick 4K, Shield, Cube on a 1080p SDR TV)
          localtest/: offline runner (kotlin-test stand-in + the Kotlin compiler shipped inside Gradle)
  app/    MainActivity (WebView, bridge, origin lock, Back/Escape, 1920-px viewport), SetupActivity (first run),
          PlayerActivity (Media3), DeviceProbe, NativeBridge, PlayerHub, ScrubBar, TvActivity (Back on API 25–36)
          res/: tokens (colors.xml), Jost + IBM Plex (res/font, API 26+), banner 320×180, launcher icons
  scripts/check-caps-profile.ts   golden caps → shared/quality/profile.ts (run in CI by ci.yml)
  store/  1280×720 banner + 512 icon (for an Appstore listing, if ever)
```

## Pinned versions (2026-10-17)

| | Version | Source |
|---|---|---|
| Android Gradle Plugin | **9.4.0** | developer.android.com/build/releases/gradle-plugin (Sept 2026; needs Gradle ≥ 9.6.0, JDK 17, API ≤ 37). AGP 9 compiles Kotlin itself (*built-in Kotlin*), so there is no `kotlin-android` plugin. |
| Gradle (wrapper) | **9.6.1** | git tag `v9.6.1` on gradle/gradle. The wrapper JAR was generated offline by Gradle 8.14.3 and is checked by `gradle/actions/wrapper-validation` in CI. |
| Kotlin | **2.4.10** | github.com/JetBrains/kotlin/releases ("Latest", 14 Jul 2026). Also used by AGP's built-in Kotlin through the root `plugins {}` block. |
| Media3 | **1.11.1** | github.com/androidx/media/releases (11 Sep 2026). The APIs used were checked against the 1.11.1 sources. |
| JUnit BOM | 5.13.4 | for `kotlin-test` on the JUnit Platform (Gradle 9 needs the launcher declared) |
| compileSdk / targetSdk / minSdk | 36 / 36 / **25** | 25 = Fire OS 6. Fire OS 7 = API 28, Fire OS 8 = API 30, Shield = API 30, Google TV Streamer = API 34. |

## Build

```bash
cd clients/android-tv
./gradlew :core:test                   # pure-Kotlin unit tests
./gradlew :app:lintStandardDebug       # Android lint (lint.xml lists the deliberate exceptions)
./gradlew :app:assembleStandardDebug   # app/build/outputs/apk/standard/debug/app-standard-debug.apk  (id com.evsiu.cinema.tv.debug)
./gradlew :app:assembleGeckoRelease    # the build with its own page engine (GeckoView) for boxes whose web view is too old (Zidoo)
EVSIU_KEYSTORE=… EVSIU_KEYSTORE_PASSWORD=… EVSIU_KEY_ALIAS=… EVSIU_KEY_PASSWORD=… ./gradlew :app:assembleStandardRelease
# without EVSIU_KEYSTORE the release APK is signed with the debug key
```

Offline check of the pure module (no Gradle, no network):
`GRADLE_HOME=/opt/gradle clients/android-tv/core/localtest/run-local-tests.sh`.

CI (`.github/workflows/android.yml`) runs `:core:test`, lint and the standard debug/release + gecko release builds, and
uploads `evsiu-cinema-androidtv-<version>.apk`. On `v*` or `android-v*` tags it also attaches the APK to a GitHub
Release. Release signing uses the `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
`ANDROID_KEY_PASSWORD` secrets.

Create a keystore once and keep it. A different key means uninstalling to update:

```bash
keytool -genkeypair -v -keystore evsiu-release.jks -alias evsiu -keyalg RSA -keysize 4096 -validity 36500
base64 -w0 evsiu-release.jks   # → ANDROID_KEYSTORE_BASE64
```

## Serving the APK from the NAS (`/get/firetv`, `/get/android`)

`clients/server/apk-routes.ts` adds the short links to the BFF. Once registered (see the hook-up in
`clients/README.md`), set one of these on the container:

- `ANDROID_APK_DIR=/apk`: serves the newest `*.apk` in the folder — what `deploy/compose.yml` sets; its `apk-fetch`
  service fills the folder from the `android-latest` prerelease (and version tags) with a read-only token, checking
  `SHA256SUMS-android` first (deploy/RUNBOOK.md §11);
- `ANDROID_APK_PATH=/apk/evsiu-cinema-androidtv.apk`: serves one file;
- `ANDROID_APK_URL=https://…`: redirects to a download elsewhere. A GitHub Release asset only works for a public
  repo, because Downloader can't log in — which is why the NAS fetches the private release instead.

CI publishing (`.github/workflows/android.yml`): every push to `main` moves the `android-latest` prerelease to that
commit with `evsiu-cinema-androidtv.apk`, `evsiu-cinema-androidtv-debug.apk` and `SHA256SUMS-android` (uploaded last);
`v*` / `android-v*` tags make a versioned release with `evsiu-cinema-androidtv-<version>[-debug].apk`.

Requests through the Cloudflare tunnel get a 403 (`APK_VIA_TUNNEL=allow` turns that off).

## What was verified where

- **Here (offline sandbox):**
  - `:core` compiled with `-Werror` and its 32 tests passed. The compiler was the one bundled in Gradle 8.14.3
    (Kotlin 2.0.21), with a stand-in for kotlin-test.
  - The golden capability JSON built valid profiles through `shared/quality/profile.ts` and `audio.ts`.
  - **All `app/` Kotlin type-checked** against the Android API 36 `android.jar` plus hand-written stubs of the Media3
    1.11.1 APIs it uses. The signatures were copied from the 1.11.1 sources.
  - The web bridge was simulated in Node.
  - The 1920-px viewport trick was checked in Chromium's mobile emulation (960×540 at DPR 2, like Fire TV): the page
    lays out at 1920 CSS px in the TV layout.
- **Only in CI / on a device:**
  - Gradle resolution of AGP 9.4.0, Kotlin 2.4.10 and Media3 1.11.1 from Google Maven and Maven Central (not reachable
    from the sandbox).
  - Resource linking (aapt2), R8, Android lint, the APKs.
  - Actual playback, passthrough, HDR and frame-rate switching on a Fire TV, Cube, Shield or Google TV.
  - The WebView viewport on a real Fire OS WebView.
  - `onBackInvokedCallback` on Android 13+ boxes.
