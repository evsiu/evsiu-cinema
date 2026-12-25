# evsiu Media for LG webOS

The LG app is a **launcher** (about 100 KB): on first start it asks for the home server, then shows the server's own web app full
screen (`app/index.html`, `app/launcher.js`). The TV therefore always runs the build the NAS serves: **an update is a NAS deploy,
never a reinstall**. The web app knows it is inside the LG app (`?shell=webos`, `web/src/native/webos.ts`): TV layout with the lighter
glass, LG remote keys, Back to leave, and Settings → Server address to go back to the launcher.

```bash
npm ci --prefix clients/webos                 # @webos-tools/cli 3.2.6 (ares-*)
node clients/webos/build-webos.mjs            # → dist/webos/ and dist/webos-ipk/com.evsiu.cinema_<version>_all.ipk
```

CI builds the same thing (`.github/workflows/tizen-webos.yml`, artifact `webos-ipk`): every push to `integration` refreshes the
`tv-latest` prerelease, `v*` tags attach it to the versioned release.

## Install on the TV (Developer Mode, once)

LG only installs store apps on its own, so a personal app goes in through Developer Mode. You need a computer on the same network.

1. **LG developer account** (free): sign up at webostv.developer.lge.com.
2. On the TV: **LG Content Store → search "Developer Mode" → install**, open it, sign in with that account, turn **Dev Mode Status**
   on (the TV restarts), open it again and turn **Key Server** on. Note the TV's IP and the passphrase it shows.
3. On the computer (in this repo):
   ```bash
   npm ci --prefix clients/webos
   npx --prefix clients/webos ares-setup-device -a tv -i "host=<TV-IP>" -i "port=9922" -i "username=prisoner"
   npx --prefix clients/webos ares-novacom --device tv --getkey        # type the passphrase from the Developer Mode app
   npx --prefix clients/webos ares-install --device tv com.evsiu.cinema_<version>_all.ipk   # from the tv-latest release, or dist/webos-ipk
   npx --prefix clients/webos ares-launch --device tv com.evsiu.cinema
   ```
4. On the TV the app asks for the server: type the address the installer printed, for example `192.168.1.20:8095`, and press OK (without
   a port, the installers' 8095 and 8473 are tried). It checks the server and refuses the Cloudflare tunnel address (video only streams at home).

Nothing to set on the BFF: the launcher's address check is allowed from `file://` (CORS `null`), and the app shell's
`Content-Security-Policy: frame-ancestors file:` lets only a page on the TV itself (never a website) show it in a frame.

### Keep Developer Mode alive

LG ends a Developer Mode session after 1000 hours (about 41 days) and then **removes the app**. Extend it before then, either in the
Developer Mode app (**Extend**) or from the computer:

```bash
npx --prefix clients/webos ares-launch --device tv com.palmdts.devmode -p '{"extend":true}'
```

Once a month is plenty. If it lapses, turn Dev Mode on again and repeat step 3 (the server address is asked again).

## Remote

- **Back** (461) goes back; on the profile picker, on the launcher's own screens, or pressed twice quickly on a top-level page, it
  closes the app (LG's `window.close()`). `appinfo.json` sets `disableBackHistoryAPI` so the app gets the key.
- **Play 415 / Pause 19 / Stop 413 / Rewind 412 / Fast-forward 417** work in the player. Pause is keyCode 19 on LG, which other
  platforms use for D-pad Up: on webOS that code is never read as a direction (`web/src/nav/keys.ts`, `web/src/player/playerKeys.ts`).
- **Channel up / down** (33 / 34) change the channel in the player.
- The arrows and OK drive the D-pad navigation. The Magic Remote's pointer moves the same ring: what it points at lights up, and an arrow
  pressed next starts from there (`web/src/nav/spatial.tsx`).

## What LG's web engine can't do

The page is Chromium (webOS 26: 132, 25: 120, 24: 108, 23: 94, 22: 87), but the video is played by the TV's own player behind it. What
that changes, and where the app allows for it (`caps.tvEngine`, `web/src/player/engineFacts.ts`):

- **It counts no frames.** `getVideoPlaybackQuality()`, `webkitDecodedFrameCount` and on some paths `webkitAudioDecodedByteCount` answer
  0 for a film that plays well, and `requestVideoFrameCallback` never calls back. A 0 is therefore "unknown" there, never "no picture":
  read as a fault, it restarted every film about nine seconds in and dropped every Live tile.
- **It has little room for video**: 50 MB of picture and 4 MB of sound per source buffer (WebAppMgr's `--mse-*-buffer-size-limit-mb`),
  about ten seconds of a 4K film. `web/src/player/hls.ts` loads only as far ahead as fits.
- **It plays one video at a time.** A second `<video>` takes the first one's decoder. So there are no ads over a live channel, and Multiview
  plays the picked tile and shows the others as stills.
- **Web Audio can't take a video's sound** (`createMediaElementSource()`): Enhance Dialogue and Reduce Loud Sounds are off, with the
  reason shown, and the TV's own sound modes do that job.
- **A page can't read the picture** (a canvas drawn from the video is black), so no still is taken from it.

## Picture and sound

The page is LG's Chromium, so the shared caps class is `chromium`, with LG's facts added in `shared/quality/caps.ts` `webOsCaps`:

- **Files as they are**: an MKV with H.264 or HEVC and AAC, Dolby Digital or Dolby Digital Plus goes to the TV's own player untouched. If
  the TV refuses one, the server repackages it (same picture and sound), and only after that converts it (`web/src/quality/fileDirect.ts`).
- **4K** when the TV's engine says it can decode 4K HEVC / AV1 / VP9 (LG's engine reports a 1920-px screen and often "not smooth" for
  4K, so the desktop rule would have kept every LG TV at 1080p).
- **HDR10 and HLG** on UHD models with HEVC Main 10; the TV switches to HDR from the stream itself.
- **Dolby Digital / Dolby Digital Plus (Atmos)** go to the TV, which plays them or hands them to the soundbar untouched (set the TV's
  **Digital Sound Out** to **Passthrough** for Atmos on an eARC soundbar).
- **Settings → This TV → Soundbar audio**: *Best* (default), *Dolby Digital 5.1* (the NAS converts DD+ / Atmos / TrueHD / DTS to AC-3
  5.1: the fix for crackling wireless rear speakers, same as the Fire TV's) or *PCM* (no bitstream, the TV decodes). The Android TV app
  also steps down by itself after audio stutters; a web engine can't see those, so on LG it is this manual choice.
- **Dolby Vision is not available to web apps on webOS**: DV 8.x titles play their HDR10 base layer, DV 5 is converted on the NAS.
  No DTS / TrueHD passthrough either. For those, a Google TV or Fire TV box on the LG plays them natively.
- Away from home: webOS has no Tailscale app, so the LG app is for the home network (like video on every TV app).
- **A TV on another network of the same house** counts as away from home and gets the 8 Mbps limit. The app measures the line before the
  first film and a fast one lifts the default limit (`shared/quality/away.ts`). `LAN_TRUST` ([docs/setup/lg.md](../../docs/setup/lg.md))
  tells the server the network is home for good.

## Verified

- `ares-package` 3.2.6 builds the launcher package offline.
- `e2e/webos.spec.ts` (CI job "LG webOS launcher" in `tv-emulators.yml`): the launcher from `file://` in Chromium with the LG TV user
  agent connects to the live-fake BFF, frames its web app in the TV layout, Back on the profile picker and a double Back on Home close
  the app, LG's Pause key does not move the focus, Settings → Server address returns to the launcher, a relaunch goes straight in, the
  profile and settings are still there after the app was closed.
- `e2e/play.webos.spec.ts` (same job) plays a film, a live channel, the Live tiles and Multiview in a page whose video behaves as described
  above (`e2e/support/lgEngine.ts`: no counters, 50 / 4 MB buffers, one video at a time, no Web Audio).

Not verified: a real LG TV (the limits above come from LG's documentation, its developer forum and the open-source webOS; `npm run lint:compat` keeps the web app inside Chromium 85,
and the launcher is plain ES5).
