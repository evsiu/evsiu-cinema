# evsiu Cinema on Apple TV

tvOS has **no web view** (no WKWebView, no Safari), so the web app can't be wrapped the way it is on Android TV,
Samsung or LG. There are three realistic paths.

## 1. The native tvOS client in this folder

`clients/apple-tv` is a SwiftUI app that talks to the same BFF the web app uses (`shared/api.ts`):

| Screen | BFF calls |
|---|---|
| First run | `GET /api/config`. Refuses demo mode and the Cloudflare tunnel, like the TV packages. |
| Who's watching | `GET /api/profiles`, `POST /api/login` (PIN in an alert) |
| Home | `GET /api/home`: hero plus the merged rows, with the backdrop following focus |
| Title | `GET /api/title/:kind/:id`: Play/Resume/Start over, seasons and episodes. *On demand* titles get **Request** (`POST /api/request`, then `GET /api/status/:id` until ready). |
| Player | `POST /api/play/:id` with Apple TV capabilities, then `AVPlayerViewController` on the session URL (HLS or MP4). Reports `start`, `progress` every 10 s, `pause` and `stop` to `/api/playback/report`, so resume points, Continue Watching and the progress ledger stay in sync with the web app. |

It uses the Taliesin tokens and fonts (Jost, IBM Plex Sans) and the tvOS card focus style. The player is the system
one, which brings:

- Siri Remote scrubbing;
- subtitle and audio menus;
- Skip Intro, Recap and Credits as a *contextual action* from Jellyfin media segments;
- **Match Content** frame rate and dynamic range (`appliesPreferredDisplayCriteriaAutomatically`), provided *Settings
  → Video and Audio → Match Content* is on.

It's a deliberately **thin** client. Search, My List, Live TV, profiles admin, multiview and the rest of the web
app's surfaces are not here.

### Picture and sound on Apple TV

The app sends `cls: "apple"` capabilities: HEVC Main10, **Dolby Vision (profile 5 and 8)**, HDR10, **HDR10+ (Apple TV
4K 3rd gen)** and HLG, read from `AVPlayer.availableHDRModes`; E-AC-3 including Atmos, AC-3, AAC, FLAC and LPCM;
containers MP4, MOV and HLS.

- **AVPlayer can't open MKV.** Jellyfin remuxes MKV to fMP4 HLS with the video copied, so no quality is lost.
- **AVPlayer can neither decode nor bitstream TrueHD or DTS** (any flavour, including DTS-HD MA and DTS:X). Those
  tracks are converted to E-AC-3 5.1 by Jellyfin, or the BFF picks the file's DD+ Atmos track when there is one.
  TrueHD Atmos therefore never reaches the soundbar as TrueHD from this app.
- tvOS decodes Dolby Digital Plus Atmos itself and sends it to the receiver as **Dolby MAT** (multichannel PCM with
  Atmos metadata). Soundbars and AVRs that support MAT over eARC show *Atmos*.

### Build and run

```bash
brew install xcodegen
cd clients/apple-tv && xcodegen generate && open EvsiuCinemaTV.xcodeproj
```

CI (`.github/workflows/apple-tv.yml`) generates the project and runs `xcodebuild build` for the tvOS simulator
without signing. That proves it compiles. It doesn't produce an installable build.

### Getting it onto the Apple TV

| Option | Cost | Lasts | Steps |
|---|---|---|---|
| **Xcode + free Apple ID** | free | **7 days**, then re-run from Xcode. At most 3 sideloaded apps per device. | Xcode → Settings → Accounts: add your Apple ID. In the target's *Signing & Capabilities*, pick your *Personal Team* and a unique bundle ID if needed. On the Apple TV: Settings → Remotes and Devices → **Remote App and Devices** (Mac and TV on the same network). In Xcode → Window → **Devices and Simulators**, pair the Apple TV. Choose it as the run destination and press ⌘R. |
| **Apple Developer Program** | $99/yr | **1 year** per install, re-signed from Xcode | Same as above with your paid team. Ad-hoc / development provisioning. |
| **TestFlight** | $99/yr | each build **90 days**; testers install from the TestFlight app | Archive in Xcode → upload to App Store Connect → internal testing (no review for internal testers) → install TestFlight on the Apple TV. It needs an app icon and top-shelf image set (an `Assets.xcassets` brand-asset stack, not included yet). |

### Away from home (and at the Sausalito house)
Install **Tailscale** from the tvOS App Store (tvOS 17 or later) and sign in to the same tailnet. With the home subnet
route and split DNS from deploy/RUNBOOK.md §8.5, `https://cinema.evsiu.com` (and Jellyfin for Swiftfin/Infuse) resolve
to the home LAN path through WireGuard; nothing in the app changes. The first-run check refuses the Cloudflare tunnel,
so with Tailscale off away from home the app says so instead of failing mid-film.

## 2. Zero effort: an existing Jellyfin client

The BFF sits in front of the same Jellyfin server, so any Jellyfin client works on the LAN with the household's
Jellyfin users:

- **Swiftfin**: free, open source, from the App Store. It's a native Jellyfin client. Its default VLCKit-based player
  decodes TrueHD and DTS to PCM in software; its *native* (AVPlayer) player mode has the same limits as this app.
- **Infuse** (Firecore, subscription for the Pro features): its own decoders play TrueHD, DTS and DTS-HD on Apple TV
  (decoded to multichannel PCM). It handles Dolby Vision and HDR10+, and has good subtitles. Recent versions document
  Atmos output from TrueHD tracks; check the current Infuse release notes for your Apple TV model.

Neither shows evsiu Cinema's merged catalog, the On-demand requests or the Netflix/TMDB rows. They only show what's
already in Jellyfin. Resume points stay in sync because they live in Jellyfin. The evsiu progress ledger catches
up the next time the web app reads Jellyfin.

## 3. iPhone / iPad + AirPlay

Open evsiu Cinema in Safari on the iPhone (Add to Home Screen gives you the PWA) and AirPlay to the Apple TV. Safari
already plays HEVC, Dolby Vision and HDR10, and E-AC-3 Atmos is sent on by AirPlay. The web app classifies Safari as
`apple`, so the BFF builds the right profile. It costs nothing, but the phone is the remote.

## Recommendation

Use **Infuse or Swiftfin** on the Apple TV for day-to-day films, especially lossless audio, and the web app on the
phone or the Shield or Fire TV for browsing and requests. Build this client with the $99 account only if the evsiu
home screen on the Apple TV is worth a yearly re-sign.
