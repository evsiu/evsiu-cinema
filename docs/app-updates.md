# Android / Fire TV app self-updates

The web UI is always current (the app's WebView loads the site from your server on every launch). This page is about the
native shell and player (`clients/android-tv`, package `com.evsiu.cinema.tv`). It updates itself from the APK on your NAS,
so you only run Downloader once.

## The flow

```
GitHub Actions (android.yml)          NAS                                      TV app
  build, sign with the                apk-fetch (compose service)              on launch / resume (max every ~6 h)
  'evsiu media' key                   downloads the release APK,                or "Check for updates"
  versionCode = GITHUB_RUN_NUMBER --> verifies SHA256SUMS, drops it in   -->   GET /api/app/android/latest
  rolling release android-latest      appdata/evsiu-cinema/apk/               versionCode > installed ?
                                      (ANDROID_APK_DIR)                        "Update available (vN)"
                                      BFF serves /get/firetv and              Update now: download with progress,
                                      /api/app/android/latest                  check size + SHA-256, PackageInstaller
                                                                               -> Android's "Install?" -> one click
```

1. **CI** builds a release APK, signed with the persistent `evsiu media` key, with `versionCode = GITHUB_RUN_NUMBER` (so it
   only ever goes up) and `versionName = 0.18.8` in a release, `0.18.8-<run>` in a build between two releases. People only ever see `0.18.8`, the
   same number on the web, every TV app and evsiu Home (`shownVersion` in `bridge.ts` and both `AppUpdate.kt`).
2. **apk-fetch** (see `deploy/setup/src/fetch-apk.ts`) copies it into `ANDROID_APK_DIR`
   (`/mnt/apps/appdata/evsiu-cinema/apk/evsiu-cinema-androidtv.apk` on the NAS) after verifying the release's `SHA256SUMS`.
3. **The BFF** (`clients/server/apk-routes.ts`, `apk-meta.ts`) serves that file at `/get/firetv` and describes it at
   `GET /api/app/android/latest`:

   ```json
   {"versionCode":57,"versionName":"0.18.8-57","sha256":"…64 hex…","size":12345678,
    "url":"/get/evsiu-cinema-androidtv.apk","minSdk":25,"package":"com.evsiu.cinema.tv"}
   ```

   `versionCode`, `versionName`, `minSdk` and `package` are read from the APK's compiled `AndroidManifest.xml` (a small
   binary-XML reader on top of `node:zlib`; no aapt). The result is cached by path + mtime + size, and the SHA-256 is computed
   once per file, so a new build is picked up on the next request without a restart. `404` when there is no readable APK
   (or `ANDROID_APK_URL` redirect mode is used: there is no file to describe). Like `/get/*`, it is refused with `403` when
   the request came through the Cloudflare tunnel: updates are a home-network thing (the app only accepts a LAN address anyway).
4. **The app** (`Updater.kt`, pure logic in `core/AppUpdate.kt`) asks the server it is configured for.

## The Zidoo and evsiu Home

One release holds three apps, and each asks for its own: Fire TV / Google TV ask for the `standard` build, the Zidoo's app asks with
`?engine=gecko`, evsiu Home with `?engine=home`. If the server doesn't have that build the answer is `404`, never another
app's build, and the Zidoo's app refuses a `standard` build on its own as well. Before anything is published, `scripts/apk-gate.ts` checks the
signing key, package, version code, Android level and processors of all three.

The creator's own server fetches them with every release too (`apk-fetch` in `deploy/truenas/compose.yml`, run from the app's image). A build
that is not in a release still goes there by hand and only with Edison's OK; `deploy/truenas/apk-publish.sh` shows what is served and fetches at once.

## What the user sees

- **Automatic check**: when the app starts or is resumed, at most once per ~6 h, never while a video plays. If a newer
  `versionCode` exists a small capsule "Update available (v0.18.8)" appears top-right of the main screen. Tap it, or
  press **Menu** on the remote, to open the update card.
- **In Settings**: when a newer build is on the server, **Update available** sits at the top of Settings (it opens the update
  card). **This TV > Check for updates** is always there with the installed version. Apps from before 7 Dec 2026 (no
  `update:1`) get a row that says to press Menu on Who's watching and takes you there.
- **On demand**: Menu on the profile picker -> **Check for updates**, or the **Check for updates** button on the Setup screen
  (works before the first connection, using the address typed in the field).
- **Update now**: the card shows download progress, the app verifies size and SHA-256 (a mismatch is thrown away), then hands
  the file to Android's installer. Fire TVs (manufacturer Amazon) get the plain "open this APK" screen (`ACTION_VIEW`, the
  same screen Downloader uses): on 8 Dec 2026 a committed PackageInstaller session on a Fire TV Stick 4K Max never showed its
  confirmation. Elsewhere the session is used, and if its screen hasn't appeared within 5 s the app opens the APK instead.
  The card's **Install** button opens the system screen again. Android shows its own **"Do you want to update this app?"** screen: that single
  Install click is the only thing the user does. Silent installs are impossible without device-owner rights, on Fire OS too.
  The app closes while it is replaced; open it again from the home screen.
- Back on the card while downloading cancels the download. Nothing is installed without pressing Update now, and the
  download/install steps refuse to start while the native player is open.
- Fallback: if the device refuses PackageInstaller sessions the app opens the APK with `ACTION_VIEW` through its own
  read-only content provider (`UpdateFileProvider`, serves only the downloaded update).

## What is manual, once

1. **Install this version the old way** (Downloader -> `http://<nas>:8473/get/firetv`, see `clients/android-tv/INSTALL-FIRETV.md`).
   Builds before this feature cannot update themselves.
2. **The first time you accept an update**, Android 8+ (Fire OS 7/8, Google TV, phones) asks to allow *this app* to install
   unknown apps. The card says so and has an **Open settings** button (Settings -> Apps -> Special access -> Install unknown
   apps -> evsiu Media -> Allow); press Back and the download continues by itself. Fire OS 6 (Android 7.1) has one global
   switch instead: Settings -> My Fire TV -> Developer options -> **Apps from Unknown Sources**. If a Fire OS build does not
   open the per-app screen directly, the button falls back to the general settings.
3. Afterwards each update is: "Update available" -> Update now -> Install.

## Signature must match

Android only replaces an app with a build signed by the **same key**. Updates therefore work only for builds signed with the
`evsiu media` key that CI uses (secrets `ANDROID_KEYSTORE_BASE64` etc.). A build signed with the debug key (CI without the
secrets, local builds) cannot replace a release-key install and vice versa: Android reports `INSTALL_FAILED_UPDATE_INCOMPATIBLE`
and the card says to uninstall once and reinstall from `/get/firetv`. Keep the keystore and its password safe: losing the key
means every TV has to be reinstalled by hand.

Debug builds (`com.evsiu.cinema.tv.debug`) are never offered the release APK (different package), and if
`APK_INCLUDE_DEBUG=true` puts a `-debug.apk` in the folder as the newest file, the endpoint will describe that one and the
release app will see a different package and ignore it; keep the flag off if you want updates to flow.

## Limits and notes

- `versionCode` must increase: CI uses the run number. Re-running an old workflow run does not produce a newer build.
- minSdk of the APK is compared with the device (`Build.VERSION.SDK_INT`); an APK the device cannot install is not offered.
- Free space: the app needs about twice the APK size (download + installer copy) and says so if the stick is full.
- Tests: `tests/contract/apk-latest.test.ts` (manifest reader with synthesized AXML in both string-pool encodings, endpoint,
  cache refresh, tunnel refusal) and `clients/android-tv/core/src/test/kotlin/.../AppUpdateTest.kt` (parsing, version compare,
  throttle, checksum; run with `GRADLE_HOME=/opt/gradle-8.14.3 clients/android-tv/core/localtest/run-local-tests.sh`).
