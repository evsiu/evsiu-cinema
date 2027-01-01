# evsiu-cinema: instructions for Claude

evsiu Media (this repo is named evsiu-cinema): Edison's private Apple-TV-style streaming app (web SPA + Node BFF + Tizen/Android TV/Fire TV/Apple TV clients) in front of Jellyfin, Seerr and the *arr stack. Hub doc with the repo map and NAS rules: `evsiu-homelab/docs/WORKFLOW.md`. Product description: `README.md`; how it fits together: `docs/DEVELOPING.md`; features: `FEATURES.md`.

## Commands
- `npm install`, `npm run dev` (Vite on :5173, mock data unless a BFF answers)
- `npm test` = tsc --strict + unit + contract tests. Run before every commit.
- `npm run e2e` builds everything and runs Playwright. `npm run lint:compat` keeps Web APIs compatible with Chromium 85 (Tizen 6.5).
- `npm run build` produces `dist/web` and `server/dist/index.js`.

## Where things live
- `deploy/`: turnkey NAS setup. Start with `deploy/RUNBOOK.md`. `compose.yml` pins every tag; `app-update.sh` pulls the CI image, pins its digest and auto-rolls back; `ledger-restore.sh` restores state backups.
- `deploy/MEMORY.md`: the shared 96 GB RAM budget. Check it before adding services.
- Docs: `ACCESS.md`, `SECURITY.md`, `TESTING.md`, `MAINTAINERR.md`, `RAM-CACHE.md`.
- CI: `.github/workflows` (ci, docker, release, android, apple-tv, tizen-webos).

## Hard rules
- The cloud sandbox cannot reach the home LAN, Docker Hub or GHCR. Say what was and was not run; never claim a NAS step was verified when it was not.
- Run NAS steps by SSH or script, not by pasting into the TrueNAS web terminal (corrupts pastes over about 5 KB).
- Never commit `.env`, tokens, API keys or generated secrets. `deploy/.env.example` holds placeholders only.
- Large build artifacts (apk, tar.gz source bundles) stay out of git; the repo is already about 47 MB.
- The Fire TV app is personal use only (sideloaded), never published.

## Every request covers every device (Edison, 21 Dec 2026)
Edison and his friends ask in general terms ("we need a new feature"). That always means every device: browsers, phones, Fire TV, Google TV, **Zidoo**, Samsung, LG. Apple TV is on hold (Edison, 22 Dec 2026: the developer account costs $99): don't build for it until he picks it up again. Never ask which device; never leave one out without saying so. `docs/every-device.md` says where to build it and which checks prove it.
- Build it in `web/` or `server/` when possible: it reaches every device with the server's update. Never gate a feature on one device's name; detect the ability.
- Device abilities go in the Android app's shared code (`clients/android-tv/app/src/main`, `core`), never in one flavor. A bridge method goes in `bridge.ts` (optional), `NativeBridge.kt` + its `call()`, and the Zidoo's `bridge.js`.
- A new page gets a line in `e2e-engines/pages.ts`. `tests/unit/every-device.test.ts` fails when a device was missed: fix the gap, never the test.
- In the pull request and the reply, say which devices the change reaches and which were tested.

## Removed means removed for everyone (Edison, 29 Dec 2026)
What is taken off Edison's server, or out of a release, also goes from friends' servers: the program, its image and the settings that pointed at it. Steps and checks: `deploy/PARITY.md`, "Taking something away". After removing something on his server by hand, do the same in `deploy/home` in the same piece of work. An owner's own files and settings are never deleted.

## Never slower than before (27 Dec 2026)
Every pull request runs against the version before it, press by press (`.github/workflows/speed.yml`, `scripts/speed-gate.mjs`), and fails when one got slower. Fix the slowdown; never loosen the limits. Only a slowdown Edison wants (a new animation) goes through, with a line in the pull request's description: `Slower on purpose: what and why`.
- Both builds look at the same made-up library (the new one's `tests/live-fake` and `fakes.ts`), and only what really comes over the network counts.
- Compare two builds yourself: `node scripts/speed-gate.mjs --base <dir> --head . --device phone --net away` (also `tv`, `desktop`).
- A new page: `registerChunk` in `web/src/App.tsx`, `registerAhead` in the page, and `to=` on the control that opens it, so it is ready before the press ends.

## Product rules Edison set (the app is "evsiu Media", domain media.evsiu.com)
- Store as little as possible on the NAS. Retention is short and time-based, not tied to finishing a title. Playback state (watched, resume position) is never wiped.
- Load/offload only: no "Get" or download wording on carousels. A Download button exists only on show/movie pages for long-term downloads.
- No PINs or passwords in the app (open profiles, one tap). Remote access is protected by Cloudflare Access and the Authelia gate for invited family.
- No time estimates in the UI. Show only titles that are actually available; search finds everything available.
- Look: Apple TV Liquid Glass with a thin font, no white borders on selections, real logos for brand tiles. Sports uses its own newer design; the rest of the app keeps the Apple TV look.
- Sports data: free sources only; anything paid must be flagged with its cost first. Real data, tested.
- Everything is tested across devices; D-pad and animation smoothness on Fire TV 4K matter.

## Git
`scripts/install-hooks.sh` sets `core.hooksPath=.githooks`: every commit pushes to GitHub in the background and tags go with pushes. Skip with `EVSIU_NO_BACKUP=1`.
