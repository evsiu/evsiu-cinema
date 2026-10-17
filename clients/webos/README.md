# evsiu Cinema for LG webOS

The packaged LG app is the web app's **classic bundle**, the same approach as the Samsung build:

- one IIFE `app.js` loaded from `file://`;
- hash router;
- `LiveSource`;
- the first-run server screen. It asks for the home-network address and refuses the Cloudflare tunnel.

```bash
npm ci && npm ci --prefix clients/webos      # root deps + @webos-tools/cli 3.2.6 (ares-*)
node clients/webos/build-webos.mjs           # → dist/webos/ and dist/webos-ipk/com.evsiu.cinema_<version>_all.ipk
```

CI builds the same thing (`.github/workflows/tizen-webos.yml`, artifact `webos-ipk`): every push to `main` refreshes the
`tv-latest` prerelease (`.ipk` + Samsung `.wgt` + `SHA256SUMS-tv`), `v*` tags attach them to the versioned release. The
NAS's `apk-fetch` keeps a verified copy in `/srv/appdata/evsiu-cinema/apk` too.

Away from home: webOS has no Tailscale app. Use a Fire TV/Shield with Tailscale on that TV, or the site-to-site subnet
router in deploy/RUNBOOK.md §8.6.

## Install on the TV (Developer Mode)

1. On the TV: open the LG Content Store, install **Developer Mode**, and sign in with an LG developer account
   (free at webostv.developer.lge.com). Turn **Dev Mode Status** and **Key Server** on, then restart the TV. Dev Mode
   sessions last 1000 hours. Extend them in the Developer Mode app.
2. On your computer:
   ```bash
   npx --prefix clients/webos ares-setup-device      # add: name tv, IP of the TV, port 9922, user prisoner
   npx --prefix clients/webos ares-novacom --device tv --getkey   # passphrase shown in the Developer Mode app
   npx --prefix clients/webos ares-install --device tv dist/webos-ipk/com.evsiu.cinema_0.1.0_all.ipk
   npx --prefix clients/webos ares-launch --device tv com.evsiu.cinema
   ```
3. On the BFF, set `CORS_ORIGINS=null`. As with the Tizen package, the app's origin is `file://`.

## Remote

- **Magic Remote Back** (keyCode 461) is already a back key in the web app (`web/src/nav/spatial.tsx`).
  `appinfo.json` sets `disableBackHistoryAPI: true`, so the app gets the key instead of webOS. On the profile picker
  or the server screen, Back closes the app (`window.close()`, LG's documented way to exit).
- The arrows and OK drive the spatial navigation. The pointer works as a mouse.

## Engines and limits

- Syntax is lowered to ES2019 and CSS to Chromium 79 (webOS 6.0, 2021 sets). `npm run lint:compat` keeps Web APIs at
  Chromium 85, so **webOS 22 (Chromium 87) and newer** is the tested floor. webOS 6 may work.
- The TV classifies as `chromium` in `shared/quality/caps.ts` and plays what its web engine's `MediaCapabilities`
  reports, usually HEVC Main10 and HDR10 through MSE. **Dolby Vision, Atmos passthrough and frame-rate matching are
  not available to web apps on webOS.** For those, use the TV's own Jellyfin app (LG Content Store) or an Android TV
  box.
- `requiredACG: []` because the app calls no Luna APIs.

## Verified here

- `ares-package` 3.2.6 built `com.evsiu.cinema_0.1.0_all.ipk` (4.6 MB) offline.
- The bundle loaded from `file://` in headless Chromium and showed the server screen with no page errors.
- Back (461) on that screen called `window.close()`.

Not verified: installing on a real LG TV.
