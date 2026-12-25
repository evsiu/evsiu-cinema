# evsiu Media

[![CI](https://github.com/evsiu/evsiu-cinema/actions/workflows/ci.yml/badge.svg?branch=integration)](https://github.com/evsiu/evsiu-cinema/actions/workflows/ci.yml)
[![Docker image](https://github.com/evsiu/evsiu-cinema/actions/workflows/docker.yml/badge.svg?branch=integration)](https://github.com/evsiu/evsiu-cinema/actions/workflows/docker.yml)

A private, Apple TV–style streaming app for a home media server. It is a web app, a small Node backend and native TV
clients that sit in front of **Jellyfin**, **Seerr** and the **\*arr** stack on a home server, and make the whole thing
feel like one polished streaming service for a household and a few invited guests.

The repository is named `evsiu-cinema`; the product is **evsiu Media**.

<table>
  <tr>
    <td><img src="docs/notes/shots-zk-verify/tv-home.png" alt="Home screen on a TV: hero with Play, seasonal collection tiles below" width="100%"></td>
    <td><img src="docs/notes/shots-zk-verify/tv-sports.png" alt="Sports hub on a TV: live and upcoming games, tonight's schedule and top stories" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub>Home (demo data)</sub></td>
    <td align="center"><sub>Sports (demo data)</sub></td>
  </tr>
</table>

## Set it up

Host your own copy on a computer that stays on. One command installs everything (Jellyfin, Radarr, Sonarr, Prowlarr,
Seerr, Bazarr, Sportarr, AltMount and the app), asks for each account as it goes (and says where to find every value),
connects it all, and keeps it updated from signed releases. When it says "Everything is set up", it is.

Paste the line for **the computer that will be the server** (not the TV, phone or laptop you watch on):

**Linux computer or NAS**, in its terminal or over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.sh | sudo bash
```

**Windows 10 or 11 PC**, in PowerShell ([what it does](SELF-HOSTING.md#on-a-windows-pc)):

```powershell
irm https://raw.githubusercontent.com/evsiu/evsiu-cinema/integration/deploy/home/install.ps1 | iex
```

The Linux line doesn't work in PowerShell ("A parameter cannot be found that matches parameter name 'fsSL'"): use the
Windows one there. A Mac can watch, but can't be the server.

1. **Before:** make three accounts, step by step in [SELF-HOSTING.md](SELF-HOSTING.md#1-what-you-need):
   - a **Usenet provider** ([Newshosting](SELF-HOSTING.md#2-a-usenet-provider-paid-monthly)): you'll need its user name and password,
   - a **Usenet indexer** ([NZBgeek](SELF-HOSTING.md#3-a-usenet-indexer-small-yearly-fee)): you'll need its API key (needs a paid membership),
   - a free **TMDB** token ([how](SELF-HOSTING.md#4-a-tmdb-token-free)). Invited to a private copy? Also a free [GitHub key](SELF-HOSTING.md#invited-to-a-private-copy).
   - **Optional:** Intel/AMD graphics (found automatically), [Tailscale](docs/setup/away-from-home.md) for away from
     home (the installer offers it), a web address, phone alerts.
   - **Not needed:** a VPN, torrents, or setting up Jellyfin or the \*arr apps yourself.
   - [Options, what we use and what it costs](SELF-HOSTING.md#where-to-get-them-and-what-they-cost): about $30–55 for
     the first year with holiday deals, $60–125 at regular prices.
2. **Run the command** and answer its questions. Then check **Settings › Setup** in the app (all green; a red dot says
   what's wrong, and [If something goes wrong](SELF-HOSTING.md#if-something-goes-wrong) says what to do).
3. **Your devices:** step-by-step guides for [Fire TV](docs/setup/fire-tv.md), [Google TV and Android TV](docs/setup/android-tv.md),
   [LG](docs/setup/lg.md) and [Samsung](docs/setup/samsung.md) TVs, [Apple TV](docs/setup/apple-tv.md),
   [iPhone and iPad](docs/setup/iphone-ipad.md), [Mac](docs/setup/mac.md), [Windows](docs/setup/windows.md) and
   [any browser](docs/setup/browsers.md), plus [soundbar settings](docs/setup/README.md#soundbar).

Every install comes with free live channels, sports replays, audio and subtitles in any language, and watch parties
with other homes. Nothing extra to set up.

**Updates** install by themselves from signed releases ([latest](https://github.com/evsiu/evsiu-cinema/releases/latest)),
cut automatically each week. After each one, the updater connects anything new by itself. Turn them off, or update now,
in **Settings › Setup**. Still on 0.18.3? Run this once, then updates work on their own again:

```bash
sudo docker exec -e GITHUB_TOKEN= evsiu-updater sh updater.sh now
```

Full guide: [SELF-HOSTING.md](SELF-HOSTING.md) · releases and updates: [docs/RELEASING.md](docs/RELEASING.md)

## Contents

- [Set it up](#set-it-up)
- [What it does](#what-it-does)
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
- [Credits](#credits)

## What it does

**The whole catalogue is the library.** Every film and show TMDB knows about can be browsed. Titles already in your
library play at once. Everything else is **On demand**: pressing Play asks for it, shows the real progress and starts
playing when it lands. Files stream from Usenet through AltMount and an rclone mount, so very little is stored on the
server, and titles leave after a short, time-based window. Watch history and resume points live in the app's own
ledger and are never lost when a title leaves.

**Highlights**

- **Apple TV look and feel.** A Liquid Glass sidebar, full-bleed heroes with muted previews, a tvOS-style focus engine
  (scale, lift, tilt, parallax), Apple-structured title pages and a floating player transport. Built for a 10-foot,
  D-pad-driven TV layout first, down to phones with touch.
- **What's popular, really.** Rows are merged from what is popular on the major streaming services (TMDB watch-provider
  data via Seerr) and Netflix's official weekly Top 10, fused by reciprocal-rank fusion and badged ("#3 on Netflix").
- **Smart search.** Natural-language queries ("90s sci-fi with Keanu", "korean thrillers"), typo tolerance, and
  results across your library and the full catalogue.
- **The best picture and sound each device can take.** Every play sends what the device can really decode, and the
  backend builds a matching Jellyfin device profile: direct play wherever possible, passthrough of Dolby Atmos where the
  device allows it, and a plain-words explanation of any conversion. One version per title: the best release the
  quality profile finds (4K first).
- **Any language.** A title's **...** menu › **More** offers every audio and subtitle language. Missing audio is added
  to your copy from another release, lined up with yours; subtitles come from Bazarr.
- **Fast starts.** Server-side warming of the Usenet mount, a measured "smart start" plan, and a RAM head store that
  starts recently relevant titles in well under a second.
- **Live TV and DVR.** Free channels (Pluto TV, Free-TV, iptv-org) out of the box, plus an antenna (HDHomeRun) if you
  have one: a guide with favourites, recordings, series recordings and channel zapping.
- **Sports.** A dedicated sports hub with live and upcoming games, league, team, player, F1 and Olympics pages,
  spoiler-free scores, replays of finished games and Multiview, all from free data sources.
- **Watch together.** Watch parties in sync with people in other homes, joined from a short link, with chat, GIFs and
  a phone remote.
- **Profiles for the household.** Open profiles (one tap, no PINs), invite links with a QR code for guests, kids limits,
  avatars, per-profile My List and Continue Watching, and downloads for offline viewing.
- **Every screen in the house.** The web app and installable PWA, plus packaged or native clients for Samsung (Tizen),
  LG (webOS), Android TV / Google TV / Fire TV / Shield, and Apple TV.

A full tour is in [docs/experience.md](docs/experience.md) and [docs/playback.md](docs/playback.md). Every promised
feature is traced to the tests that prove it in [FEATURES.md](FEATURES.md).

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

Details, including the Jellyfin and Seerr calls behind every screen: [docs/architecture.md](docs/architecture.md).

## Repository layout

| Path | What it is |
|---|---|
| [`web/`](web) | The SPA: Vite + React + TypeScript. Pages, player (native `<video>`, hls.js on demand), spatial D-pad navigation, styles |
| [`server/`](server) | The BFF: Fastify on Node 22. Serves the built SPA and `/api/*`, talks to Jellyfin, Seerr, the \*arrs, AltMount and sports sources |
| [`shared/`](shared) | Domain model, the `CinemaSource` interface and pure logic used by both sides (search, catalogue, quality, subtitles, sports) |
| [`clients/`](clients/README.md) | TV clients: Android TV / Fire TV (Kotlin, Media3), Apple TV (SwiftUI), LG webOS, and the APK download routes |
| [`tizen/`](tizen) | Samsung Tizen packaging (`config.xml`, icons) for the classic, Chromium 85-compatible build |
| [`deploy/home/`](deploy/home/compose.yml) | The home install: one-command installer, lean stack and the self-updater |
| [`deploy/`](deploy/README.md) | The creator's full stack: pinned `compose.yml`, runbook, setup CLI, update / rollback and backup scripts, the patched AltMount build |
| [`relay/`](relay) | The watch party relay and short-link landing page (Cloudflare Worker) |
| [`config/`](config) | Server-side settings: Jellyfin, Seerr, Recyclarr and custom formats for Radarr / Sonarr |
| [`contracts/`](contracts) | Upstream API specs (Seerr, Radarr, Sonarr, Jellyfin enums) that the contract tests check against |
| [`tests/`](tests) | Vitest unit, contract and pipeline tests, fixtures, and the live-fake upstream servers |
| [`e2e/`](e2e) | Playwright end-to-end specs (mock, live-fake, Tizen build, cross-browser, visual baselines) |
| [`scripts/`](scripts) | Build helpers, benchmarks, the start-path simulator, release tooling and server / sports audit scripts |
| [`docs/`](docs/README.md) | Guides, design notes, audits and status logs ([index](docs/README.md)) |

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
| `npm run build:tizen` | Classic (non-module) Samsung TV build in `dist/tizen` ([docs/tizen.md](docs/tizen.md)) |
| `npm run bench` | Build plus Playwright / CDP benchmarks against budgets ([BENCHMARKS.md](BENCHMARKS.md)) |
| `npm run sim` | Start-path simulation, time to first frame by file class and line ([SIMULATION.md](SIMULATION.md)) |
| `npm run bundle:report` | Gzip size of the first-load JS and CSS |
| `npm run gen:media` | Regenerates the test reel (H.264 and VP9, HLS, trickplay sprite, subtitles) with ffmpeg |

`npm install` also runs `scripts/install-hooks.sh`, which points git at `.githooks`: each commit is pushed to GitHub
in the background as a backup. Set `EVSIU_NO_BACKUP=1` to skip it. Versioning is described in
[docs/VERSIONING.md](docs/VERSIONING.md).

## Testing

All tests run offline. Jellyfin, Seerr, Netflix's Top 10 feed, TMDB and the \*arr apps are replaced by fakes built from
their real specs and SDKs (kept in [`contracts/`](contracts)), so no real service is contacted.

| Layer | Where | Run with |
|---|---|---|
| Type checks | `web/`, `server/`, `tests/` under `tsc --strict` | `npm test` |
| Unit tests | `tests/unit`: search, catalogue fusion, device profiles, smart start, resume, subtitles, sports, D-pad targeting | `npm test` |
| Contract tests | `tests/contract`: the BFF against fake Jellyfin, Seerr, \*arr, AltMount and Netflix servers checked against their specs | `npm test` |
| End to end | `e2e/`: Playwright projects `mock` (the SPA on demo data), `live-fake` (real BFF + fake upstreams, Tizen classic build), plus cross-browser and visual baselines | `npm run e2e` |
| Compatibility | eslint-plugin-compat for Chromium 85 and a CSS audit of the Tizen build | `npm run lint:compat` |
| Performance | key-press latency, time to first frame, bundle size, start-path simulation | `npm run bench`, `npm run sim` |

What each test proves and what can only be verified on a real server and TVs is in [TESTING.md](TESTING.md); open
items are in [docs/known-gaps.md](docs/known-gaps.md).

## CI and releases

GitHub Actions runs on pushes to the default branch, `integration`, and on version tags.

| Workflow | What it does |
|---|---|
| [CI](.github/workflows/ci.yml) | Type checks, vitest, compat lint and client checks; Playwright e2e in 8 shards; a benchmark smoke run |
| [Docker image](.github/workflows/docker.yml) | Builds the app image (SPA + BFF, Node 22 Alpine, non-root, `/healthz`) and publishes it to GHCR |
| [Android TV app](.github/workflows/android.yml) | Kotlin unit tests, lint, debug and release APKs, published as a rolling prerelease and on version tags |
| [Tizen + webOS packages](.github/workflows/tizen-webos.yml) | Builds the Samsung `.wgt` and LG `.ipk` with checksums |
| [Apple TV app](.github/workflows/apple-tv.yml) | Compiles the SwiftUI client on macOS |
| [AltMount image](.github/workflows/altmount.yml) | Builds the patched AltMount image the home install uses |
| [Weekly release](.github/workflows/release-weekly.yml) | Cuts the next patch release by itself once a week when `integration` changed and CI is green; run it by hand to release now |
| [Release](.github/workflows/release.yml) | Turns a `vX.Y.Z` tag into a GitHub Release with the changes since the last tag |
| [Updates](.github/workflows/updates.yml) | Runs the real updater in Docker (install, update, roll back) on each release |

Images are signed with Sigstore; home installs take only signed `v*` releases ([docs/RELEASING.md](docs/RELEASING.md)).

## Deployment

The app ships as one container image: the built SPA and the BFF in a single Node 22 Alpine image that runs as a
non-root user and exposes `/healthz`. There are three ways to run it.

- **Home install (simplest).** [SELF-HOSTING.md](SELF-HOSTING.md): one command, the lean stack in
  [`deploy/home/`](deploy/home/compose.yml), automatic signed updates.
- **The full stack (the creator's own server).** [`deploy/`](deploy/README.md) stands up the whole media stack (Jellyfin, Seerr,
  Radarr / Sonarr, Prowlarr, AltMount, rclone, Bazarr, Maintainerr, the app and more) from one pinned `compose.yml`,
  then configures it end to end with the idempotent `evsiu-setup` CLI. Follow [deploy/RUNBOOK.md](deploy/RUNBOOK.md)
  phase by phase. Check [deploy/MEMORY.md](deploy/MEMORY.md) before adding services.
- **Just the app.** If Jellyfin, Seerr and a reverse proxy already run, add the container from
  [`compose.example.yml`](compose.example.yml) and follow [docs/deploy-standalone.md](docs/deploy-standalone.md).

Updates: [`deploy/app-update.sh`](deploy/app-update.sh) pulls the image CI publishes, pins its digest, recreates the
container and rolls back automatically if it does not come up healthy. The app's state (progress ledger, profiles,
invites, audit log) is backed up nightly; [`deploy/ledger-restore.sh`](deploy/ledger-restore.sh) lists, verifies and
restores those backups.

TV apps: see the device matrix and install steps in [clients/README.md](clients/README.md) and
[docs/tizen.md](docs/tizen.md). The Fire TV app is sideloaded for personal use only and is never published to a store.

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

Every variable and its default: [docs/configuration.md](docs/configuration.md). For the full stack, copy
[`deploy/.env.example`](deploy/.env.example) to `deploy/.env` and fill it in. Never commit `.env` files, API keys or
generated secrets.

## Security and access

- Secrets live only on the server. The browser never sees an upstream key or a Jellyfin token; session ids travel in a
  header, never in a URL, and media and image URLs carry short-lived signed tokens.
- At home the app is reached over the LAN. Away from home, video goes over Tailscale. A Cloudflare Tunnel may serve the
  app for browsing behind Cloudflare Access, but the BFF refuses playback through the tunnel.
- Profiles have no PINs or passwords inside the app; remote access is what is protected (Cloudflare Access and an
  Authelia gate for invited family). Admin actions support TOTP two-factor and are written to an audit log.

Details: [SECURITY.md](SECURITY.md) and [ACCESS.md](ACCESS.md).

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

The [docs index](docs/README.md) lists every guide, design note and audit by topic. The main guides:

| Guide | Topic |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Components, data flow, mock vs live, search, the merged catalogue, speed |
| [docs/experience.md](docs/experience.md) | The look, Apple TV parity, profiles, Live TV and DVR |
| [docs/playback.md](docs/playback.md) | Quality, warming, smart start, subtitles, pre-warming, the progress ledger |
| [docs/pipeline.md](docs/pipeline.md) | Request to playable, and every variable that changes it |
| [docs/configuration.md](docs/configuration.md) | All environment variables |
| [SELF-HOSTING.md](SELF-HOSTING.md) · [docs/setup](docs/setup/README.md) | Home install and every device |
| [docs/RELEASING.md](docs/RELEASING.md) | How a change reaches every install |
| [deploy/RUNBOOK.md](deploy/RUNBOOK.md) | Setting up the full stack |
| [clients/README.md](clients/README.md) | TV and streaming-box clients |
| [TESTING.md](TESTING.md) · [FEATURES.md](FEATURES.md) | Test coverage and feature traceability |
| [docs/known-gaps.md](docs/known-gaps.md) | What is not built or not yet verified |

## Credits

- Film and TV data and images from [TMDB](https://www.themoviedb.org). This product uses the TMDB API but is not
  endorsed or certified by TMDB. Streaming availability data by JustWatch, via TMDB. Weekly charts from Netflix's
  published Top 10.
- Built on [Jellyfin](https://jellyfin.org), [Seerr](https://github.com/seerr-team/seerr) and the
  [Servarr](https://wiki.servarr.com) apps.
- Profile avatars: [DiceBear](https://www.dicebear.com/styles/) (code MIT; each style keeps its own licence, see
  [dicebear.com/licenses](https://www.dicebear.com/licenses/)).
- Icons: [Lucide](https://lucide.dev) (ISC). Fonts: Jost and IBM Plex, bundled via Fontsource.

This repository has no licence file, so default copyright applies.
