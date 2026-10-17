# Watching evsiu Cinema on every device

One address everywhere: **`https://cinema.evsiu.com`**.

- **At home:** AdGuard points that name at the NAS, so everything stays on your network.
- **Away:** turn on **Tailscale** first, and the same address reaches home over WireGuard.
- **Without Tailscale:** the address still opens the app through the Cloudflare tunnel, behind Cloudflare Access (email code). You can browse, request titles and manage profiles, but **video is blocked on that path**: Cloudflare's terms don't allow it, and T-Mobile's ~18 Mbps upload couldn't carry it anyway.

The direct LAN fallback is `http://192.168.12.91:8095`. It works at home even if DNS is down.

| Where you are | What to do first | Video? |
|---|---|---|
| Home Wi-Fi or Ethernet | nothing | yes, full quality (remuxes, Atmos) |
| Away, on Tailscale | open the Tailscale app → Connect | yes, capped at about 8 Mbps per stream by the home upload (two at once) |
| Away, no Tailscale | sign in with Cloudflare Access | browse and request only |

Guests: an admin creates an invite in **Settings → Profiles & sharing → Invite someone**. The guest opens the link, picks a name, avatar and PIN, and gets their own profile, My List and Continue Watching. For video from outside your home, share the NAS node with them in Tailscale (admin console → Machines → Share).

---

## Fire TV Stick 4K and Fire TV Cube

The evsiu Cinema Android TV app has the native player: 4K HDR10, HDR10+ and Dolby Vision, Dolby Atmos (DD+) passthrough, and automatic frame-rate matching. Full steps: [clients/android-tv/INSTALL-FIRETV.md](clients/android-tv/INSTALL-FIRETV.md).

1. **Settings → My Fire TV → About.** Click the device name 7 times to unlock **Developer options**.
2. **Settings → My Fire TV → Developer options → Install unknown apps → Downloader: On.** First install **Downloader** (by AFTVnews) from the Appstore.
3. Open Downloader and enter **`http://192.168.12.91:8095/get/firetv`**. It installs the latest build. Open it.
4. First run: the app finds the server on the LAN, or you enter `http://192.168.12.91:8095`. Pick your profile.
5. Best picture and sound, under **Settings → Display & Sounds**:
   - Display → **Match Original Frame Rate: On**
   - Dynamic Range Settings → **Adaptive**
   - Color Format → **Auto**
   - Audio → Surround Sound → **Best Available**
   - **Dolby Atmos Processing: On**
6. Away from home: install **Tailscale** from the Amazon Appstore and sign in.

Limits: Fire TV can't pass through lossless TrueHD or DTS-HD. Those films play the file's DD+ Atmos track when it has one, otherwise 5.1. The **Fire TV Stick 4K Select** runs Vega OS and can't install apps outside the Appstore.

## Google TV, Chromecast with Google TV, Google TV Streamer, NVIDIA Shield, Sony/TCL TVs

Same app (`/get/android`).

- **Shield:** open `http://192.168.12.91:8095/get/android` in a browser such as TV Bro, or use *Send Files to TV* from your phone, or `adb install`.
- **Google TV devices:** enable Developer options (Settings → System → About → Android TV OS build, click 7 times), allow unknown apps for the file manager or Downloader, then open the same link.
- **Shield is the best box for audio:** it passes through lossless **TrueHD Atmos and DTS-HD MA / DTS:X**.
  - Settings → Display & Sound → Advanced → **Match content frame rate: Seamless only** (or Always), and **Dynamic range: Match content**.
  - Surround sound → **Auto**.
- Away from home: Tailscale from Google Play.
- Casting: the web app on an Android phone can cast to these with the cast button in the player.

## Samsung TV (your S95)

Packaged Tizen app (`tizen/`). Install it once from a computer with the Tizen extension for VS Code ([README.md](README.md), section "Samsung TV"). Steps:

1. Enable Developer Mode on the TV: Apps → type 1 2 3 4 5 → On, and enter the computer's IP.
2. Run `npm run build:tizen`.
3. Install the package.

S95 settings:
- Picture Mode **Filmmaker Mode**, HDR10+ **Adaptive**, Auto HDR Remastering **Off**.
- Sound Output **Receiver (HDMI-eARC)**, Digital Output Audio Format **Auto / Pass-Through**, Dolby Atmos **On**.

Limits: Samsung has no Dolby Vision (the TV shows HDR10 or HDR10+), and Tizen apps can't pass through TrueHD or DTS. The TV's Ethernet port tops out around 94 Mbps, so use Wi-Fi 6 for big remuxes. For lossless audio on the S95, use a Shield.

## LG TV (webOS 22 and newer)

1. Install **Developer Mode** from the LG Content Store and sign in.
2. Turn on Dev Mode Status and Key Server.
3. On a computer: `ares-setup-device`, then `ares-install com.evsiu.cinema_*.ipk`. Get the `.ipk` from the GitHub build ([clients/webos/README.md](clients/webos/README.md)).

LG's Developer Mode session expires after 50 hours unless you extend it in the app (*Extend*). Browser-based apps on webOS get HDR10 but no Dolby Vision, Atmos passthrough or frame-rate matching. For those, put a Fire TV Cube or Shield on the LG.

## Vizio TV

There's no app store we can install into. Two options:
- plug in a Fire TV or Shield (best);
- cast from a phone (Chromecast built in).

## Apple TV 4K

A native SwiftUI app ([clients/apple-tv/APPLE-TV.md](clients/apple-tv/APPLE-TV.md)). It needs a Mac with Xcode:
- **Free Apple ID:** the app must be re-installed every 7 days.
- **Apple Developer, $99/yr:** it stays installed for a year; TestFlight works too.

Zero-effort alternative today: **Swiftfin** (free) or **Infuse** (best audio and picture) pointed at Jellyfin `http://192.168.12.91:8096`. Your Continue Watching stays in sync, because the app writes progress back to Jellyfin.

Settings → Video and Audio → **Match Content: Range and Frame Rate On**. Apple TV converts TrueHD and DTS to multichannel PCM or DD+, so there's no lossless bitstream.

Away from home: Tailscale is in the tvOS App Store.

## iPhone and iPad

1. Open **`https://cinema.evsiu.com`** in Safari.
2. Tap Share → **Add to Home Screen**. It runs full-screen like an app.

**AirPlay** to an Apple TV or AirPlay TV: the player's AirPlay button. Away from home, turn on the Tailscale app.

## Android phone and tablet

Chrome → `https://cinema.evsiu.com` → menu → **Install app**. Casting: the player's cast button. Away from home: Tailscale.

## Mac, PC and Chromebook

Any current Chrome, Edge, Safari or Firefox at `https://cinema.evsiu.com`. Chrome and Edge also offer **Install** in the address bar.

- **4K HDR:** works in Safari on a Mac, and in Edge on Windows with the HEVC extension.
- **Dolby Atmos:** browsers don't pass it through; use a TV device for that.

## What every device shares

Profiles, avatars and PINs, My List, Continue Watching with resume points, requests, and Live TV. All of it lives on the NAS (Jellyfin plus the BFF's progress ledger), so you can stop on the Fire TV and resume on your phone.

## When something doesn't work

| Symptom | Fix |
|---|---|
| "Goes through the Cloudflare tunnel" / no video away from home | Turn on Tailscale. |
| App can't find the server | Use `http://192.168.12.91:8095`. Check the media container is up: `pct status 120` on the Proxmox host. |
| Fire TV app won't install | Unknown apps must be allowed for Downloader. A Vega OS stick can't sideload. |
| No Atmos on the soundbar | Soundbar on the TV's eARC port, TV audio set to Pass-Through or Auto, Fire TV Surround **Best Available**. |
| Picture judders at 24 fps | Turn on frame-rate matching on the device (see above). |
