# Installing evsiu Cinema on a Fire TV

Covers the **Fire TV Stick 4K** (1st gen 2018, 4K Max, 4K 2nd gen; Fire OS 6/7/8) and the **Fire TV Cube** (2nd and
3rd gen). The app is sideloaded: it is not in the Amazon Appstore.

> **Fire TV Stick 4K Select (2025) can't run it.** That model runs **Vega OS** (Amazon's Linux-based OS), not Fire
> OS. It only installs Vega apps from the Appstore, with no Android APKs and no sideloading. Use a Fire OS stick or Cube,
> a Google TV device, or a Shield.

## Before you start

- The NAS must be serving evsiu Cinema on the LAN, for example `http://192.168.1.20:8095`, or
  `https://cinema.evsiu.com` with the AdGuard split-horizon rewrite.
- The server must publish the APK. With `deploy/compose.yml` this is automatic: CI publishes every main build as the
  `android-latest` prerelease, the `apk-fetch` service downloads it into `/srv/appdata/evsiu-cinema/apk` after checking
  its SHA-256, and the app serves it (`ANDROID_APK_DIR=/apk`). It only needs `GITHUB_RELEASE_TOKEN` in `.env`
  (deploy/RUNBOOK.md §11, "TV apps"). To check, open `http://<nas>:8095/get/firetv` in a browser on your computer: it
  should download `evsiu-cinema-androidtv.apk`. Without compose: put the APK from the **Android TV app** workflow run
  (artifact `android-tv-apk`) or a release into a folder and set `ANDROID_APK_DIR` (or `ANDROID_APK_PATH`).
- The Fire TV must be on the **home network**. The `/get/…` links refuse requests that come through the Cloudflare
  tunnel, and so does video.

## 1. Turn on Developer Options

1. **Settings → My Fire TV → About.**
2. Highlight the first line (the device name, e.g. *Fire TV Stick 4K*) and press **Select 7 times**. You'll see
   *"No need, you are already a developer"* or *"You are now a developer"*.
3. Press Back. **Developer Options** now appears in **Settings → My Fire TV**.
4. **Developer Options → ADB debugging → On.** This is only needed for the `adb` method below. It doesn't hurt otherwise.

(On older Fire OS 6 firmware, Developer Options is always visible and the setting is called *Apps from Unknown
Sources*.)

## 2. Install Downloader and allow it to install apps

1. From the Fire TV home screen: **Find → Search**, type **Downloader**, and install *Downloader* by AFTVnews (free,
   orange icon).
2. **Settings → My Fire TV → Developer Options → Install unknown apps → Downloader → On.**

## 3. Install evsiu Cinema

1. Open **Downloader**. On the **Home** tab, select the URL box.
2. Type the short link to your server:

   ```
   http://192.168.1.20:8095/get/firetv
   ```

   Use your NAS's address. `https://cinema.evsiu.com/get/firetv` also works at home if the split-horizon DNS rewrite
   is in place.
3. Select **Go**. Downloader follows the redirect to the newest APK and downloads it. The file is about 6–8 MB.
4. When Android shows the installer, select **Install**, then **Done**. Downloader then offers to delete the APK file.
   Select **Delete** twice, because you don't need it any more.
5. **Home → Your Apps & Channels → See all**: evsiu Cinema is at the end of the list. Highlight it, press the **Menu**
   (☰) button, and choose **Move to front** to pin it to the home row.

### First start

The app asks for the server address. It's the same screen as the Samsung app. Enter the LAN address
(`http://192.168.1.20:8095`). Before saving, the app checks `/api/config` and **refuses an address that answers
through the Cloudflare tunnel**. To change the address later, press **Menu (☰)** on the *Who's watching?* screen
and choose **Change server**. If the server is unreachable, the app also shows a *Change server* button.

### Alternative: `adb` from your computer

```bash
adb connect 192.168.1.50:5555          # the Fire TV's IP: Settings → My Fire TV → About → Network
# the first time, accept "Allow USB debugging?" on the TV (tick "Always allow from this computer")
adb install -r evsiu-cinema-androidtv-0.1.0.apk
adb shell am start -n com.evsiu.cinema.tv/.MainActivity
```

`-r` replaces an installed copy and keeps its settings.

## 4. Fire TV settings for the best picture and sound

Menu names below are from Fire OS 7/8 (2023–2026 firmware). Older firmware uses slightly different names in the same
places.

**Settings → Display & Sounds → Display**

| Setting | Value | Why |
|---|---|---|
| Video Resolution | **Auto (up to 4K Ultra HD)** | Lets the stick negotiate 2160p with the TV |
| **Match Original Frame Rate** | **On** | Films switch the TV to 23.976 Hz, which avoids 3:2 judder. The app asks for the matching display mode. Fire OS only honours that request with this setting on. |
| **Dynamic Range Settings** | **Adaptive** | The TV switches to HDR10, HDR10+, Dolby Vision or HLG for HDR titles and stays in SDR for the menus. *Always HDR* tone-maps SDR and looks washed out. |
| Color Format | **Auto** | Use *YCbCr* only if your TV shows banding |
| Color Depth | **Up to 12 bit** | Needed for 12-bit Dolby Vision output |

**Settings → Display & Sounds → Audio**

| Setting | Value | Why |
|---|---|---|
| **Surround Sound** | **Best Available** | Use *Dolby Digital Plus* if you prefer. Either lets E-AC-3 (incl. **Atmos / JOC**) pass through to the soundbar. *Stereo* forces a downmix. |
| **Dolby Atmos Processing** (where shown) | **On** | Keeps Atmos object metadata in the DD+ bitstream |
| Dolby Digital Output / Audio passthrough | **Best Available / On** (wording varies) | The soundbar decodes, not the stick |
| AV Sync Tuning | Adjust only if lips drift | |

**HDMI**: connect the stick or Cube to the **eARC/ARC** port of the soundbar or TV (or through an AVR), with
**HDMI-CEC** on. Turn on the TV's *Input Signal Plus / HDMI UHD Color* (the name depends on the TV brand) for that
HDMI input, otherwise 4K HDR negotiation falls back to 1080p.

**Network**: the Fire TV Stick 4K is Wi-Fi only. Use 5 GHz, and keep the router in the same room for 4K remuxes
(60–80 Mbps peaks). The Amazon Ethernet adapter and the Cube's port are 10/100: the app reports a ~94 Mbps cap to
the server, so smart start knows.

### What the Fire TV plays natively

The app reports the real capabilities of the stick, the TV and the soundbar to the server: decoders, the display's
HDR types and HDMI audio passthrough. Jellyfin then only converts what this chain can't take.

| | Fire TV Stick 4K / 4K Max | Fire TV Cube (3rd gen) |
|---|---|---|
| Video | HEVC Main10 4K, H.264, VP9 (4K Max 2nd gen and Cube 3rd gen add AV1) | HEVC Main10 4K, H.264, VP9, AV1 |
| HDR | Dolby Vision (profile 5 and 8), HDR10, HDR10+, HLG, but only if the TV supports it | same |
| Audio passthrough | AC-3, E-AC-3 incl. **Dolby Atmos (DD+ JOC)**. TrueHD and DTS-HD are not available on these devices, so the server converts them to E-AC-3 5.1, or picks the DD+ Atmos track when the file has one. | AC-3, E-AC-3 incl. Atmos. DTS/TrueHD only if the Cube reports them over HDMI. |
| Frame rate | Display-mode switching (needs *Match Original Frame Rate*) | Display-mode switching |

To see what's actually happening, press **Menu (☰)** or select **ⓘ** during playback. The Info panel shows the video
(resolution, codec, frame rate, HDR or SDR), the audio (*passthrough* or *decoded on this device*) and the display mode
(e.g. `3840×2160 @ 23.976 Hz`).

## Updating

- **Same steps as installing.** Open Downloader, enter the same `…/get/firetv` link, and install. Android updates the
  app in place and keeps the server setting.
- If Android says **"App not installed"** during an update, the new APK is signed with a different key. This happens,
  for example, when switching from a debug-key build to a build signed with the release keystore. Uninstall evsiu
  Cinema first (**Settings → Applications → Manage Installed Applications → evsiu Cinema → Uninstall**), then install
  again and re-enter the server address.
- CI numbers every build (`versionCode` = workflow run number), so a newer build always installs over an older one.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Downloader: *"Error: Not Found"* or a text file about `ANDROID_APK_PATH` | The server has no APK yet. Set `ANDROID_APK_DIR` or `ANDROID_APK_PATH` on the container (see *Before you start*). |
| Downloader: 403 *"Install the app from home"* | The address went through the Cloudflare tunnel. Use the LAN IP. |
| The first-run screen says *"goes through the Cloudflare tunnel"* | Same cause. Use the LAN IP, or set up the AdGuard rewrite for `cinema.evsiu.com`. |
| No Atmos on the soundbar | Check that Surround Sound is *Best Available* and that the soundbar is on eARC. The title needs a DD+ Atmos or TrueHD Atmos track: the latter arrives as DD+ Atmos only if the server converted it **with** objects, and Jellyfin's E-AC-3 encoder doesn't keep them. Look at the Info panel's audio line. |
| The TV doesn't change refresh rate | Turn on *Match Original Frame Rate*. Some TVs need *Auto Low Latency / Game mode* **off** for 24p. |
| Picture is dim or washed out | *Dynamic Range Settings* must be *Adaptive*, not *Always HDR* |
