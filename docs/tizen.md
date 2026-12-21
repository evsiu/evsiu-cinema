# Samsung TV (Tizen)

Building, signing and installing the packaged web app on a Samsung TV. Other TV clients (Android TV / Fire TV, Apple TV, LG webOS) are in [clients/](../clients/README.md).

The S95 runs Tizen (Chromium 85 on 2021 sets up to Chromium 108 on 2024 sets). `npm run build:tizen` produces a **classic,
non-module build** in `dist/tizen/` (one IIFE `assets/app-*.js` started by `start.js`, relative paths, hash router, no
`type="module"`), because module scripts from `file://` are unreliable on older Tizen. CSS is compiled for Chrome 85
(`cssTarget: chrome85`) plus a small PostCSS pass (`web/postcss-compat.mjs`) that splits `:focus-visible`/`:is()`/`:where()`
selector lists and expands `inset`; `@supports` fallbacks cover `aspect-ratio` and `color-mix()`. `npm run lint:compat`
(eslint-plugin-compat, browserslist `chrome >= 85`) fails on unguarded newer Web APIs, and a test audits the built CSS.
The e2e suite loads the classic bundle from `file://`.

**Updates:** the installed package starts the server's own copy of the app (`/tv/samsung/start.js`, built by the same command into
`dist/web/tv/samsung/`), so a server update is a TV update. The page itself stays the packaged one, which keeps `webapis` (AVPlay).
If the server is unreachable, too slow (6 s) or older than this, the packaged copy starts (`tizen/boot.js`). Packages from before
22 December 2026 need one reinstall to get this. Tested in Chromium from `file://` (`e2e/tizen.spec.ts`), not on a real TV.

1. Install the **Tizen** extension for VS Code and Tizen Studio's TV extension (certificate manager plus a Samsung certificate
   profile; a distributor certificate is required for a TV in developer mode).
2. On the TV, open Apps, press `1 2 3 4 5` on the remote, turn **Developer mode** on, enter your PC's IP, then restart the TV.
3. `npm run build:tizen` → `dist/tizen/` with `config.xml`, `icon.png` and the app. No server address is baked in.
4. Set `CORS_ORIGINS=null` on the BFF (the packaged app's origin is `file://`).
5. In VS Code, open `dist/tizen` and run **Tizen: Build Signed Package (.wgt)**, then **Tizen: Run on TV** with the TV's IP
   added in the Device Manager.
6. **First run:** the app asks for the server address. Enter the LAN address — `https://media.example.com` with the
   split-horizon DNS rewrite above, or `http://<nas>:8095`. The app checks `/api/config` and **refuses an address that
   answers through the Cloudflare tunnel**, so the TV never streams via Cloudflare or the home upload. Settings → *Change
   server* resets it.
7. Remote keys: arrows, Enter and Return (10009) work out of the box. `main.tsx` registers the media keys (play/pause, FF/RW,
   stop), Info and the red key (opens options on Continue Watching) through `tizen.tvinputdevice.registerKey`.

**AVPlay note:** the player uses HTML5 `<video>` and MSE. On Samsung TVs that path is limited to what the TV's MSE pipeline
exposes. Getting full **4K HDR10 / HDR10+ / Dolby Vision passthrough and Dolby Atmos (E-AC-3 JOC / TrueHD) bitstream** from
direct-play MKV/HEVC files needs Samsung's AVPlay API (`webapis.avplay`). The `avplay` privilege is already declared in
`tizen/config.xml`. The next step is a small `PlayerEngine` adapter behind the existing `PlaybackSession` (open → setDisplayRect →
prepareAsync → play, with `getCurrentTime` driving the same skip, trickplay and progress logic), selected when
`window.webapis?.avplay` exists, plus a device profile that declares HEVC Main10, DV and EAC3 so Jellyfin never transcodes.

An alternative to packaging is a hosted app: point `<content src>` at the LAN address. It has no packaging per release, but
it keeps the same AVPlay caveat and loses the first-run tunnel check.

---

[← Docs index](README.md) · [Project README](../README.md)
