# deploy/ — the turnkey setup bundle for evsiu Media's media stack

Everything needed to stand the streaming stack up on the Proxmox box (UGREEN DXP6800 Pro, i5-1235U, 96 GB), in one
unprivileged LXC next to the TrueNAS VM, configured end to end by an idempotent CLI. **Nothing in here has been run on
the NAS**: the sandbox that built it cannot reach the home LAN, Docker Hub or GHCR. What *was* run is listed under
"Validation". Start with [RUNBOOK.md](RUNBOOK.md).

| File | What |
|---|---|
| [RUNBOOK.md](RUNBOOK.md) | phase-by-phase steps, Edison's hands-on time per phase, verification commands, rollback |
| [ESTIMATES-SETUP.md](ESTIMATES-SETUP.md) | setup time from different starting points (fresh, migrate, rebuild, re-run) |
| [SETTINGS.md](SETTINGS.md) | every setting for picture, audio, speed, efficiency — per service and device, fact vs judgment, sources |
| [MEMORY.md](MEMORY.md) | the shared 96 GB: why an LXC, page cache vs tmpfs (measured), the RAM table with the AI VM on/off |
| [proxmox/](proxmox/README.md) | `host-tuning.sh`, `create-lxc.sh`, hookscripts, `lxc-bootstrap.sh` (`--dry-run`, shellcheck-clean) |
| [compose.yml](compose.yml) + [.env.example](.env.example) | the whole stack, 26 services; `.env.example` holds the one list of service versions |
| [check-tags.sh](check-tags.sh) | verifies every pinned tag exists in its registry (run first on the NAS) |
| [seed.sh](seed.sh) | runs `evsiu-setup seed` with plain `docker run` (compose refuses to start until the generated secrets exist) |
| [app-update.sh](app-update.sh) | pull the app image CI publishes, pin its digest in `.env`, recreate, auto-rollback if unhealthy; `rollback` |
| [ledger-restore.sh](ledger-restore.sh) | list / verify / restore the app's nightly state backups (stop → restore → start → healthy) |
| [watchdog/watchdog.sh](watchdog/watchdog.sh) | the `watchdog` service: unhealthy containers, disk > 90 %, stale backup → ntfy; Uptime Kuma pushes |
| [setup/](setup/) | `evsiu-setup` — Node TypeScript CLI: `seed`, `plan`, `apply`, `fetch-apk`, `ledger-restore`, `monitors`; specs, fakes, contract tests ([CONTRACTS.md](setup/CONTRACTS.md)) |

## The stack (compose.yml)

`gluetun` (Mullvad WireGuard, kill switch) → `qbittorrent` (network_mode `service:gluetun`, bound to `tun0`) ·
the Usenet backend: `nzbdav` (profile `usenet-direct`), `gluetun-usenet` + `nzbdav-vpn` (profile `usenet-vpn`) or
`altmount` (profile `altmount`) · `rclone` (FUSE mount of the backend's WebDAV — remote `usenet:` — at
`/mnt/remote/nzbdav` or `/mnt/remote/altmount`; healthy only when the mount is up — Jellyfin, the *arrs, Bazarr and the
app wait for it with `service_healthy` + `restart: true`) · `jellyfin` (`/dev/dri/renderD128`, 2 GB tmpfs `/transcode`,
cache on NVMe) · `seerr` · `radarr`, `radarr-4k`, `sonarr`, `sonarr-4k`, `sportarr` · `prowlarr`, `flaresolverr` ·
`bazarr` · `recyclarr` (daily cron, round-6 `config/recyclarr.yml`) · `cleanuparr` · `maintainerr` · `evsiu-cinema`
(`ghcr.io/evsiu/evsiu-cinema`, the image CI publishes — digest-pinned by `app-update.sh`, or built locally;
`/mnt/remote` read-only, NVMe head files + 2 GB pinned tmpfs, PSI / cgroup / host-meminfo mounts, the TV packages at
`/apk`) · `fastchannels` (profile `fast`, FAST-channel M3U + XMLTV for Jellyfin Live TV) · `apk-fetch` (TV packages from
the GitHub Releases, SHA256SUMS-verified) · `watchdog` (→ ntfy) · `diun` (new image releases → ntfy) · `setup` (profile
`setup`, runs the CLI on the stack's network). Every service: pinned tag from `.env`, `mem_limit` + `mem_reservation`, healthcheck
(or the image's own), `restart: unless-stopped`, compressed rotated logs (local driver, 10 MB × 5).

HDHomeRun note: Docker bridge networking can't receive the tuner's UDP discovery broadcast, so it is added by IP
(`HDHOMERUN_URL`); give the tuner a DHCP reservation.

## Service versions

Every service runs the **newest stable release**. The versions live in one place, the `*_TAG` lines of
[.env.example](.env.example), and nowhere else (this README deliberately lists none, so it can't go stale):

- **Renovate** ([../renovate.json](../renovate.json)) opens a PR every Monday when a service has a new release
  (one PR for all minor/patch updates, one per major version). CI's "Pinned image tags exist" job checks every tag
  against its registry before the PR can merge.
- **Edison's NAS** follows the merged list with [truenas/svc-update.sh](truenas/svc-update.sh): nightly, one service at
  a time, only while nothing is playing, with a health check and automatic rollback.
- **Friends' installs** ([home/](home/)) get the list with each signed release: `updater.sh` moves every service to the
  release's versions together with the app, and rolls all of them back if the app doesn't come up healthy.

Held back on purpose (each says why next to its line in `.env.example`): Sonarr stays on 4 until 5 leaves beta; new
installs keep upstream AltMount v0.3.2 until evsiu's fixed AltMount build is published (upstream 0.4.0 corrupts
data); NzbDav is unmaintained. Major versions (e.g. Recyclarr 9) arrive as their own PR to review.

The setup CLI's contract tests check requests against each service's published API description (deploy/setup/specs).
Those files are labelled with the version that published them; the APIs the app uses are the same in newer releases,
and a breaking API change shows up as a failing contract test on the Renovate PR.

| Image | `.env.example` key |
|---|---|
| `qmcgaw/gluetun` | `GLUETUN_TAG` |
| `lscr.io/linuxserver/qbittorrent` | `QBITTORRENT_TAG` |
| `nzbdav/nzbdav` (`NZBDAV_IMAGE`) | `NZBDAV_TAG` (also on `ghcr.io/nzbdav-dev/nzbdav`) |
| `ghcr.io/javi11/altmount` (`ALTMOUNT_IMAGE`) | `ALTMOUNT_TAG` (newer releases: `ghcr.io/kipsilabs/altmount`) |
| `rclone/rclone` | `RCLONE_TAG` (only `deploy/compose.yml`) |
| `ghcr.io/evsiu/evsiu-cinema-rclone` (`EVSIU_RCLONE_IMAGE`) | `EVSIU_RCLONE_TAG` (our build of rclone, `deploy/rclone`) |
| `jellyfin/jellyfin` | `JELLYFIN_TAG` (Docker Hub tags are `12.4`, never `12.4.0`) |
| `ghcr.io/seerr-team/seerr` | `SEERR_TAG` |
| `lscr.io/linuxserver/radarr` / `sonarr` / `prowlarr` / `bazarr` | `RADARR_TAG` / `SONARR_TAG` / `PROWLARR_TAG` / `BAZARR_TAG` |
| `sportarr/sportarr` | `SPORTARR_TAG` (Docker Hub tags carry the build number) |
| `ghcr.io/flaresolverr/flaresolverr` | `FLARESOLVERR_TAG` |
| `ghcr.io/recyclarr/recyclarr` | `RECYCLARR_TAG` |
| `ghcr.io/cleanuparr/cleanuparr` | `CLEANUPARR_TAG` |
| `ghcr.io/maintainerr/maintainerr` | `MAINTAINERR_TAG` |
| `ghcr.io/kineticman/fastchannels` | `FASTCHANNELS_TAG` |
| `node` (setup CLI, apk-fetch) | `NODE_TAG` (Node 22 LTS, see "node:sqlite" below) |
| `docker` (watchdog) | `DOCKER_CLI_TAG` |
| `crazymax/diun` | `DIUN_TAG` |
| `ghcr.io/evsiu/evsiu-cinema` (`EVSIU_IMAGE`) | this repo's docker.yml (tags `main`, `latest`, `sha-<short>`, `<version>`), digest-pinned by `app-update.sh` |

### Usenet backend: NzbDav (unmaintained) or AltMount
`nzbdav-dev/nzbdav`'s README says *"This project is no longer maintained"* (last commit 2026-09-03) and points to forks
(`infinidysk/infinidysk` v1.6.2, `qooode/nzbdavex` v1.2.0) and similar projects (`javi11/altmount`, `sirrobot01/decypharr`).
v0.6.4 stays the default because RAM-CACHE.md's measurements are built on it and it has the fix for the 2026-03-17 auth
bypass (0.2.46–0.6.1). Keep it off the tunnel (it is: LAN/Tailscale only).

**AltMount is the tested alternative, one `.env` switch away** (`USENET_BACKEND=altmount` + profile `altmount`;
RUNBOOK §11). Why AltMount over a fork: actively maintained (commits through 2026-10-16), and it publishes an OpenAPI
3.0 document, so the CLI's AltMount step is validated against a **published** spec (`setup/specs/published/
altmount-openapi.yaml`, v0.3.2) rather than a reading of source. Checked against its v0.3.2 source (14ad0f52) for the
parts the stack depends on:
- **Sonarr/Radarr SABnzbd API**: `app.Use("/sabnzbd")` → the *arrs use urlBase `/sabnzbd` (they call `<urlBase>/api`);
  modes `addfile addurl queue history get_config version status pause resume switch`; `version` answers 4.5.0, so the
  *arrs take the SABnzbd ≥ 2 path (`get_config` → `misc.complete_dir`, which AltMount returns as an absolute path, so
  `fullstatus` — not implemented — is never needed). `retry` is not implemented (only used for manual retries of failed
  jobs). Auth: `apikey` = `api.key_override`, honoured **only at exactly 32 characters** (`internal/api/parsers.go`;
  its sample config says 33 — wrong), so seed generates 32 hex characters.
- **Sportarr**: download-client type 5 (`Sabnzbd`) instead of 9 (`NZBdav`), same urlBase/key.
- **rclone WebDAV**: `/webdav/` on port 8080 with `webdav.user`/`password` → rclone mounts it at `/mnt/remote/altmount`;
  AltMount's own FUSE/rclone mount stays off (`mount_type: none`).
- **Symlink imports**: `import_strategy: SYMLINK`, `import_dir: /mnt/media/.altmount/completed` (on tank/media, same
  path in every container), targets under `mount_path: /mnt/remote/altmount` — the shape of NzbDav's completed-symlinks.
- **Setup**: seed writes `appdata/altmount/config.yaml` once (provider + password, WebDAV password, key_override, JWT
  secret via env); `setup apply` creates the admin (`/api/auth/register`, first user only, password ≥ 12), logs in (JWT
  cookie) and keeps `sabnzbd`, `import`, `mount_path`, `health`, `webdav`, `auth`, `arrs` and the provider in line with
  `PATCH /api/config/{section}` / `POST|PUT /api/providers`. Spec drift found: `POST /auth/register` is documented 201,
  the handler answers 200 (`RespondSuccess`) — the CLI accepts both.
- **Not verified here**: real streaming performance vs NzbDav (RAM-CACHE.md numbers are NzbDav's), the GHCR namespace
  for v0.3.2 after the repo moved (→ `check-tags.sh`; fallbacks in `.env.example`), AltMount's NzbDav importer.

### node:sqlite (the app's state file) — status and the Node pin
Read from nodejs/node's `doc/api/sqlite.md` at each line's newest tag (2026-10-17): **Node 22.23.3** — *Stability 1.1,
Active development*, no flag since 22.13 but every import prints an `ExperimentalWarning` (the Dockerfile hides it);
**Node 24.22.0** — *Stability 1.2, Release candidate* since v24.15.0 (still listed as an experimental module, so the
warning stays); Node 26 the same. Release schedule: 22 is maintenance LTS until 2027-04-30; 24 becomes maintenance
LTS on 2026-10-20 and is supported until 2028-04-30. The API the app uses (`DatabaseSync`, `prepare`, `exec`,
`VACUUM INTO`, `readOnly`) is the same on both. **Recommendation: build the app on `node:24.22.0-alpine`** (both
Dockerfile stages; the coordinator owns the Dockerfile) — the release-candidate line with two more years of support —
and keep `NODE_TAG=22.22.0-alpine` for the CLI until then (the CLI only touches node:sqlite in `ledger-restore`, loaded
lazily). The alternative if node:sqlite ever regresses: `better-sqlite3` (stable, synchronous like `DatabaseSync`,
prebuilt musl binaries, but a native addon to keep in step with the Node ABI). The restore path does not depend on the
choice: backups are plain SQLite files.

## evsiu-setup (the CLI)

```sh
./seed.sh                                 # once, before any compose command: generated secrets, rclone obscured pass, qBittorrent.conf
docker compose run --rm setup plan        # read-only diff (GETs + sign-ins); secrets shown as ‹secret›
docker compose run --rm setup apply       # service by service, re-planning until each one reports no diff
docker compose run --rm setup plan --only jellyfin,seerr --detailed-exitcode   # exit 2 = changes pending
docker compose run --rm setup monitors    # the Uptime Kuma monitor list for this stack (--json)
docker compose run --rm setup ledger-restore --list    # the nightly state backups, integrity-checked (ledger-restore.sh)
```
`apk-fetch` runs the same CLI (`fetch-apk --loop`) as its own service. `seed` also derives the rclone remote for the
selected backend (`USENET_DAV_URL`, `USENET_DAV_USER`, `USENET_DAV_PASS_OBSCURED`, `USENET_MOUNT`), writes AltMount's
first-run config when that backend is selected, creates the folders the unprivileged ops containers write to, and warns
when `COMPOSE_PROFILES` does not match `USENET_BACKEND` or when a `.env` line has `KEY=   # comment` (docker compose
reads that comment as the value — measured, Compose v5.5.1).
Order: NzbDav or AltMount (USENET_BACKEND) → qBittorrent → Jellyfin (wizard, admin, 4 API keys written to `.env`, encoding, 8 libraries, Live TV,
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
| `compose.yml` against the official **compose-spec JSON schema** (compose-spec/compose-spec@de284328, draft 2020-12) | **valid** (26 services, interpolated with `.env.example`) |
| **`docker compose config`** (Docker Compose v5.5.1, preinstalled in the sandbox — the GitHub release binary was not needed) for profiles `usenet-direct,fast` / `usenet-vpn` / `+setup` / `altmount,fast` | **ok** — 22 / 22 / 23 / 22 services resolved; plus a **filled + seeded `.env`** for both backends (`test/ops-compose.test.ts`: rclone remote, `/apk`, GHCR image, ops services, no unresolved `${…}`) |
| House rules (pinned tags, limits, healthchecks, log rotation, restart, networks, mount ordering) | **0 problems** |
| The raw `.env.example` through docker compose's own dotenv parser | **ok** — and found a real bug: Compose reads `KEY=   # comment` as the value `# comment` (10 existing lines; the one compose interpolates, `MULLVAD_USENET_WG_PRIVATE_KEY`, would have handed gluetun-usenet a comment as its WireGuard key — the CLI itself read them as empty). Comments moved above their keys; the validator now fails on any such line or any env value starting `# ` |
| **shellcheck** 0.11.0 (`-x -S style`, all severities) on 10 scripts | **clean**; `--dry-run` of host-tuning and create-lxc completes; lib.sh helpers proven idempotent (2nd run: 0 changes); watchdog, app-update and ledger-restore run for real against a stub `docker` |
| **actionlint** (all 5 workflows, with shellcheck) | **clean** |
| **Contract tests** (vitest, `npm test` in setup/) | **60 tests passed** (unit 17, end-to-end 10, validators 8, AltMount e2e + backend switch 9, fetch-apk 8, ledger/watchdog/wrappers 6, filled-env compose 2). 1 927 requests, **0 invalid**: 145 distinct operations validated against **published** OpenAPI documents (Jellyfin 12.2, Radarr, Sonarr, Prowlarr, Seerr v3.5.0, AltMount v0.3.2), 47 against schemas **derived from source**; fake responses also spec-valid |
| Idempotence | seed → plan → apply → **plan = no changes** (after the one Jellyfin restart for the plugin); a drift run (25 hand edits across all services) → plan shows them → apply → plan clean; the same for the AltMount backend, and NzbDav → AltMount switch (old clients deleted, plan clean) |
| Ledger restore | the app's own `StateDb.backup()` → rows deleted → `ledger-restore` → all 25 rows back, replaced file kept; refuses a truncated/non-SQLite backup and a live (non-empty WAL) database |
| fetch-apk | fake GitHub API with 302 → storage (token never sent there); checksum mismatch / unlisted asset / no SHA256SUMS / 401 / 404 → nothing installed, old file kept; healthcheck goes unhealthy after missed passes |
| No secret in output | every generated/stored secret checked absent from seed/plan/apply/`--json` output |
| Page cache vs tmpfs under a cgroup limit | measured (MEMORY.md): cache reclaimed, no OOM; anonymous and tmpfs → OOM kill |

### Calls with no published spec (validated against derived schemas only)
- **Sportarr**: `GET /api/system/status`, `GET/POST /api/rootfolder`, `GET/POST/PUT/DELETE /api/downloadclient[/{id}]`, `GET/POST/PUT /api/notification[/{id}]`
- **AltMount** (outside its published /api document): `GET /live`, `GET /sabnzbd/api`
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

## Notes for the app (round-7 BFF, round-8 additions)
Round 8: `ANDROID_APK_DIR=/apk` (kept current by apk-fetch: `evsiu-cinema-androidtv.apk` from `android-latest`,
`evsiu-cinema-androidtv-<version>.apk` from version tags; debug builds are not fetched; `.ipk`/`.wgt` sit next to them;
`.evsiu-releases.json` + `.fetch-status.json` are its manifest/status), `ANDROID_APK_PATH` / `ANDROID_APK_URL` passed
through (empty = unset), `STATE_BACKUP_KEEP=30`, `RCLONE_MOUNT_ROOT=${USENET_MOUNT}`, `LAN_CIDRS=${LAN_CIDRS}`,
image `${EVSIU_IMAGE}`. The rclone VFS metadata mount moved to `${CACHE}/rclone/vfsMeta/usenet` (remote renamed
`nzbdav:` → `usenet:`).
`compose.yml` passes the memory-controller inputs as `MEM_MEMINFO`, `MEM_HOST_MEMINFO`, `MEM_CGROUP_DIR`, `MEM_PSI`,
`MEM_FLOOR_GB`, and the head store as `HEADSTORE_DIR` (NVMe, page cache) / `HEADSTORE_PINNED_DIR` +
`HEADSTORE_PINNED_GB` (tmpfs) — MEMORY.md, last section. Rename in compose.yml if the BFF uses other names. Also corrected
versus `compose.example.yml`: `TRUSTED_PROXIES` = NPM on TrueNAS (<NAS_IP>/32), `LAN_CIDRS` = <LAN_SUBNET>,
`RCLONE_MOUNT_ROOT` = `/mnt/remote/nzbdav`, and rclone needs `--links --use-cookies` for NzbDav's symlinks.

## Developing the bundle
```sh
cd deploy/setup && npm ci && npm test       # build, typecheck, 60 tests, regenerate CONTRACTS.md
npm run validate:compose                    # schema + docker compose config + house rules
npm run shellcheck
npm run derive:specs                        # regenerate specs/derived/*.json (qBittorrent from the stored wiki page)
```
`setup/dist/` is committed: the NAS runs it with plain `node` (no npm install, no runtime dependencies).
