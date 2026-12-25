# evsiu Media documentation

Every document in the repository, grouped by what you are trying to do. New here? Read the
[project README](../README.md) first, then [DEVELOPING.md](DEVELOPING.md).

Dated notes (in [notes/](notes/), `*-2026-11-05.md` and similar) are working records from one batch of work: they explain why something was
built the way it was, but the code and the undated guides win where they differ.

## Start here

| Document | What it covers |
|---|---|
| [Project README](../README.md) | What evsiu Media is and how to get your own |
| [DEVELOPING.md](DEVELOPING.md) | How it fits together, the repository layout, running, testing, CI and deployment at a glance |
| [architecture.md](architecture.md) | The SPA, the BFF and the upstream services; mock vs live data; search; the merged catalogue; speed work |
| [every-device.md](every-device.md) | Every change covers every device: how each one updates, where to build, the checks that hold it |
| [coverage.md](coverage.md) | Every feature against every device, connection and kind of file: what is checked, what only a real device can prove |
| [experience.md](experience.md) | The Apple TV look and focus engine, Apple TV app parity, profiles and invites, Live TV and DVR, title facts |
| [playback.md](playback.md) | Device profiles, quality lanes, warming, smart start, subtitles, pre-warming, RAM head store, progress ledger |
| [configuration.md](configuration.md) | Every BFF environment variable and its default |
| [known-gaps.md](known-gaps.md) | What is not built yet and what has only been tested against fakes |
| [../FEATURES.md](../FEATURES.md) | Every promised feature traced to the tests that prove it |

## Running it

| Document | What it covers |
|---|---|
| [../deploy/README.md](../deploy/README.md) | The turnkey bundle: the 26-service stack, scripts and the `evsiu-setup` CLI |
| [../deploy/RUNBOOK.md](../deploy/RUNBOOK.md) | Phase-by-phase setup from a bare host to "press Play", with verification and rollback |
| [../SELF-HOSTING.md](../SELF-HOSTING.md) | Set up your own, step by step |
| [setup/running.md](setup/running.md) · [setup/troubleshooting.md](setup/troubleshooting.md) · [setup/costs.md](setup/costs.md) | After the install: updates, storage, backups, removing it; what to do when something goes wrong; what the accounts cost |
| [setup/](setup/README.md) | Short install guides per device (Fire TV, Android TV, Apple TV, iPhone/iPad, Mac, Windows, browsers) |
| [deploy-standalone.md](deploy-standalone.md) | Adding only the app container to an existing Jellyfin + Seerr stack |
| [../deploy/SETTINGS.md](../deploy/SETTINGS.md) | Best picture, audio, speed and efficiency settings for every service and device |
| [../deploy/MEMORY.md](../deploy/MEMORY.md) | The shared RAM budget; check it before adding a service |
| [../deploy/ESTIMATES-SETUP.md](../deploy/ESTIMATES-SETUP.md) | Setup time from different starting points |
| [../deploy/proxmox/README.md](../deploy/proxmox/README.md) | Host tuning and the media LXC |
| [../deploy/setup/CONTRACTS.md](../deploy/setup/CONTRACTS.md) | The API contracts the setup CLI is tested against |
| [../ACCESS.md](../ACCESS.md) | Reaching the app at home, away (Tailscale) and through Cloudflare Access |
| [../SECURITY.md](../SECURITY.md) | Traffic paths, admin 2FA, audit log, rate limits |
| [SECURITY-REVIEW-2026-10.md](notes/SECURITY-REVIEW-2026-10.md) | The October 2026 security review |
| [../MAINTAINERR.md](../MAINTAINERR.md) | Keep-while-watching eviction rules fed by the progress ledger |
| [../RAM-CACHE.md](../RAM-CACHE.md) | The RAM hot cache, transcode tmpfs and the start path |
| [../config/jellyfin-server.md](../config/jellyfin-server.md) · [../config/seerr.md](../config/seerr.md) · [../config/recyclarr.yml](../config/recyclarr.yml) | Server settings for Jellyfin, Seerr (regular, 4K, 8K) and Recyclarr quality profiles |
| [app-updates.md](app-updates.md) | How the Android / Fire TV app updates itself |
| [RELEASING.md](RELEASING.md) | How a tagged release is built, signed and picked up by every home install |
| [VERSIONING.md](VERSIONING.md) | Version numbers, sub-patches and the GitHub backup hook |
| [../scripts/nas-audit/README.md](../scripts/nas-audit/README.md) | Read-only audits to run on the NAS |

## Devices

| Document | What it covers |
|---|---|
| [../clients/README.md](../clients/README.md) | Device matrix (picture, sound, install, status) and the Fire TV test plan |
| [../clients/android-tv/README.md](../clients/android-tv/README.md) · [INSTALL-FIRETV.md](../clients/android-tv/INSTALL-FIRETV.md) | Android TV / Google TV / Fire TV / Shield app and sideloading it |
| [../clients/apple-tv/APPLE-TV.md](../clients/apple-tv/APPLE-TV.md) | The SwiftUI Apple TV client |
| [../clients/webos/README.md](../clients/webos/README.md) | The LG webOS package |
| [tizen.md](tizen.md) | Building and installing the Samsung TV (Tizen) package |
| [native-player-parity.md](native-player-parity.md) | Native (Media3) player vs the web player |
| [dpad-navigation.md](dpad-navigation.md) · [dpad-audit-2026-11-06.md](notes/dpad-audit-2026-11-06.md) | Remote-control navigation rules and the D-pad audit |
| [firetv-perf-2026-11-06.md](notes/firetv-perf-2026-11-06.md) | Fire TV performance audit |
| [touch-rails.md](touch-rails.md) | Touch scrolling on phones and tablets |
| [alexa.md](alexa.md) | Alexa and voice control |

## Media pipeline (request → playable)

| Document | What it covers |
|---|---|
| [pipeline.md](pipeline.md) | The acquisition pipeline and every variable that changes it |
| [fetch-pipeline-2026-12.md](notes/fetch-pipeline-2026-12.md) | Measured fetch-to-play timeline, failure modes, per-device quality (Dec 2026 NAS review) |
| [prepare-pipeline-2026-11-05.md](notes/prepare-pipeline-2026-11-05.md) · [phase 2](notes/prepare-pipeline-phase2-2026-11-05.md) | The add-episode / add-movie pipeline and the Prepare screen |
| [pipeline-assessment-2026-11-05.md](notes/pipeline-assessment-2026-11-05.md) | Is the loading screen accurate? |
| [altmount-pipeline-research.md](altmount-pipeline-research.md) | AltMount fast-fail, config knobs and safety |
| [blocklist-policy.md](blocklist-policy.md) | When a release stays blocklisted |
| [proven-sources.md](proven-sources.md) | Keeping files that work, replacing ones that break |
| [jellyfin-add-delay-2026-11-03.md](notes/jellyfin-add-delay-2026-11-03.md) | Import → Jellyfin "ready" delay investigation |
| [resume-reliability-2026-11-05.md](notes/resume-reliability-2026-11-05.md) · [position-restore-audit.md](position-restore-audit.md) | Resume landing on the exact spot; focus and scroll restore |
| [audio-language-switch.md](audio-language-switch.md) | Which plays switch audio language in place and which reload |
| [downloads-2026-11-06.md](notes/downloads-2026-11-06.md) · [manage-clear-2026-11-06.md](notes/manage-clear-2026-11-06.md) | Long-term downloads; managing Up Next, history and storage |

## Live TV

| Document | What it covers |
|---|---|
| [live-startup.md](live-startup.md) | Live TV time to first frame |
| [live-previews.md](live-previews.md) | What plays in live tile previews |
| [ads-break-detection.md](ads-break-detection.md) · [ads-timing-audit.md](ads-timing-audit.md) | Finding ad breaks without signalling, and timing precision |

## Sports

| Document | What it covers |
|---|---|
| [sports-data.md](sports-data.md) | Free data sources and how they are used |
| [sports-status-2026-11-05.md](notes/sports-status-2026-11-05.md) | Status snapshot |
| [sports-hub-league-design.md](sports-hub-league-design.md) | Hub, Watch and league pages |
| [sports-game-design.md](sports-game-design.md) · [sports-player-team-design.md](sports-player-team-design.md) | Game, player and team pages |
| [sports-f1-olympics-design.md](sports-f1-olympics-design.md) | F1 and Olympics pages |
| [sports-people-logos-2026-11-06.md](notes/sports-people-logos-2026-11-06.md) | People photos and team logos |
| [sports-watch-controls-2026-11-06.md](notes/sports-watch-controls-2026-11-06.md) | Sound and player controls on the Watch stage |
| [sports-ads.md](sports-ads.md) | Broadcast-native ad breaks |
| [../scripts/sports-audit/README.md](../scripts/sports-audit/README.md) | The sports screen audit script |

## Design and look

| Document | What it covers |
|---|---|
| [appletv-aesthetic-2026-11-06.md](notes/appletv-aesthetic-2026-11-06.md) · [look-gap-closed-2026-11-06.md](notes/look-gap-closed-2026-11-06.md) · [design-gap-2026-11-05.md](notes/design-gap-2026-11-05.md) | The Liquid Glass pass and the gap analysis behind it |
| [player-bar-sleek-2026-11-06.md](notes/player-bar-sleek-2026-11-06.md) · [player-browser-bar-and-dpad-2026-11-06.md](notes/player-browser-bar-and-dpad-2026-11-06.md) | The player bar on TVs and browsers |
| [art-fit-and-preview-volume-2026-11-06.md](notes/art-fit-and-preview-volume-2026-11-06.md) | Artwork fitting and preview volume |
| [people-pages-2026-11-06.md](notes/people-pages-2026-11-06.md) | Person pages |
| [search-coverage-2026-11-06.md](notes/search-coverage-2026-11-06.md) | Search and catalogue coverage |
| [catalog-backbone-plan.md](catalog-backbone-plan.md) | The catalogue backbone plan |
| [../COLLECTIONS.md](../COLLECTIONS.md) · [collections-design-review.md](collections-design-review.md) | Collections and seasonal programming |
| [seasonal-tiles-2026-11-06.md](notes/seasonal-tiles-2026-11-06.md) · [season-tile-text-2026-11-05.md](notes/season-tile-text-2026-11-05.md) · [seasonal-fall-thanksgiving-veterans.md](seasonal-fall-thanksgiving-veterans.md) | Seasonal and holiday tiles |
| [swarm-loader-2026-11-05.md](notes/swarm-loader-2026-11-05.md) · [swarm-fx-2026-11-05.md](notes/swarm-fx-2026-11-05.md) · [swarm-fx-integration-2026-11-06.md](notes/swarm-fx-integration-2026-11-06.md) · [loader-options-2026-11-05.md](notes/loader-options-2026-11-05.md) | The Swarm loader and Prepare screen visuals |
| [b16-fixes.md](notes/b16-fixes.md) · [b17-holdselect.md](notes/b17-holdselect.md) | Batch 16 fixes; Hold-Select and tab indicators |

## Quality, testing and performance

| Document | What it covers |
|---|---|
| [../TESTING.md](../TESTING.md) | What is tested, how, and what still needs real services |
| [../BENCHMARKS.md](../BENCHMARKS.md) | Benchmark results and the budgets the build must meet |
| [../SIMULATION.md](../SIMULATION.md) | The start-path simulation (time to first frame by file class and line) |
| [../ESTIMATES.md](../ESTIMATES.md) | Time and scale estimates |
| [requirements-audit-2026-11-05.md](notes/requirements-audit-2026-11-05.md) | Requirements audit |

## Status and history

| Document | What it covers |
|---|---|
| [audit-2026-12/REPORT.md](notes/audit-2026-12/REPORT.md) | December 2026 audit: summary report, with defect lists for the [server](notes/audit-2026-12/server.md), [player](notes/audit-2026-12/player.md), [UI and e2e](notes/audit-2026-12/ui.md) and [Fire TV](notes/audit-2026-12/fire-tv.md), plus a generated [inventory](notes/audit-2026-12/INVENTORY.md) |
| [release-zzo-2026-12-06.md](notes/release-zzo-2026-12-06.md) | Release 0.17.27-zzo: the audit fixes |
| [decisions/main-vs-integration.md](decisions/main-vs-integration.md) | Why `integration` is the line of truth and `main` is stale |
| [status-zk-2026-11-06.md](notes/status-zk-2026-11-06.md) | Running status and backlog log |
| [backlog-zk-2026-11-06.md](notes/backlog-zk-2026-11-06.md) | Backlog from release zk |
| [release-zk-2026-11-06.md](notes/release-zk-2026-11-06.md) · [release-zj-status-2026-11-05.md](notes/release-zj-status-2026-11-05.md) | Release notes for zk and zj |
| [handoff-2026-11-01-night.md](notes/handoff-2026-11-01-night.md) | Status handoff, 1 Nov 2026 |
| [nas-audit-n6-2026-11-03.md](notes/nas-audit-n6-2026-11-03.md) | NAS audit n6 |
