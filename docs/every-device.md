# Every change covers every device

A request for a feature or a fix means **all devices**, whoever asks and however it is worded. This page says how a change
reaches each one, what to touch, and which checks stop a change that leaves one out.

## How a change gets there

| Device | What it runs | The pages update | The app itself updates |
|---|---|---|---|
| Browsers, phones, iPad | the server's web app | with the server; an open page reloads itself at a quiet moment | nothing to update |
| Fire TV, Google TV, Shield | Android app `standard` (system web view + Media3 player) | with the server | in the app: Settings › This TV, or the "Update available" capsule |
| **Zidoo** | Android app `gecko` (its own page engine, same player) | with the server | the same way; the server only ever offers it the `gecko` build |
| **Zidoo's home screen** | evsiu Home (repo `evsiu/evsiu-home`) | (no web pages) | Control Center › Software update; every release of this repo builds its newest tested code again, under the release's own number |
| LG | launcher that frames the server's web app | with the server | rarely needed (`.ipk`) |
| Samsung | package that starts the server's own copy (`tizen/boot.js`), its packaged copy if there is none | with the server | rarely needed (`.wgt`) |
| Apple TV (**on hold**, 22 Dec 2026) | a separate SwiftUI app (`clients/apple-tv`) | no: see below | from Xcode |

Releases carry every app ([RELEASING.md](RELEASING.md)); friends' servers fetch them by themselves (`apk-fetch`).

## Where to build a feature

1. **In the web app or the server whenever possible.** One build, every device above except Apple TV and evsiu Home, no app update.
   Write it once for mouse, touch and D-pad; the TV layout is `?layout=tv`.
2. **It needs the device** (player, sound, files, remote keys): add it to the shared Android code (`app/src/main`, or `core` for
   logic with tests), never to one flavor. A new bridge method goes in four places: the interface in `web/src/native/bridge.ts`
   (optional, because installed apps are older), `NativeBridge.kt` with `@JavascriptInterface`, `NativeBridge.call()`, and `METHODS` in the
   Zidoo's `gecko/assets/evsiu-bridge/bridge.js` (plus `SNAPSHOT` or `OPTIMISTIC` if it returns something). Advertise it in `FEATURES`
   and keep the page working without it.
3. **The player's look or controls**: the web player is the reference; the Android player (`PlayerActivity.kt`) gets the same change.
4. **The Zidoo's home screen**: the evsiu-home repo. `HomeLink.kt` is a contract with a copy in both repos: change both.
5. **Apple TV** is on hold (Edison, 22 Dec 2026), so nothing needs to be built for it now. When it is picked up again: it draws its own
   screens in Swift, so features have to be built there separately.

6. **Back** follows one rule on every TV (`App.tsx`, `native/leave.ts`, tested by `e2e/back-rules.spec.ts`): it closes what is open, then
   goes back a page, then to Home. On Home it says "Press Back again to leave" and the second press leaves. A title or film that evsiu
   Home opened (the app marks the address `link=1`) goes back to evsiu Home. A page never closes the app on its own.

If a device really can't do something (a decoder, an Android version), say which one and why in the pull request, and show the
viewer something that works instead.

## What stops a change that leaves a device out

| Check | Stops |
|---|---|
| `tests/unit/every-device.test.ts` | a bridge method missing on the Zidoo or Fire TV; a page nobody opens on the Zidoo's engine |
| CI "TV layout on Gecko + Chromium 83" (`e2e-engines/`) | a page that breaks, is empty or loses its spacing on the Zidoo's engine or an old web view |
| `npm run lint:compat` | a web feature that Samsung's Chromium 85 or Gecko lacks |
| `e2e/tizen.spec.ts`, `e2e/webos.spec.ts` | the Samsung and LG apps not starting, or not running the server's version |
| `e2e/play.webos.spec.ts` | a film, a channel, Live tiles or Multiview failing where the TV counts no frames, has small buffers and plays one video (LG) |
| CI "TV emulators" | the Android apps, the Zidoo's included, not installing, starting or opening |
| CI "Browsers" (`e2e/*.xbrowser.spec.ts`) | the player, every page and the everyday actions failing on Safari (Mac, iPhone, iPad), Firefox, Chrome, Edge, an Android phone or Samsung's browser; a start, a skip, a page or a button getting slow there, at home or over a phone's connection (`e2e/speed.xbrowser.spec.ts`) |
| `scripts/apk-gate.ts` (android.yml) | an APK that an installed app would refuse: other key, older version, wrong processor or Android level |
| `scripts/release-plan.mjs` | a release while the TV apps' builds are red |
| `scripts/release-complete.mjs` (daily) | a release that is missing a device's app: it is built again |

A new page needs a line in `e2e-engines/pages.ts`; the unit test names the page if it is forgotten.

## How fast it is on the real devices

The app times itself in normal use (`web/src/app/feel.ts`; the TV player's own report): Play pressed to a moving picture, a skip to a
moving picture (loaded spot or not), a page to its content, a button to what it changes. The server keeps the numbers for 14 days in
`<CACHE_DIR>/feel/`, by device, connection (`home`, `tailscale`, `away`, `tunnel`) and kind of file, without titles, names or ids. An
admin reads them with `GET /api/feel` (`?days=1&device=iphone&net=home&kind=skip`, `&raw=1` for the rows). An iPhone does not tell a
page whether it is on Wi-Fi or cellular: only the address it comes from is known.

Not covered: real Samsung, LG and Apple TV sets, and Dolby Vision or Atmos on real hardware. Those need a person and a TV.

---

[← Docs index](README.md) · [Project README](../README.md)
