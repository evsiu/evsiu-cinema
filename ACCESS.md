# Watching evsiu Media on every device

One address everywhere: **`https://media.evsiu.com`**.

- **At home:** AdGuard points that name at the NAS, so everything stays on your network.
- **Away:** turn on **Tailscale** first, and the same address reaches home over WireGuard. Tailscale's split DNS asks the home AdGuard for every `evsiu.com` name, so it's the same fast path as on the sofa ([RUNBOOK §8.5](deploy/RUNBOOK.md)).
- **HTTPS everywhere:** the name has a real certificate (Let's Encrypt through NPM), so *Add to Home Screen*, *Install app* and offline downloads work at home and on Tailscale.
- **Without Tailscale:** the address still opens the app through the Cloudflare tunnel, behind Cloudflare Access (email code). You can browse, request titles and manage profiles, but **video is blocked on that path**: Cloudflare's terms don't allow it, and T-Mobile's ~18 Mbps upload couldn't carry it anyway.

The direct LAN fallback is `http://<LXC_IP>:8095`. It works at home even if DNS is down, but it is plain HTTP: browsers won't install the app or keep offline downloads from it.
(`<LXC_IP>`, `<NAS_IP>` and other angle-bracket addresses are your real LAN values, kept out of git in `local/network.env`; see [RUNBOOK](deploy/RUNBOOK.md).)

| Where you are | What to do first | Video? |
|---|---|---|
| Home Wi-Fi or Ethernet | nothing | yes, full quality (remuxes, Atmos) |
| Away, on Tailscale | open the Tailscale app → Connect | yes, capped at about 8 Mbps per stream by the home upload (two at once) |
| Second house, TV with a streaming box | Tailscale on the box (Fire TV, Shield, Apple TV) | yes, same cap |
| Second house, Samsung/LG app | needs the site-to-site router there ([RUNBOOK §8.6](deploy/RUNBOOK.md)) | yes, same cap |
| Away, no Tailscale | sign in with Cloudflare Access | browse and request only |

Guests: an admin creates an invite in **Settings → Profiles & sharing → Invite someone**. The guest opens the link, picks a name and avatar, and gets their own profile, My List and Continue Watching.

### Watching with people outside the house

Guests use a browser; they don't need the app.

1. **Guest entrance.** Set `GUEST_PORT` and `GUEST_URL` (`deploy/.env.example`). On that port the app lists only the profiles that browser redeemed from an invite. It never shows the household's profiles, refuses admin calls, and counts every play as remote (the per-profile cap away from home; the ~18 Mbps upload carries about two remote streams).
2. **Tailscale share.** On the NAS the guest port is published on localhost only (`127.0.0.1:8474`), and `tailscale serve --bg --https=8443 http://127.0.0.1:8474` gives it HTTPS inside the tailnet (never `funnel`). Share the NAS machine with the guest (admin console → Machines → Share), and in the tailnet policy give `autogroup:shared` access to port 8443 **only**. Without that rule a shared user reaches every port on the NAS (Jellyfin, the *arr apps, Vaultwarden…).
3. **Invite.** With `GUEST_URL` set, invite links point at the guest entrance.
4. **Watch together.** Start a watch party in the player (share icon), then **Copy invite link**. The link opens the same title and joins the party. It is signed and lasts 6 hours. Pause, play and seek stay in sync (Jellyfin SyncPlay).

---

## Fire TV Stick 4K and Fire TV Cube

The evsiu Media Android TV app has the native player: 4K HDR10, HDR10+ and Dolby Vision, Dolby Atmos (DD+) passthrough, and automatic frame-rate matching. Full steps: [clients/android-tv/INSTALL-FIRETV.md](clients/android-tv/INSTALL-FIRETV.md).

1. **Settings → My Fire TV → About.** Click the device name 7 times to unlock **Developer options**.
2. **Settings → My Fire TV → Developer options → Install unknown apps → Downloader: On.** First install **Downloader** (by AFTVnews) from the Appstore.
3. Open Downloader and enter **`http://<LXC_IP>:8095/get/firetv`**. It installs the latest build (the NAS fetches every new CI build and checks its SHA-256 first). Open it.
4. First run: the app finds the server on the LAN, or you enter `http://<LXC_IP>:8095`. Pick your profile.
5. Best picture and sound, under **Settings → Display & Sounds**:
   - Display → **Match Original Frame Rate: On**
   - Dynamic Range Settings → **Adaptive**
   - Color Format → **Auto**
   - Audio → Surround Sound → **Best Available**
   - **Dolby Atmos Processing: On**
6. Away from home: install **Tailscale** from the Amazon Appstore and sign in. The app keeps using `https://media.evsiu.com`; nothing to change.

Limits: Fire TV can't pass through lossless TrueHD or DTS-HD. Those films play the file's DD+ Atmos track when it has one, otherwise 5.1. The **Fire TV Stick 4K Select** runs Vega OS and can't install apps outside the Appstore.

## Google TV, Chromecast with Google TV, Google TV Streamer, NVIDIA Shield, Sony/TCL TVs

Same app (`/get/android`).

- **Shield:** open `http://<LXC_IP>:8095/get/android` in a browser such as TV Bro, or use *Send Files to TV* from your phone, or `adb install`.
- **Google TV devices:** enable Developer options (Settings → System → About → Android TV OS build, click 7 times), allow unknown apps for the file manager or Downloader, then open the same link.
- **Shield is the best box for audio:** it passes through lossless **TrueHD Atmos and DTS-HD MA / DTS:X**.
  - Settings → Display & Sound → Advanced → **Match content frame rate: Seamless only** (or Always), and **Dynamic range: Match content**.
  - Surround sound → **Auto**.
- Away from home: Tailscale from Google Play.
- Casting: the web app on an Android phone can cast to these with the cast button in the player.

## Samsung TV (your S95)

Packaged Tizen app (`tizen/`). Install it once from a computer with the Tizen extension for VS Code ([README.md](README.md), section "Samsung TV"). CI also attaches the `.wgt` to the `tv-latest` GitHub release (signed only when the Samsung certificates are in the repository secrets). Steps:

1. Enable Developer Mode on the TV: Apps → type 1 2 3 4 5 → On, and enter the computer's IP.
2. Run `npm run build:tizen`.
3. Install the package.

S95 settings:
- Picture Mode **Filmmaker Mode**, HDR10+ **Adaptive**, Auto HDR Remastering **Off**.
- Sound Output **Receiver (HDMI-eARC)**, Digital Output Audio Format **Auto / Pass-Through**, Dolby Atmos **On**.

Limits: Samsung has no Dolby Vision (the TV shows HDR10 or HDR10+), and Tizen apps can't pass through TrueHD or DTS. The TV's Ethernet port tops out around 94 Mbps, so use Wi-Fi 6 for big remuxes. For lossless audio on the S95, use a Shield.

Away from home: Samsung TVs have no Tailscale app. At another house, plug in a Fire TV or Shield with Tailscale, or set up the site-to-site router ([RUNBOOK §8.6](deploy/RUNBOOK.md)).

## LG TV (webOS 22 and newer)

1. Install **Developer Mode** from the LG Content Store and sign in.
2. Turn on Dev Mode Status and Key Server.
3. On a computer: `ares-setup-device`, then `ares-install com.evsiu.cinema_*.ipk`. Get the `.ipk` from the `tv-latest` GitHub release (or the newest Actions run, [clients/webos/README.md](clients/webos/README.md)).

LG TVs have no Tailscale app either: away from home, same answer as Samsung.

LG's Developer Mode session expires after 50 hours unless you extend it in the app (*Extend*). Browser-based apps on webOS get HDR10 but no Dolby Vision, Atmos passthrough or frame-rate matching. For those, put a Fire TV Cube or Shield on the LG.

## Vizio TV

There's no app store we can install into. Two options:
- plug in a Fire TV or Shield (best);
- cast from a phone (Chromecast built in).

## Apple TV 4K

A native SwiftUI app ([clients/apple-tv/APPLE-TV.md](clients/apple-tv/APPLE-TV.md)). It needs a Mac with Xcode:
- **Free Apple ID:** the app must be re-installed every 7 days.
- **Apple Developer, $99/yr:** it stays installed for a year; TestFlight works too.

Zero-effort alternative today: **Swiftfin** (free) or **Infuse** (best audio and picture) pointed at Jellyfin `http://<LXC_IP>:8096`. Your Continue Watching stays in sync, because the app writes progress back to Jellyfin.

Settings → Video and Audio → **Match Content: Range and Frame Rate On**. Apple TV converts TrueHD and DTS to multichannel PCM or DD+, so there's no lossless bitstream.

Away from home: Tailscale is in the tvOS App Store (tvOS 17 or later). Sign in once; the app and Swiftfin/Infuse then reach home through it.

## iPhone and iPad

1. Open **`https://media.evsiu.com`** in Safari.
2. Tap Share → **Add to Home Screen**. It runs full-screen like an app.

**AirPlay** to an Apple TV or AirPlay TV: the player's AirPlay button. Away from home, turn on the Tailscale app.

## Android phone and tablet

Chrome → `https://media.evsiu.com` → menu → **Install app**. Casting: the player's cast button. Away from home: Tailscale.

## Mac, PC and Chromebook

Any current Chrome, Edge, Safari or Firefox at `https://media.evsiu.com`. Chrome and Edge also offer **Install** in the address bar.

- **4K HDR:** works in Safari on a Mac, and in Edge on Windows with the HEVC extension.
- **Dolby Atmos:** browsers don't pass it through; use a TV device for that.

## What every device shares

Profiles, avatars and PINs, My List, Continue Watching with resume points, requests, and Live TV. All of it lives on the NAS (Jellyfin plus the BFF's progress ledger), so you can stop on the Fire TV and resume on your phone.

## When something doesn't work

| Symptom | Fix |
|---|---|
| "Goes through the Cloudflare tunnel" / no video away from home | Turn on Tailscale. Still the tunnel with Tailscale on? The split-DNS entry for `evsiu.com` is missing or the subnet route isn't approved ([RUNBOOK §8.5](deploy/RUNBOOK.md)). |
| No *Install app* / *Add to Home Screen*, downloads vanish | You're on `http://<LXC_IP>:8095`. Use `https://media.evsiu.com`. |
| App can't find the server | Use `http://<LXC_IP>:8095`. Check the media container is up: `pct status 120` on the Proxmox host. |
| Fire TV app won't install | Unknown apps must be allowed for Downloader. A Vega OS stick can't sideload. |
| Downloader gets a text page "No Android TV APK is published" | The NAS hasn't fetched a build yet: `docker compose logs apk-fetch` (RUNBOOK §11, "TV apps"). |
| No Atmos on the soundbar | Soundbar on the TV's eARC port, TV audio set to Pass-Through or Auto, Fire TV Surround **Best Available**. |
| Picture judders at 24 fps | Turn on frame-rate matching on the device (see above). |
