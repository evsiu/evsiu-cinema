# deploy/ — the turnkey setup bundle for evsiu Cinema's media stack

Everything needed to stand the streaming stack up on the Proxmox box (UGREEN DXP6800 Pro, i5-1235U, 96 GB), in one
unprivileged LXC next to the TrueNAS VM, configured end to end by an idempotent CLI. **Nothing in here has been run on
the NAS**: the sandbox that built it cannot reach 192.168.12.x, Docker Hub or GHCR. What *was* run is listed under
"Validation". Start with [RUNBOOK.md](RUNBOOK.md).

| File | What |
|---|---|
| [RUNBOOK.md](RUNBOOK.md) | phase-by-phase steps, Edison's hands-on time per phase, verification commands, rollback |
| [ESTIMATES-SETUP.md](ESTIMATES-SETUP.md) | setup time from different starting points (fresh, migrate, rebuild, re-run) |
| [SETTINGS.md](SETTINGS.md) | every setting for picture, audio, speed, efficiency — per service and device, fact vs judgment, sources |
| [MEMORY.md](MEMORY.md) | the shared 96 GB: why an LXC, page cache vs tmpfs (measured), the RAM table with the AI VM on/off |
| [proxmox/](proxmox/README.md) | `host-tuning.sh`, `create-lxc.sh`, hookscripts, `lxc-bootstrap.sh` (`--dry-run`, shellcheck-clean) |
| [compose.yml](compose.yml) + [.env.example](.env.example) | the whole stack, 22 services, pinned tags |
| [check-tags.sh](check-tags.sh) | verifies every pinned tag exists in its registry (run first on the NAS) |
| [seed.sh](seed.sh) | runs `evsiu-setup seed` with plain `docker run` (compose refuses to start until the generated secrets exist) |
| [setup/](setup/) | `evsiu-setup` — Node 22 TypeScript CLI: `seed`, `plan`, `apply`; specs, fakes, contract tests ([CONTRACTS.md](setup/CONTRACTS.md)) |

## The stack (compose.yml)

`gluetun` (Mullvad WireGuard, kill switch) → `qbittorrent` (network_mode `service:gluetun`, bound to `tun0`) ·
`nzbdav` (profile `usenet-direct`) or `gluetun-usenet` + `nzbdav-vpn` (profile `usenet-vpn`) · `rclone` (FUSE mount of
NzbDav's WebDAV at `/mnt/remote/nzbdav`; healthy only when the mount is up — Jellyfin, the *arrs, Bazarr and the app
wait for it with `service_healthy` + `restart: true`) · `jellyfin` (`/dev/dri/renderD128`, 2 GB tmpfs `/transcode`,
cache on NVMe) · `seerr` · `radarr`, `radarr-4k`, `sonarr`, `sonarr-4k`, `sportarr` · `prowlarr`, `flaresolverr` ·
`bazarr` · `recyclarr` (daily cron, round-6 `config/recyclarr.yml`) · `cleanuparr` · `maintainerr` · `evsiu-cinema`
(built from this repo; `/mnt/remote` read-only, NVMe head files + 2 GB pinned tmpfs, PSI / cgroup / host-meminfo
mounts) · `fastchannels` (profile `fast`, FAST-channel M3U + XMLTV for Jellyfin Live TV) · `setup` (profile `setup`, runs
the CLI on the stack's network). Every service: pinned tag from `.env`, `mem_limit` + `mem_reservation`, healthcheck
(or the image's own), `restart: unless-stopped`, compressed rotated logs (local driver, 10 MB × 5).

HDHomeRun note: Docker bridge networking can't receive the tuner's UDP discovery broadcast, so it is added by IP
(`HDHOMERUN_URL`); give the tuner a DHCP reservation.

## Image tags (pinned in `.env.example`, looked up 2026-10-17)

Looked up with `git ls-remote --tags` against each project's GitHub repository (the release tags; the GitHub release
API was not reachable). Registry tag formats were taken from each project's release workflow where they differ from the
git tag; **`./check-tags.sh` confirms them against the registries on the NAS**.

| Service | Image | Tag | Upstream version |
|---|---|---|---|
| Gluetun | `qmcgaw/gluetun` | `v3.41.3` | qdm12/gluetun v3.41.3 |
| qBittorrent | `lscr.io/linuxserver/qbittorrent` | `5.2.4_v2.0.15-ls480` | qBittorrent 5.2.4 / libtorrent 2.0.15 |
| NzbDav | `nzbdav/nzbdav` | `0.6.4` | v0.6.4 (version.txt) |
| rclone | `rclone/rclone` | `1.75.2` | v1.75.2 |
| Jellyfin | `jellyfin/jellyfin` | `12.2.0` | v12.2 (OpenAPI x-jellyfin-version 12.2.0; @jellyfin/sdk 1.0.x targets 12.x, the app uses sdk 1.0.0) |
| Seerr | `ghcr.io/seerr-team/seerr` | `v3.5.0` | v3.5.0 |
| Radarr | `lscr.io/linuxserver/radarr` | `6.4.4.10685-ls321` | v6.4.4.10685 |
| Sonarr | `lscr.io/linuxserver/sonarr` | `4.0.20.3014-ls329` | v4 line (linuxserver `main`) |
| Prowlarr | `lscr.io/linuxserver/prowlarr` | `2.6.5.5623-ls163` | v2.6.5.5623 |
| Bazarr | `lscr.io/linuxserver/bazarr` | `v1.6.2-ls368` | v1.6.2 |
| Sportarr | `sportarr/sportarr` | `4.1.10` | v4.1.10 |
| FlareSolverr | `ghcr.io/flaresolverr/flaresolverr` | `v3.5.2` | v3.5.2 |
| Recyclarr | `ghcr.io/recyclarr/recyclarr` | `8.8.0` | v8.8.0 |
| Cleanuparr | `ghcr.io/cleanuparr/cleanuparr` | `2.10.11` | v2.10.11 |
| Maintainerr | `ghcr.io/maintainerr/maintainerr` | `3.30.1` | v3.30.1 |
| FastChannels | `ghcr.io/kineticman/fastchannels` | `v5.6.0` | v5.6.0 |
| Node (setup CLI) | `node` | `22.22.0-alpine` | Node 22 LTS |
| evsiu-cinema | built locally | `local` | this repo |

### NzbDav is unmaintained — read this
`nzbdav-dev/nzbdav`'s README now says *"This project is no longer maintained"* and points to community forks
(`infinidysk/infinidysk` v1.6.2, `qooode/nzbdavex` v1.2.0) and similar projects (`javi11/altmount` v0.3.2,
`sirrobot01/decypharr`). v0.6.4 is pinned because the whole design (and RAM-CACHE.md's measurements) is built on it, and
because it contains the fix for the auth bypass reported on 2026-03-17 (affected 0.2.46–0.6.1). Keep NzbDav off the
tunnel (it is: LAN/Tailscale only). Before relying on it long-term, evaluate a fork that keeps NzbDav's SABnzbd API and
WebDAV layout — the bundle only depends on: the SABnzbd-compatible API, `/api/get-config` + `/api/update-config`, the
`.ids` / `completed-symlinks` layout and symlink imports. The CLI's NzbDav step is isolated in
`setup/src/services/nzbdav.ts` with its own derived spec.

## evsiu-setup (the CLI)

```sh
./seed.sh                                 # once, before any compose command: generated secrets, rclone obscured pass, qBittorrent.conf
docker compose run --rm setup plan        # read-only diff (GETs + sign-ins); secrets shown as ‹secret›
docker compose run --rm setup apply       # service by service, re-planning until each one reports no diff
docker compose run --rm setup plan --only jellyfin,seerr --detailed-exitcode   # exit 2 = changes pending
```
Order: NzbDav → qBittorrent → Jellyfin (wizard, admin, 4 API keys written to `.env`, encoding, 8 libraries, Live TV,
Intro Skipper, profiles) → Radarr ×2, Sonarr ×2 (tags, root folders, NzbDav prio 1 + qBittorrent prio 2, Usenet-first
delay profile, media management, TRaSH Jellyfin naming, completed download handling, Connect → Jellyfin) → Sportarr →
Prowlarr (FlareSolverr proxy, app sync ×5) → Bazarr → Cleanuparr → Seerr (Jellyfin auth, library sync, regular + 4K
servers, roles/auto-approve, quotas, user import, initialize) → Maintainerr (Jellyfin, Seerr, *arr servers, the
MAINTAINERR.md rules) → evsiu-cinema (`PREWARM_TAG_*` into `.env`, `/healthz`).
Non-secret choices: `setup/config/desired.json` over `setup/src/desired.ts`. Secrets only in `.env` (mode 600).
Masked secrets (`********`, `••••••••`) are never "fixed" unless `--force-secrets`.
API keys that only exist in config files (Sportarr `config.xml`, Bazarr `config.yaml`) are read from the appdata mount.

## Validation (what was run, 2026-10-17)

| Check | Result |
|---|---|
| `compose.yml` against the official **compose-spec JSON schema** (compose-spec/compose-spec@de284328, draft 2020-12) | **valid** (22 services, interpolated with `.env.example`) |
| **`docker compose config`** (Docker Compose v5.5.1, preinstalled in the sandbox — the GitHub release binary was not needed) for profiles `usenet-direct,fast` / `usenet-vpn` / `+setup` | **ok** — 19 / 19 / 20 services resolved |
| House rules (pinned tags, limits, healthchecks, log rotation, restart, networks, mount ordering) | **0 problems** |
| The raw `.env.example` through docker compose's own dotenv parser (inline comments, `KEY=   # comment`) | **ok** — values parse as intended |
| **shellcheck** 0.11.0 (`-x -S style`, all severities) on 7 scripts | **clean**; `--dry-run` of host-tuning and create-lxc completes; lib.sh helpers proven idempotent (2nd run: 0 changes) |
| **Contract tests** (vitest, `npm test` in setup/) | **35 tests passed** (unit 17, end-to-end 10, validators 8). 1 303 requests in the end-to-end runs, **0 invalid**: 138 distinct operations validated against **published** OpenAPI documents (Jellyfin 12.2, Radarr, Sonarr, Prowlarr, Seerr v3.5.0), 45 against schemas **derived from source**; fake responses also spec-valid |
| Idempotence | seed → plan → apply → **plan = no changes** (after the one Jellyfin restart for the plugin); a drift run (25 hand edits across all services) → plan shows them → apply → plan clean |
| No secret in output | every generated/stored secret checked absent from seed/plan/apply/`--json` output |
| Page cache vs tmpfs under a cgroup limit | measured (MEMORY.md): cache reclaimed, no OOM; anonymous and tmpfs → OOM kill |

### Calls with no published spec (validated against derived schemas only)
- **Sportarr**: `GET /api/system/status`, `GET/POST /api/rootfolder`, `GET/POST/PUT /api/downloadclient[/{id}]`, `GET/POST/PUT /api/notification[/{id}]`
- **qBittorrent**: `POST /api/v2/auth/login`, `GET /api/v2/app/preferences`, `POST /api/v2/app/setPreferences`, `GET /api/v2/torrents/categories`, `POST /api/v2/torrents/createCategory`, `POST /api/v2/torrents/editCategory` (schema generated from the official wiki's preferences table)
- **NzbDav**: `POST /api/is-onboarding`, `/api/create-account`, `/api/get-config`, `/api/update-config`
- **Maintainerr**: `GET/PATCH /api/settings`, `POST /api/settings/jellyfin`, `POST /api/settings/seerr`, `GET/POST /api/settings/{radarr|sonarr|sportarr}`, `PUT /api/settings/{kind}/{id}`, `GET/POST/PUT /api/rules` (its Swagger exists only at runtime)
- **Bazarr**: `GET/POST /api/system/settings` (hidden even from Bazarr's runtime Swagger), `GET /api/system/languages/profiles`
- **Cleanuparr**: `GET /api/auth/status`, `POST /api/auth/setup/account`, `POST /api/auth/setup/complete`, `POST /api/auth/login`, `GET /api/configuration/{kind}`, `POST/PUT /api/configuration/{kind}/instances[/{id}]`, `GET/POST/PUT /api/configuration/download_client[/{id}]`, `GET/PUT /api/configuration/queue_cleaner`
- **evsiu-cinema**: `GET /healthz`
- **Spec drift in published specs** (sent fields the document doesn't list; checked against server source instead): Seerr `POST /auth/jellyfin` (port, useSsl, urlBase), `POST /settings/main` (defaultQuotas, mediaServerLogin, discoverRegion, streamingRegion, cacheImages), `POST /settings/jellyfin` (ip, port, useSsl, urlBase, apiKey), `POST /settings/{radarr,sonarr}` (tags, tagRequests; Sonarr seriesType, animeSeriesType, monitorNewItems). Radarr/Sonarr specs come from `develop`/`main` branches (not tag-pinned files).

### Not verified here (needs the NAS)
Registry tag formats (→ `check-tags.sh`); the CT's render gid (printed by `create-lxc.sh`); real Jellyfin/Seerr/…
behaviour beyond what the specs and source say; Docker-in-LXC overlay2 on this ZFS version; Mullvad city naming in
Gluetun (`MULLVAD_CITIES`); the S95/Vizio/Shield menu names (SETTINGS.md marks them **V**); whether an Intro Skipper build
for Jellyfin 12 exists in its repository.

## Notes for the app (round-7 BFF)
`compose.yml` passes the memory-controller inputs as `MEM_MEMINFO`, `MEM_HOST_MEMINFO`, `MEM_CGROUP_DIR`, `MEM_PSI`,
`MEM_FLOOR_GB`, and the head store as `HEADSTORE_DIR` (NVMe, page cache) / `HEADSTORE_PINNED_DIR` +
`HEADSTORE_PINNED_GB` (tmpfs) — MEMORY.md, last section. Rename in compose.yml if the BFF uses other names. Also corrected
versus `compose.example.yml`: `TRUSTED_PROXIES` = NPM on TrueNAS (192.168.12.90/32), `LAN_CIDRS` = 192.168.12.0/24,
`RCLONE_MOUNT_ROOT` = `/mnt/remote/nzbdav`, and rclone needs `--links --use-cookies` for NzbDav's symlinks.

## Developing the bundle
```sh
cd deploy/setup && npm ci && npm test       # build, typecheck, 35 tests, regenerate CONTRACTS.md
npm run validate:compose                    # schema + docker compose config + house rules
npm run shellcheck
npm run derive:specs                        # regenerate specs/derived/*.json (qBittorrent from the stored wiki page)
```
`setup/dist/` is committed: the NAS runs it with plain `node` (no npm install, no runtime dependencies).
