# Working on evsiu Media

[![CI](https://github.com/evsiu/evsiu-cinema/actions/workflows/ci.yml/badge.svg?branch=integration)](https://github.com/evsiu/evsiu-cinema/actions/workflows/ci.yml)
[![Docker image](https://github.com/evsiu/evsiu-cinema/actions/workflows/docker.yml/badge.svg?branch=integration)](https://github.com/evsiu/evsiu-cinema/actions/workflows/docker.yml)

For people changing the code: how it fits together, how to run and test it, and how it ships. To host your own copy,
read [SELF-HOSTING.md](../SELF-HOSTING.md) instead. The repository is named `evsiu-cinema`; the product is **evsiu Media**.

A full tour of the app is in [experience.md](experience.md) and [playback.md](playback.md). Every promised feature is traced
to the tests that prove it in [FEATURES.md](../FEATURES.md).

- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Develop](#develop)
- [Testing](#testing)
- [CI and releases](#ci-and-releases)
- [Deployment](#deployment)
- [Configuration](#configuration)
- [Security and access](#security-and-access)
- [Product principles](#product-principles)
- [Documentation](#documentation)

## How it works

```
  Browsers · PWA · Samsung / LG TVs        Android TV · Fire TV · Shield · Apple TV
  ┌───────────────────────────────┐        ┌──────────────────────────────────────┐
  │ React SPA (web/)              │        │ native shells / players (clients/)   │
  │  pages · player · D-pad nav   │        │  same UI or API, native playback     │
  │  CinemaSource (shared/)       │        └──────────────────┬───────────────────┘
  │   MockSource │ LiveSource ────┼──── /api/* ───────────────┘
  └───────────────────────────────┘          │
                                             ▼
                          BFF (server/, Fastify, Node 22)
                          sessions · catalogue merge · search · requests
                          image proxy and cache · stream proxy · warming
                          progress ledger (SQLite) · Live TV · sports data
                             │                │                 │
                             ▼                ▼                 ▼
                         Jellyfin          Seerr           Radarr / Sonarr / Sportarr
                         library, users,   TMDB search,    → Prowlarr → AltMount (Usenet)
                         playback, Live TV discovery,        → rclone mount → Jellyfin
                                           requests
```

- **One data interface.** The UI only talks to `CinemaSource` (`shared/`). `MockSource` runs entirely in the browser
  with a simulated catalogue and pipeline, so the app works with no server at all. `LiveSource` calls the BFF.
- **The BFF holds every secret.** Jellyfin and Seerr keys and each user's Jellyfin token stay on the server. Media and
  images reach the browser only through same-origin proxies with short-lived, signed tokens.
- **Request on play.** Pressing Play on an On-demand title creates a Seerr request; the \*arr apps find a release,
  AltMount mounts it from Usenet, Jellyfin imports it, and the BFF reports each real step back to the player.
- **Shared logic is pure and tested.** Search parsing and ranking, catalogue fusion, availability, resume math,
  device-profile building and subtitle decoding live in `shared/` as plain TypeScript with unit tests.

Details, including the Jellyfin and Seerr calls behind every screen: [docs/architecture.md](architecture.md).

## Repository layout

| Path | What it is |
|---|---|
| [`web/`](../web) | The SPA: Vite + React + TypeScript. Pages, player (native `<video>`, hls.js on demand), spatial D-pad navigation, styles |
| [`server/`](../server) | The BFF: Fastify on Node 22. Serves the built SPA and `/api/*`, talks to Jellyfin, Seerr, the \*arrs, AltMount and sports sources |
| [`shared/`](../shared) | Domain model, the `CinemaSource` interface and pure logic used by both sides (search, catalogue, quality, subtitles, sports) |
| [`clients/`](../clients/README.md) | TV clients: Android TV / Fire TV (Kotlin, Media3), Apple TV (SwiftUI), LG webOS, and the APK download routes |
| [`tizen/`](../tizen) | Samsung Tizen packaging (`config.xml`, icons) for the classic, Chromium 85-compatible build |
| [`deploy/home/`](../deploy/home/compose.yml) | The home install: one-command installer, lean stack and the self-updater. [`PARITY.md`](../deploy/PARITY.md): how it keeps up with Edison's server |
| [`deploy/`](../deploy/README.md) | The creator's full stack: pinned `compose.yml`, runbook, setup CLI, update / rollback and backup scripts, the patched AltMount build |
| [`relay/`](../relay) | The watch party relay and short-link landing page (Cloudflare Worker) |
| [`config/`](../config) | Server-side settings: Jellyfin, Seerr, Recyclarr and custom formats for Radarr / Sonarr |
| [`contracts/`](../contracts) | Upstream API specs (Seerr, Radarr, Sonarr, Jellyfin enums) that the contract tests check against |
| [`tests/`](../tests) | Vitest unit, contract and pipeline tests, fixtures, and the live-fake upstream servers |
| [`e2e/`](../e2e) | Playwright end-to-end specs (mock, live-fake, Tizen build, cross-browser, visual baselines) |
| [`scripts/`](../scripts) | Build helpers, benchmarks, the start-path simulator, release tooling and server / sports audit scripts |
| [`docs/`](README.md) | Guides, design notes, audits and status logs ([index](README.md)) |

## Develop

You need **Node.js 22.13 or newer** (the BFF uses `node:sqlite`) and npm. `ffmpeg` is needed only to regenerate the test
media and for a few preview tests.

```bash
npm install
npm run dev          # Vite on http://localhost:5173, demo data unless a BFF answers /api/config
```

`npm run dev` needs no server: with no backend reachable the app runs on `MockSource`, a fictional library plus real
Netflix Top 10 titles with generated artwork, and a simulated request pipeline. Append `?mockSpeed=6` to any URL to
speed the pipeline up, or `?layout=tv` to preview the TV layout in a desktop browser.

To run the real server locally against the demo data, or against your own Jellyfin and Seerr:

```bash
npm run build                                  # dist/web (SPA) + server/dist/index.js (BFF)
MODE=mock node server/dist/index.js            # serves the app on :8080 with demo data
MODE=live JELLYFIN_URL=… JELLYFIN_API_KEY=… SEERR_URL=… SEERR_API_KEY=… node server/dist/index.js
```

### Common commands

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server on :5173 |
| `npm test` | `tsc --strict` on web, server and tests, then vitest unit and contract tests. Run before every commit |
| `npm run e2e` | Builds the web app, demo and Tizen bundles, then runs Playwright |
| `npm run lint:compat` | Fails on any unguarded Web API newer than Chromium 85 (Tizen 6.5) |
| `npm run build` | Production build: `dist/web` and `server/dist/index.js` |
| `npm run build:demo` | `dist-demo/index.html`, one self-contained file with the demo, no server needed |
| `npm run build:tizen` | Classic (non-module) Samsung TV build in `dist/tizen` ([docs/tizen.md](tizen.md)) |
| `npm run bench` | Build plus Playwright / CDP benchmarks against budgets ([BENCHMARKS.md](../BENCHMARKS.md)) |
| `npm run sim` | Start-path simulation, time to first frame by file class and line ([SIMULATION.md](../SIMULATION.md)) |
| `npm run bundle:report` | Gzip size of the first-load JS and CSS |
| `npm run gen:media` | Regenerates the test reel (H.264 and VP9, HLS, trickplay sprite, subtitles) with ffmpeg |

`npm install` also runs `scripts/install-hooks.sh`, which points git at `.githooks`: each commit is pushed to GitHub
in the background as a backup. Set `EVSIU_NO_BACKUP=1` to skip it. Versioning is described in
[docs/VERSIONING.md](VERSIONING.md).

## Testing

All tests run offline. Jellyfin, Seerr, Netflix's Top 10 feed, TMDB and the \*arr apps are replaced by fakes built from
their real specs and SDKs (kept in [`contracts/`](../contracts)), so no real service is contacted.

| Layer | Where | Run with |
|---|---|---|
| Type checks | `web/`, `server/`, `tests/` under `tsc --strict` | `npm test` |
| Unit tests | `tests/unit`: search, catalogue fusion, device profiles, smart start, resume, subtitles, sports, D-pad targeting | `npm test` |
| Contract tests | `tests/contract`: the BFF against fake Jellyfin, Seerr, \*arr, AltMount and Netflix servers checked against their specs | `npm test` |
| End to end | `e2e/`: Playwright projects `mock` (the SPA on demo data), `live-fake` (real BFF + fake upstreams, Tizen classic build), plus cross-browser and visual baselines | `npm run e2e` |
| Compatibility | eslint-plugin-compat for Chromium 85 and a CSS audit of the Tizen build | `npm run lint:compat` |
| Performance | key-press latency, time to first frame, bundle size, start-path simulation | `npm run bench`, `npm run sim` |

What each test proves and what can only be verified on a real server and TVs is in [TESTING.md](../TESTING.md); open
items are in [docs/known-gaps.md](known-gaps.md).

## CI and releases

GitHub Actions runs on pushes to the default branch, `integration`, and on version tags.

| Workflow | What it does |
|---|---|
| [CI](../.github/workflows/ci.yml) | Type checks, vitest, compat lint and client checks; Playwright e2e in 8 shards; a benchmark smoke run |
| [Docker image](../.github/workflows/docker.yml) | Builds the app image (SPA + BFF, Node 22 Alpine, non-root, `/healthz`) and publishes it to GHCR |
| [Android TV app](../.github/workflows/android.yml) | Kotlin unit tests, lint, debug and release APKs, published as a rolling prerelease and on version tags |
| [Tizen + webOS packages](../.github/workflows/tizen-webos.yml) | Builds the Samsung `.wgt` and LG `.ipk` with checksums |
| [Apple TV app](../.github/workflows/apple-tv.yml) | Compiles the SwiftUI client on macOS |
| [AltMount image](../.github/workflows/altmount.yml) | Builds the patched AltMount image the home install uses |
| [rclone image](../.github/workflows/rclone.yml) | Builds the patched rclone image the home install uses, and reads a damaged file through a real mount |
| [Weekly release](../.github/workflows/release-weekly.yml) | Cuts the next patch release by itself once a week when `integration` changed and CI is green; run it by hand to release now |
| [Release](../.github/workflows/release.yml) | Turns a `vX.Y.Z` tag into a GitHub Release with the changes since the last tag |
| [Updates](../.github/workflows/updates.yml) | Runs the real updater in Docker (install, update, roll back) on each release |

Images are signed with Sigstore; home installs take only signed `v*` releases ([docs/RELEASING.md](RELEASING.md)).

## Deployment

The app ships as one container image: the built SPA and the BFF in a single Node 22 Alpine image that runs as a
non-root user and exposes `/healthz`. There are three ways to run it.

- **Home install (simplest).** [SELF-HOSTING.md](../SELF-HOSTING.md): one command, the lean stack in
  [`deploy/home/`](../deploy/home/compose.yml), automatic signed updates.
- **The full stack (the creator's own server).** [`deploy/`](../deploy/README.md) stands up the whole media stack (Jellyfin, Seerr,
  Radarr / Sonarr, Prowlarr, AltMount, rclone, Bazarr, Maintainerr, the app and more) from one pinned `compose.yml`,
  then configures it end to end with the idempotent `evsiu-setup` CLI. Follow [deploy/RUNBOOK.md](../deploy/RUNBOOK.md)
  phase by phase. Check [deploy/MEMORY.md](../deploy/MEMORY.md) before adding services.
- **Just the app.** If Jellyfin, Seerr and a reverse proxy already run, add the container from
  [`compose.example.yml`](../compose.example.yml) and follow [docs/deploy-standalone.md](deploy-standalone.md).

Updates: [`deploy/app-update.sh`](../deploy/app-update.sh) pulls the image CI publishes, pins its digest, recreates the
container and rolls back automatically if it does not come up healthy. The app's state (progress ledger, profiles,
invites, audit log) is backed up nightly; [`deploy/ledger-restore.sh`](../deploy/ledger-restore.sh) lists, verifies and
restores those backups.

TV apps: see the device matrix and install steps in [clients/README.md](../clients/README.md) and
[docs/tizen.md](tizen.md). The Fire TV app is sideloaded for personal use only and is never published to a store.

## Configuration

The BFF is configured entirely through environment variables. The ones you need first:

| Variable | Purpose |
|---|---|
| `MODE` | `mock` (demo, no upstreams) or `live` |
| `JELLYFIN_URL`, `JELLYFIN_API_KEY` | Jellyfin base URL and an API key |
| `SEERR_URL`, `SEERR_API_KEY` | Seerr base URL and API key |
| `PUBLIC_URL` | The app's public address, used for invite links and QR codes |
| `CACHE_DIR`, `STATE_DIR` | Image cache and the SQLite state database |
| `WARM_ROOTS` | The read-only rclone mount the BFF may pre-buffer from |

Every variable and its default: [docs/configuration.md](configuration.md). For the full stack, copy
[`deploy/.env.example`](../deploy/.env.example) to `deploy/.env` and fill it in. Never commit `.env` files, API keys or
generated secrets.

## Security and access

- Secrets live only on the server. The browser never sees an upstream key or a Jellyfin token; session ids travel in a
  header, never in a URL, and media and image URLs carry short-lived signed tokens.
- At home the app is reached over the LAN. Away from home, video goes over Tailscale. A Cloudflare Tunnel may serve the
  app for browsing behind Cloudflare Access, but the BFF refuses playback through the tunnel.
- Profiles have no PINs or passwords inside the app; remote access is what is protected (Cloudflare Access and an
  Authelia gate for invited family). Admin actions support TOTP two-factor and are written to an audit log.

Details: [SECURITY.md](../SECURITY.md) and [ACCESS.md](../ACCESS.md).

## Product principles

These are the owner's standing rules for the product, and they shape most design decisions in the code:

- Store as little as possible on the server. Retention is short and time-based, not tied to finishing a title. Playback
  state (watched, resume position) is never wiped.
- Carousels load and offload titles; there is no "Get" or download wording on them. A Download button exists only on
  show and movie pages, for long-term downloads.
- No PINs or passwords in the app: open profiles, one tap.
- No time estimates in the UI. Show only titles that are actually available, and let search find everything available.
- Apple TV Liquid Glass with a thin font, no white borders on selections, and real logos for brand tiles. Sports has
  its own newer design.
- Sports data comes from free sources only; anything paid is flagged with its cost first.
- Everything is tested across devices, and D-pad responsiveness and animation smoothness on a Fire TV 4K matter.

## Documentation

The [docs index](README.md) lists every guide, design note and audit by topic. The main guides:

| Guide | Topic |
|---|---|
| [docs/architecture.md](architecture.md) | Components, data flow, mock vs live, search, the merged catalogue, speed |
| [docs/experience.md](experience.md) | The look, Apple TV parity, profiles, Live TV and DVR |
| [docs/playback.md](playback.md) | Quality, warming, smart start, subtitles, pre-warming, the progress ledger |
| [docs/pipeline.md](pipeline.md) | Request to playable, and every variable that changes it |
| [docs/configuration.md](configuration.md) | All environment variables |
| [SELF-HOSTING.md](../SELF-HOSTING.md) · [docs/setup](setup/README.md) | Home install and every device |
| [docs/RELEASING.md](RELEASING.md) | How a change reaches every install |
| [deploy/RUNBOOK.md](../deploy/RUNBOOK.md) | Setting up the full stack |
| [clients/README.md](../clients/README.md) | TV and streaming-box clients |
| [TESTING.md](../TESTING.md) · [FEATURES.md](../FEATURES.md) | Test coverage and feature traceability |
| [docs/known-gaps.md](known-gaps.md) | What is not built or not yet verified |
