# evsiu-cinema: instructions for Claude

evsiu Media (this repo is named evsiu-cinema): Edison's private Apple-TV-style streaming app (web SPA + Node BFF + Tizen/Android TV/Fire TV/Apple TV clients) in front of Jellyfin, Seerr and the *arr stack. Hub doc with the repo map and NAS rules: `evsiu-homelab/docs/WORKFLOW.md`. Product description: `README.md`; features: `FEATURES.md`.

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
- The cloud sandbox cannot reach 192.168.12.x, Docker Hub or GHCR. Say what was and was not run; never claim a NAS step was verified when it was not.
- Run NAS steps by SSH or script, not by pasting into the TrueNAS web terminal (corrupts pastes over about 5 KB).
- Never commit `.env`, tokens, API keys or generated secrets. `deploy/.env.example` holds placeholders only.
- Large build artifacts (apk, tar.gz source bundles) stay out of git; the repo is already about 47 MB.
- The Fire TV app is personal use only (sideloaded), never published.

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
