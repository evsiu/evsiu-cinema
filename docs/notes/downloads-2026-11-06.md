# Downloads on title pages (2026-11-06, branch `zk-download`)

## The rule
Watching normally never asks for a download: Up Next is already warm (prefetch / prepare of the next episode). A download is only the
**long-term "save it on this device"** path. So:

* Home, rails, carousel, tiles, the sub-tile layer, the Hold-Select menu and the Prepare page carry **no** download / "whole season" /
  "get season" wording or buttons. An audit of `web/src`, `server/src` and `shared` found none left at `rel-zj` (the Get step was removed in round 16);
  `tests/unit/download-plan.test.ts` now fails the build if `whole season`, `get season`, `get all`, `prepare season` ever come back.
* Download controls exist only on the **title page**.

## What "long-term download" is here (nothing parallel was built)
The codebase already had device downloads: `web/src/downloads/engine.ts` pulls the same HLS stream a play would (cut to a bitrate), stores it
on the device (Cache API + service worker), and the BFF (`server/src/catalog/downloads.ts`, `shared/downloads.ts`) keeps a **licence ledger**
(who, what, which device, when it ends). **The NAS keeps nothing for a download**, so there is no pin / keep to add and nothing for the
auto-cleaner (Maintainerr / janitor) to exempt; the existing keep-tag (`keeptag.ts`) is for keep-while-watching and is untouched.
The old entry was a "Download" row buried in the title's "..." menu. This change gives it real buttons on the same engine and endpoints.

## What you see
| Where | Control |
|---|---|
| Movie page | `Download` pill beside Play / My List (`title-download`). States: Download, ring + `Downloading 42%`, check + `Downloaded` (press = manage / Remove download), restart icon + `Retry download` (press retries) |
| Show page, Episodes | a download icon button under every episode tile (`ep-download-S-E`), same four states (ring / check / retry); D-pad: Down from the tile |
| Show page, next to the season picker | `Download` menu: `Download Season N`, `Download all N seasons` (only when there is more than one), `Manage downloads` (only when something is saved). These two wordings exist **only** in this menu and the confirm panel. Not a hero button. |
| Confirm panel (in-app, no `confirm()`) | episodes to save, about how many GB, **free space on this device**, quality chips, and why anything was left out. Start is disabled with the reason when it would not fit |
| Hidden | Kids profiles and guests (`canDownloadProfile`). The server enforces the same rule: `POST /api/downloads` answers 403 `download_not_allowed` for a Kids profile |

Only episodes that have aired **and are on the NAS (Ready)** are offered. A download never requests anything from Sonarr/Radarr, so it can
never start a fetch; skipped episodes are counted in the panel ("2 not on the NAS yet").

## Retention (existing policy, env-configurable; defaults unchanged)
A copy stops working **14 days after it is saved, or 48 hours after you first press Play**, whichever is first; never longer than 30 days from
the day it was made. The server ledger and the device both enforce it (the device with no network).

| Env | Default | Effect |
|---|---|---|
| `DOWNLOAD_UNSTARTED_DAYS` | 14 | how long an unwatched copy lasts (1-60) |
| `DOWNLOAD_AFTER_PLAY_HOURS` | 48 | how long after the first Play (1-336) |
| `DOWNLOAD_MAX_PER_PROFILE` | 30 | copies a profile may hold at once (1-200) |
| `DOWNLOAD_HARD_CAP_DAYS` | 90 max, 30 default | never valid longer than this after creation, however often renewed |

The panel copy says 14 days / 48 hours; if you change the env, the copy needs the server's policy (see decisions).

## Safety rules
* **Device storage guard** (`plan.ts checkPlan`): refuse when the estimate is more than `free - reserve`, reserve = max(1 GB, 5 % of the browser quota). If the browser cannot say (no `storage.estimate`), the server limits still apply.
* **Profile limit**: refuse when saved + new would pass `DOWNLOAD_MAX_PER_PROFILE` (the server enforces it too: 409 `download_limit`).
* **Never fill the NAS**: a download only reads what Play would read; it writes nothing to the NAS. Seasons are saved one episode at a time (never in parallel).
* Download through the Cloudflare tunnel stays blocked (existing rule): home Wi-Fi / Tailscale only.

## Look
Thin Roboto weights (400 body, 500 figures), tinted-glass focus (no white border or white fill), TV floors from `--tv-lab` / `--tv-dat` (22/28 px at 1080p, 15/19 at 720p). Progress is a one-circle SVG ring (a determinate bar of real progress, not a spinner; 24 swarm canvases on an episode row would be heavy on a TV). Styles live in `web/src/styles/download.css`.

## Files
`web/src/downloads/plan.ts` (pure rules), `web/src/downloads/TitleDownloads.tsx` (buttons, menu, panel; context provider only mounted when allowed), `web/src/downloads/ui.tsx` (the old sheet removed), `web/src/pages/Title.tsx` (wiring), `web/src/data/mock/MockSource.ts` (`downloadApi` for the demo / e2e), `server/src/catalog/downloads.ts` (Kids guard), tests `download-plan`, `downloads-api`, `e2e/zk-download.spec.ts`.

## Decisions for Edison (defaults applied meanwhile)
1. **Retention.** Default stays 14 days / 48 h after Play. "Long-term" might mean 30+ days or until removed. Recommended: keep 14 / 48 for now; raise `DOWNLOAD_UNSTARTED_DAYS` to 30 if you want a trip-length copy. A true "keep until I remove it" would drop the safety net that stops forgotten copies filling a phone.
2. **Offline vs pin on the NAS.** I built the device copy (it exists, works offline, costs the NAS nothing). A "keep prepared on the NAS beyond the ephemeral window" pin would be a different feature; say so if that is what you meant.
3. **TV.** Fire TV / Tizen builds usually lack the service-worker + Cache API pair, so the controls simply do not appear there (`supportsDownloads`). Fine for a TV; the phone / laptop is where a download is useful.
4. **Guests.** There is no guest flag on profiles; I treat a profile whose id starts with `guest` (or `isGuest`) as a guest. Replace with a real flag when guest profiles exist.
5. **Panel copy** hard-codes "14 days / 48 hours"; wire it to `GET /api/downloads/policy` if you change the env.

## Test status (this branch)
typecheck (web, server, tests) clean; `lint:compat` clean; `download-plan` (14) and `downloads-api` (4) unit tests; full `npx vitest run` 3830 pass, 2 timing flakes (`r9-speed`, `round3` H6) that pass alone; `b9-budget` (initial JS <= 250 KB gz) passes; `e2e/zk-download.spec.ts` 5/5 (mock project, ports 5983). `b5-app-layout` tv720 passes; tv1080 reports one `home clipped-text` on the live seasonal brand tile ("Native American Heritage Month", `.bt-title` 53 > 49 px) which is a Home brand tile this branch does not touch (date dependent: November).
Not verified: a real download through the BFF against the NAS (the mock serves a small file), Fire TV / Tizen (no service worker there, so the controls stay hidden), the D-pad path by hand (focus keys are set; only pointer + Playwright keyboard clicks were exercised), the Retry state in the browser (unit tested).
