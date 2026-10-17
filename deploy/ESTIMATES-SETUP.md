# Setup time estimates

How long it takes Edison to get the stack running, from different starting points. **Hands-on** = time at the keyboard
(reading output included); **wall clock** adds waits (reboots, pulls, the TrueNAS VM restart). These are estimates
from the runbook's steps and the measured parts listed below, not from a timed run on the NAS (none was possible from the
sandbox). Phase numbers refer to RUNBOOK.md.

## Inputs used
| Quantity | Value | Source |
|---|---|---|
| Image downloads | ≈ 6 GB for 19 images (Jellyfin ~1.3 GB, FlareSolverr ~0.7, the *arr images ~0.2 each, NzbDav ~0.4, Node ~0.06) | image sizes as published for these lines (approximate) |
| Line | 223 Mbps median → ≈ 27 MB/s; evening p10 ≈ 22 Mbps | round-6 measurements (RAM-CACHE.md) |
| app image | ≈ 20 s to pull `ghcr.io/evsiu/evsiu-cinema` (part of `docker compose pull`); ≈ 3 min if built locally instead (`docker compose build evsiu-cinema`, npm ci + Vite build on 8 cores) | CI publishes the image (docker.yml); local build time scaled to the i5-1235U |
| `evsiu-setup apply` | ≈ 1 300 API calls end to end in the contract test, < 5 s against in-process fakes; on the NAS dominated by Jellyfin's library creation and Seerr's library sync: ≈ 1–2 min | `npm test` in deploy/setup |
| Recyclarr first sync | ≈ 1 min (4 instances, ~60 custom formats each) | Recyclarr behaviour; TRaSH ids in config/recyclarr.yml |
| Proxmox reboot | ≈ 3 min to web UI; TrueNAS VM boot ≈ 2 min | Edison's notes: wait 3 min undisturbed after a power cycle |

## Starting points

| Starting point | Phases | Hands-on | Wall clock | Notes |
|---|---|---:|---:|---|
| **A. Fresh** — accounts exist (Usenet, indexer, Mullvad), nothing deployed | 1–10 | **≈ 2 h 50 min** | ≈ 4 h 15 min | the runbook as written |
| **A′. Fresh, no accounts yet** | 0–10 | ≈ 3 h 30 min | **1–3 days** | indexer sign-ups can need an invite or a wait; Mullvad and a Usenet provider are minutes |
| **B. Migrate the running TrueNAS containers** (gluetun, qbittorrent, radarr, sonarr, prowlarr, bazarr, jellyseerr, recyclarr, flaresolverr) | 1–10 + copy | ≈ 3 h 20 min | ≈ 4 h 45 min | +30 min: stop the old containers, copy `/mnt/tank/appdata/{radarr,sonarr,prowlarr,bazarr}` into `/srv/appdata/` before phase 5 (the CLI adopts existing clients/tags by name; Radarr's env API key overrides the old one, so re-run `setup apply` and update anything else that used the old key). Jellyfin: start fresh (library paths change) — watch state comes back from the evsiu ledger |
| **C. Rebuild after losing the LXC**, appdata backup (`vzdump 120`) available | restore + 5, 6, 9 | ≈ 30 min | ≈ 45 min | `pct restore 120 <dump>`; the cache zvol is disposable (recreated by `create-lxc.sh`) |
| **C′. Rebuild, no appdata backup**, `.env` kept | 3–9 | ≈ 1 h 45 min | ≈ 2 h 30 min | everything except devices; `seed` keeps existing secrets |
| **D. Host reinstall** (Proxmox lost; TrueNAS pool intact) | Proxmox install + 1–9 | ≈ 3 h | ≈ 4 h 30 min | re-import the TrueNAS VM config first (out of scope here) |
| **E. Re-run / drift check** | `setup plan`, `setup apply` | **≈ 5 min** | ≈ 5 min | idempotent: a clean plan prints "up to date" for all 14 steps |
| **F. Version bump** of one image | edit `.env`, `check-tags.sh`, `up -d <svc>`, `setup plan` | ≈ 10 min | ≈ 15 min | read the app's release notes first (Jellyfin major versions especially) |

## Per phase (starting point A)

| # | Phase | Hands-on | Wall clock | What dominates |
|---|---|---:|---:|---|
| 1 | Host tuning | 10 min | 20 min | the reboot |
| 2 | TrueNAS shares + RAM | 15 min | 25 min | VM shutdown/boot |
| 3 | `create-lxc.sh` | 5 min | 15 min | template download + Docker install inside the CT |
| 4 | `.env` | 15 min | 15 min | typing provider/VPN details |
| 5 | seed, tags, build, pull, up | 5 min | 15 min | pulls (≈ 5 min) + build (≈ 3 min) |
| 6 | Recyclarr + apply | 5 min | 10 min | reading the plan |
| 7 | Indexers, Servarr logins, leagues, FastChannels | 30 min | 40 min | FastChannels' first scrape (~5 min) |
| 8 | NPM, AdGuard, Access, Tailscale | 20 min | 25 min | |
| 9 | Verification | 20 min | 30 min | the first Usenet request |
| 10 | S95, Vizio, Shield | 30 min | 40 min | menus |

## Risks that change the estimate
- **A registry tag format differs** (v-prefix): `check-tags.sh` finds it in seconds; +2 min per tag.
- **iGPU in the CT shows no `EncSliceLP` entries**: firmware/GuC issue on the host → +15–30 min (check `dmesg`,
  `pve-firmware`, reboot).
- **NzbDav** is unmaintained: if v0.6.4 breaks against a provider or a newer Radarr, switching to a fork or AltMount is
  a half-day job (deploy/README.md).
- **Sonarr v4 vs v5**: the bundle pins the v4 line (linuxserver `main`); a move to v5 needs `setup plan` re-checked
  against the v5 spec (`specs/published/` would be refreshed).
