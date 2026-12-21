# evsiu Media on Apple TV

tvOS has **no web view** (no WKWebView, no Safari), so the web app can't be wrapped the way it is on Android TV,
Samsung or LG. There are three realistic paths.

## 1. The native tvOS client in this folder

`clients/apple-tv` is a SwiftUI app that talks to the same BFF the web app uses (`shared/api.ts`):

| Screen | What it does |
|---|---|
| First run | The server's address on the home network (`GET /api/config`). |
| Who's watching | One tap per profile. |
| Home, Movies, Shows | The banner and the server's rows, read again when you come back, with the backdrop following focus. |
| Live | Channels in number order with what is on now; hold a channel to star it. Channels that can't play now are left out. |
| My List, Search | Posters; Search reads on as you scroll. |
| Title | Play, Resume, Start over, My List, seasons and episodes, more like this. A title that isn't here yet plays as soon as it is. |
| Player | The system player: Siri Remote scrubbing, Skip Intro / Recap / Credits, Next Episode, and menus for language, subtitles, quality, speed and sleep timer. |

The player (`EvsiuCinemaTV/Player/PlaybackController.swift`) follows the web player's rules: a switch keeps the spot, the pause, the
speed, the subtitles and the sleep timer; the next episode starts by itself; a stream that breaks is started again from the same spot.
Text subtitles are drawn by the app; picture subtitles (PGS, styled ASS) are burned in by the server. **Match Content** frame rate and
dynamic range work when *Settings → Video and Audio → Match Content* is on.

Not here yet: Sports, watch parties, downloads, trailers in the banner, multiview and Settings beyond quality, subtitles and sleep.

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

CI (`.github/workflows/apple-tv.yml`) builds it for the tvOS simulator without signing and uses it there with the remote
(`EvsiuCinemaTVUITests`) against the test server. It doesn't produce an installable build.

### Getting it onto the Apple TV

| Option | Cost | Lasts | Steps |
|---|---|---|---|
| **Xcode + free Apple ID** | free | **7 days**, then re-run from Xcode. At most 3 sideloaded apps per device. | Xcode → Settings → Accounts: add your Apple ID. In the target's *Signing & Capabilities*, pick your *Personal Team* and a unique bundle ID if needed. On the Apple TV: Settings → Remotes and Devices → **Remote App and Devices** (Mac and TV on the same network). In Xcode → Window → **Devices and Simulators**, pair the Apple TV. Choose it as the run destination and press ⌘R. |
| **Apple Developer Program** | $99/yr | **1 year** per install, re-signed from Xcode | Same as above with your paid team. Ad-hoc / development provisioning. |
| **TestFlight** | $99/yr | each build **90 days**; testers install from the TestFlight app | Archive in Xcode → upload to App Store Connect → internal testing (no review for internal testers) → install TestFlight on the Apple TV. It needs an app icon and top-shelf image set (an `Assets.xcassets` brand-asset stack, not included yet). |

### Away from home (and at the second house)
Install **Tailscale** from the tvOS App Store (tvOS 17 or later) and sign in to the same tailnet. With the home subnet
route and split DNS from deploy/RUNBOOK.md §8.5, `https://media.evsiu.com` (and Jellyfin for Swiftfin/Infuse) resolve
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

Neither shows evsiu Media's merged catalog, the On-demand requests or the Netflix/TMDB rows. They only show what's
already in Jellyfin. Resume points stay in sync because they live in Jellyfin. The evsiu progress ledger catches
up the next time the web app reads Jellyfin.

## 3. iPhone / iPad + AirPlay

Open evsiu Media in Safari on the iPhone (Add to Home Screen gives you the PWA) and AirPlay to the Apple TV. Safari
already plays HEVC, Dolby Vision and HDR10, and E-AC-3 Atmos is sent on by AirPlay. The web app classifies Safari as
`apple`, so the BFF builds the right profile. It costs nothing, but the phone is the remote.

## Recommendation

Use **Infuse or Swiftfin** on the Apple TV for day-to-day films, especially lossless audio, and the web app on the
phone or the Shield or Fire TV for browsing and requests. Build this client with the $99 account only if the evsiu
home screen on the Apple TV is worth a yearly re-sign.
