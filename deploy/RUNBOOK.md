# Runbook: from bare Proxmox to "press Play"

Phases in order. Each has Edison's **hands-on** time (typing, clicking, reading output) and the **wall-clock** time
(including waits), the exact commands, how to verify it worked, and how to roll it back. Nothing here was run on the NAS
from the sandbox that wrote it — the scripts were dry-run, shellchecked and contract-tested (deploy/README.md).
Where the TrueNAS web shell is mentioned: it corrupts pastes over ~5 KB, so copy files with `scp`/Filebrowser instead.

| # | Phase | Hands-on | Wall clock |
|---|---|---:|---:|
| 0 | Accounts and keys you need | 15 min (if accounts exist) | — |
| 1 | Proxmox host tuning + reboot | 10 min | 20 min |
| 2 | TrueNAS: NFS shares, dataset owner, VM RAM 20 GB | 15 min | 25 min |
| 3 | Create the media LXC | 5 min | 15 min |
| 4 | Bundle + `.env` | 15 min | 15 min |
| 5 | Seed, check tags, pull, start | 5 min | 15 min |
| 6 | Recyclarr + `evsiu-setup apply` | 5 min | 10 min |
| 7 | The few things only a person can do | 30 min | 40 min |
| 8 | NPM, AdGuard, Cloudflare Access, Tailscale | 20 min | 25 min |
| 9 | Verification (iGPU, test title, request → play) | 20 min | 30 min |
| 10 | Devices: S95, Vizio, Shield | 30 min | 40 min |
| | **Total** | **≈ 2 h 50 min** | **≈ 4 h 15 min** |

ESTIMATES-SETUP.md has the same for other starting points (migrating the existing TrueNAS containers, a rebuild from
backups, a re-run).

---

## 0. Accounts and keys — 15 min hands-on
Have these ready (they go into `.env`, nowhere else): Usenet provider host/user/password and its connection limit;
at least one Usenet indexer (API key goes into Prowlarr's UI in phase 7); a **Mullvad WireGuard key** for this device
(mullvad.net → Account → WireGuard keys → generate → note PrivateKey + Address; a second key only for the `usenet-vpn`
profile); optional: Schedules Direct account + lineup, OpenSubtitles.com account, HDHomeRun IP.

## 1. Proxmox host tuning — 10 min hands-on, 20 min wall clock
```sh
# on the Proxmox host (web UI → Shell), as root; copy the repo first (scp / git clone) to /root/evsiu-cinema
cd /root/evsiu-cinema/deploy/proxmox
./host-tuning.sh --dry-run          # read it: ARC 4 GiB, zram 8 GiB lz4, swappiness 10, KSM, i915 enable_guc=3, hoststats
./host-tuning.sh
reboot                              # once, for i915 + the initramfs; wait ~3 min, then re-open the web UI
```
Verify:
```sh
awk '$1=="c_max"{printf "ARC max %.1f GiB\n",$3/2^30}' /proc/spl/kstat/zfs/arcstats    # 4.0
swapon --show                                         # /dev/zram0 8G, prio 100
cat /sys/module/i915/parameters/enable_guc            # 3
dmesg | grep -iE 'i915.*(GuC|HuC)'                    # "GuC firmware i915/adlp_guc_70.bin version 70.x", "HuC authenticated"
vainfo --display drm --device /dev/dri/renderD128 | grep -E 'HEVCMain10|AV1Profile0|EncSliceLP'
./host-tuning.sh                                      # second run: "0 change(s)" = idempotent
```
Rollback: `rm /etc/modprobe.d/{zfs,i915}.conf /etc/sysctl.d/90-evsiu.conf /etc/default/zramswap`,
`systemctl disable --now evsiu-hoststats zramswap`, `update-initramfs -u -k all`, reboot.

## 2. TrueNAS — 15 min hands-on, 25 min wall clock
1. **Datasets**: `tank/media` (and `tank/backups`) owned by `apps:apps` (568) — Datasets → tank/media → Permissions →
   owner `apps`, group `apps`, apply recursively only if the dataset is new.
2. **NFS shares** (Shares → NFS → Add): path `/mnt/tank/media`, **Hosts: `192.168.12.89`** (the Proxmox host is the only
   client — the LXC never mounts NFS itself), *Mapall User* `apps`, *Mapall Group* `apps`. Same for `/mnt/tank/backups`.
   Keep the existing `192.168.12.0/24` limit on other shares. NFSv4 on.
3. **RAM 15 → 20 GiB** (the VM must be stopped; its RAM is pinned by the SATA passthrough):
   ```sh
   qm shutdown 100 && qm wait 100
   qm set 100 --memory 20480 --balloon 0
   qm set 100 --startup order=1,up=120            # TrueNAS first; the media CT waits for its NFS anyway
   qm start 100
   ```
Verify (Proxmox host): `showmount -e 192.168.12.90` lists both exports; `qm config 100 | grep -E 'memory|balloon'`.
Rollback: `qm set 100 --memory 15360`; delete the two shares.

## 3. Create the media LXC — 5 min hands-on, 15 min wall clock
```sh
cd /root/evsiu-cinema/deploy/proxmox
./create-lxc.sh --dry-run
./create-lxc.sh --bundle /root/evsiu-cinema     # CT 120 "media": 56 GiB limit / 52 high, cache zvol, NFS, iGPU, Docker
```
It prints the CT's render gid. Verify:
```sh
pct exec 120 -- stat -c '%n %G' /dev/dri/renderD128 /dev/net/tun /dev/fuse
pct exec 120 -- df -h /srv/appdata /srv/cache /mnt/media /mnt/backups
pct exec 120 -- docker info --format '{{.Driver}} {{.LoggingDriver}}'      # overlay2 local
pct exec 120 -- findmnt -no PROPAGATION /mnt/remote                       # shared
cat /sys/fs/cgroup/lxc/120/memory.max /sys/fs/cgroup/lxc/120/memory.high
./create-lxc.sh                                  # second run: "0 change(s)"
```
Reserve the CT's MAC → 192.168.12.91 on the Nighthawk (Advanced → Setup → LAN Setup → Address Reservation).
Rollback: `pct stop 120 && pct destroy 120 --purge`; `zfs destroy nvme-pool/evsiu-cache`; remove the three
`/mnt/evsiu` lines from `/etc/fstab` and the two `root:568:1` lines from `/etc/subuid` / `/etc/subgid`.

## 4. Bundle + `.env` — 15 min hands-on
```sh
pct enter 120
cd /opt/evsiu/deploy
cp .env.example .env && chmod 600 .env
nano .env       # RENDER_GID (from phase 3), USENET_*, MULLVAD_WG_*, JELLYFIN_ADMIN_USER; leave "generated" values empty
```
Verify: `grep -cE '^[A-Z_]+=$' .env` lists only the generated/optional keys.

## 5. Seed, check tags, pull, start — 5 min hands-on, 15 min wall clock
```sh
./check-tags.sh                          # every pinned tag exists (fix a "v" prefix in .env if one is MISSING)
./seed.sh                                # API keys, passwords, rclone obscured pass, qBittorrent.conf — printed: names only
                                         # (plain docker run: compose.yml refuses to interpolate until these exist)
docker compose build evsiu-cinema        # the app image (≈ 3 min)
docker compose pull                      # ≈ 6 GB: 4–6 min at 223 Mbps
docker compose up -d
docker compose ps                        # all "healthy" within ~2 min; jellyfin/arrs wait for rclone healthy
```
Verify:
```sh
docker compose exec rclone sh -c 'grep " /mnt/remote/nzbdav " /proc/mounts && ls /mnt/remote/nzbdav'  # .ids completed-symlinks content nzbs
docker exec gluetun wget -qO- https://am.i.mullvad.net/connected     # "You are connected to Mullvad"
docker exec qbittorrent curl -s ifconfig.me ; echo                     # a Mullvad IP, not T-Mobile's
docker compose stop gluetun; docker exec qbittorrent curl -m 5 -s ifconfig.me || echo "kill switch OK"; docker compose start gluetun
```
Rollback: `docker compose down` (data stays in `/srv/appdata`); to start over: `docker compose down && rm -rf /srv/appdata/*`.

## 6. Recyclarr + `evsiu-setup apply` — 5 min hands-on, 10 min wall clock
```sh
docker compose run --rm recyclarr sync                 # quality profiles + custom formats (round-6 config/recyclarr.yml)
docker compose run --rm setup plan                     # read the diff (secrets show as ‹secret›)
docker compose run --rm setup apply                    # every service, re-planned until it reports no diff
docker compose restart jellyfin                        # loads the Intro Skipper plugin
docker compose up -d evsiu-cinema                      # picks up JELLYFIN_API_KEY, SEERR_API_KEY, PREWARM_TAG_* from .env
docker compose run --rm setup plan --detailed-exitcode; echo "exit $?"   # 0 = nothing left to change
```
The "Notes" block lists the manual items of phase 7. Rollback per service: each app's own backup
(Settings → System → Backup in the *arrs; `/srv/appdata/<app>` snapshots via `vzdump 120`).

## 7. The few things only a person can do — 30 min hands-on
- **Prowlarr → Indexers**: add your Usenet indexer(s) (and trackers, if any); tag Cloudflare-protected ones `flaresolverr`.
  *Sync App Indexers* → they appear in all five apps.
- **Servarr logins** (Radarr ×2, Sonarr ×2, Prowlarr, Sportarr): open each once from the LAN and create the Forms login.
- **Sportarr**: Leagues → follow your teams/leagues.
- **FastChannels** (`http://192.168.12.91:5523/admin/`): set the server URL, enable sources, build a feed; put the M3U
  and XMLTV URLs into `.env` (`FAST_M3U_URL`, `XMLTV_URL`) and re-run `setup apply`.
- **Bazarr**: OpenSubtitles.com credentials into `.env`, re-run `setup apply` (or leave Podnapisi only).
- **Cleanuparr / Seerr / NzbDav / Maintainerr**: nothing (CLI-configured); change the generated admin passwords if
  you prefer your own (then update `.env`).

## 8. NPM, AdGuard, Cloudflare Access, Tailscale — 20 min hands-on
NPM (TrueNAS) proxy hosts → `http://192.168.12.91:<port>`: `cinema.evsiu.com` → 8095 (with README's
`/api/stream/` no-buffering block), `jellyfin.evsiu.com` → 8096, `requests.evsiu.com` → 5055. AdGuard → DNS rewrites
for the three names → NPM's LAN IP. Cloudflare: tunnel routes go to NPM only; an Access application per hostname.
Tailscale: the existing node (or `tailscale up --advertise-routes=192.168.12.0/24` on the host) — check
`tailscale netcheck` from a phone on cellular.
Verify: `curl -s https://cinema.evsiu.com/api/config` from the LAN → `"mode":"live","via":"lan"`.

## 9. Verification — 20 min hands-on
```sh
# iGPU inside Jellyfin (decode HEVC 10-bit + AV1, low-power encode):
docker exec jellyfin /usr/lib/jellyfin-ffmpeg/vainfo --display drm --device /dev/dri/renderD128 \
  | grep -E 'HEVCMain10 .*(VLD|EncSliceLP)|AV1Profile0 .*VLD|H264High .*EncSliceLP'
# a real transcode through QSV (10 s of a 4K HDR file → 1080p HEVC, tone-mapped):
docker exec jellyfin /usr/lib/jellyfin-ffmpeg/ffmpeg -hide_banner -init_hw_device vaapi=va:/dev/dri/renderD128 \
  -init_hw_device qsv=qs@va -hwaccel qsv -hwaccel_output_format qsv -t 10 -i "/mnt/media/<some 4K HDR file>" \
  -vf 'vpp_qsv=w=1920:h=1080:tonemap=1:format=nv12' -c:v hevc_qsv -low_power 1 -f null - 2>&1 | tail -3
# expect speed ≥ 3x; on the host meanwhile: intel_gpu_top   (Video/VideoEnhance busy, Render/3D low)
for p in 8096/health 5055/api/v1/status 7878/ping 7879/ping 8989/ping 8990/ping 9696/ping 1867/ping 6767/api/system/ping 11011/health 8095/healthz; do
  printf '%-22s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "http://192.168.12.91:$p"; done      # all 200
```
Known-good test title, no Usenet involved: put the Blender Foundation's *Big Buck Bunny* (CC-BY) 4K file into
`/mnt/media/keep/movies/Big Buck Bunny (2008) [tmdbid-10378]/` and play it from the app — this isolates the player,
Jellyfin and the iGPU from the download path. Then request any popular film from the app and time **request →
playable** (ESTIMATES: ~20–60 s on Usenet). On the TV the player's "Why?" panel
must say *Direct play · 2160p HEVC HDR10+ · E-AC-3 Atmos passthrough* for a Play-now title; Jellyfin's Dashboard →
Activity must show no video transcode for it. Send a Best-quality title to the Shield: the Vizio must show **Dolby
Atmos (TrueHD)**.

## 10. Devices — 30 min hands-on
SETTINGS.md §2, row by row: S95 picture + sound, Vizio, Shield display + audio, the Jellyfin/evsiu apps.

---

## Rollback / recovery quick reference
| Situation | Do |
|---|---|
| A container is unhealthy | `docker compose logs --tail 100 <svc>`; `docker compose up -d <svc>` |
| `Transport endpoint is not connected` on /mnt/remote | `docker compose restart rclone` (it lazily unmounts first); consumers recover via rslave |
| Wrong settings after hand edits | `docker compose run --rm setup plan` shows the drift, `apply` puts it back |
| Bad image update | set the previous tag in `.env`, `docker compose up -d <svc>` |
| CT won't start (hook waits for NFS) | TrueNAS VM up? `showmount -e 192.168.12.90`; `EVSIU_NFS_TIMEOUT` default 600 s |
| Memory pressure | MEMORY.md "What happens in each pressure scenario"; `cat /sys/fs/cgroup/lxc/120/memory.{current,high,pressure}` |
| Back out of the LXC entirely | `pct stop 120`; the old TrueNAS containers are untouched until you remove them |
