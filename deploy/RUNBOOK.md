# Runbook: from bare Proxmox to "press Play"

Phases in order. Each has Edison's **hands-on** time (typing, clicking, reading output) and the **wall-clock** time
(including waits), the exact commands, how to verify it worked, and how to roll it back. Nothing here was run on the NAS
from the sandbox that wrote it — the scripts were dry-run, shellchecked and contract-tested (deploy/README.md).
Where the TrueNAS web shell is mentioned: it corrupts pastes over ~5 KB, so copy files with `scp`/Filebrowser instead.

Addresses in angle brackets (`<NAS_IP>`, `<LXC_IP>`, `<PROXMOX_IP>`, `<LAN_SUBNET>`, `<router IP>`) are this home network's
real values. They are kept out of git: see `local/network.env` in your checkout (untracked; copy `local.example/network.env`)
and `/mnt/apps/appdata/evsiu-cinema/app.env` on the NAS. The scripts read them from there.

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
| 8 | NPM (HTTPS for the LAN name), AdGuard, Cloudflare Access, Tailscale split DNS | 35 min | 45 min |
| 9 | Verification (iGPU, test title, request → play) | 20 min | 30 min |
| 10 | Devices: S95, Vizio, Shield | 30 min | 40 min |
| 11 | Operations: alerts, image updates, ledger backups, TV-app downloads | 25 min | 30 min |
| | **Total** | **≈ 3 h 30 min** | **≈ 5 h** |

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
2. **NFS shares** (Shares → NFS → Add): path `/mnt/tank/media`, **Hosts: `<PROXMOX_IP>`** (the Proxmox host is the only
   client — the LXC never mounts NFS itself), *Mapall User* `apps`, *Mapall Group* `apps`. Same for `/mnt/tank/backups`.
   Keep the existing `<LAN_SUBNET>` limit on other shares. NFSv4 on.
3. **RAM 15 → 20 GiB** (the VM must be stopped; its RAM is pinned by the SATA passthrough):
   ```sh
   qm shutdown 100 && qm wait 100
   qm set 100 --memory 20480 --balloon 0
   qm set 100 --startup order=1,up=120            # TrueNAS first; the media CT waits for its NFS anyway
   qm start 100
   ```
Verify (Proxmox host): `showmount -e <NAS_IP>` lists both exports; `qm config 100 | grep -E 'memory|balloon'`.
Rollback: `qm set 100 --memory 15360`; delete the two shares.

## 3. Create the media LXC — 5 min hands-on, 15 min wall clock
```sh
cd /root/evsiu-cinema/deploy/proxmox
./create-lxc.sh --truenas <NAS_IP> --dry-run
./create-lxc.sh --truenas <NAS_IP> --bundle /root/evsiu-cinema   # CT 120 "media": 56 GiB limit / 52 high, cache zvol, NFS, iGPU, Docker
```
It prints the CT's render gid. Verify:
```sh
pct exec 120 -- stat -c '%n %G' /dev/dri/renderD128 /dev/net/tun /dev/fuse
pct exec 120 -- df -h /srv/appdata /srv/cache /mnt/media /mnt/backups
pct exec 120 -- docker info --format '{{.Driver}} {{.LoggingDriver}}'      # overlay2 local
pct exec 120 -- findmnt -no PROPAGATION /mnt/remote                       # shared
cat /sys/fs/cgroup/lxc/120/memory.max /sys/fs/cgroup/lxc/120/memory.high
./create-lxc.sh --truenas <NAS_IP>                # second run: "0 change(s)"
```
Reserve the CT's MAC → <LXC_IP> on the Nighthawk (Advanced → Setup → LAN Setup → Address Reservation).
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
# the app image CI publishes is private: log in to GHCR once with a classic PAT that has ONLY read:packages
# (GitHub → Settings → Developer settings → Tokens (classic); GHCR does not accept fine-grained tokens). Put the same
# user/token into .env as GHCR_USER / GHCR_TOKEN for Diun (phase 11).
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
docker compose pull                      # ≈ 6 GB incl. ghcr.io/evsiu/evsiu-cinema:main: 4–6 min at 223 Mbps
./app-update.sh pull                     # pins the app's digest in .env (EVSIU_IMAGE=…@sha256:…) — rollback = one command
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
No GHCR access yet? `EVSIU_IMAGE=evsiu-cinema:local` in `.env` and `docker compose build evsiu-cinema` (≈ 3 min) builds
this checkout instead.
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
  *Sync App Indexers* → they appear in all five apps. `evsiu-setup apply` then sets Minimum Seeders 3 on every torrent
  indexer (it never lowers a higher value you set).
- **Servarr logins** (Radarr ×2, Sonarr ×2, Prowlarr, Sportarr): open each once from the LAN and create the Forms login.
- **Sportarr**: nothing to follow by hand for replays: a finished game's **Watch replay** adds its league to Sportarr with nothing
  monitored and fetches only that game (server/src/sports/replay.ts). It needs the AltMount download client with a `sports` category,
  the Jellyfin connection, Media Management → rename events on, the Kodi metadata (NFO) on, and Jellyfin's Sports library with no
  online metadata fetchers (otherwise "Formula 1" becomes "Drive to Survive"). Follow leagues in Sportarr only to record every game.
- **FastChannels** (`http://<LXC_IP>:5523/admin/`): set the server URL, enable sources, build a feed; put the M3U
  and XMLTV URLs into `.env` (`FAST_M3U_URL`, `XMLTV_URL`) and re-run `setup apply`.
- **Bazarr**: OpenSubtitles.com credentials into `.env`, re-run `setup apply` (or leave the two that need no account: Gestdown and YIFY).
- **Cleanuparr / Seerr / NzbDav / Maintainerr**: nothing (CLI-configured); change the generated admin passwords if
  you prefer your own (then update `.env`).

## 8. NPM, AdGuard, Cloudflare Access, Tailscale — 35 min hands-on
Goal: **one name, `https://media.evsiu.com`, that takes the fast LAN path at home and over Tailscale**, and only
falls back to the Cloudflare tunnel (browse/request, no video — ACCESS.md) when Tailscale is off. HTTPS matters: the
PWA install and the service worker only work in a secure context, and `http://<LXC_IP>:8095` is not one.

**8.1 A real certificate for the LAN name (NPM, DNS-01).** Cloudflare dashboard → My Profile → API Tokens → Create
token → template *Edit zone DNS* → Zone Resources: *Include · Specific zone · evsiu.com* → create, copy. NPM (TrueNAS)
→ SSL Certificates → Add SSL Certificate → Let's Encrypt → Domain names `evsiu.com` and `*.evsiu.com` → **Use a DNS
Challenge** → DNS provider *Cloudflare* → credentials `dns_cloudflare_api_token = <token>` → Save. No port has to be
open: the challenge is a TXT record, and NPM renews it by itself.

**8.2 Proxy hosts** (NPM → Hosts → Proxy Hosts) → `http://<LXC_IP>:<port>`, each with that certificate, *Force
SSL*, *HTTP/2*, *Websockets support*: `media.evsiu.com` → 8095 (plus the `/api/stream/` no-buffering block from [docs/deploy-standalone.md](../docs/deploy-standalone.md) under
*Advanced*), `jellyfin.evsiu.com` → 8096, `requests.evsiu.com` → 5055.

**8.3 AdGuard Home** (TrueNAS) → Filters → DNS rewrites: `media.evsiu.com`, `jellyfin.evsiu.com`,
`requests.evsiu.com` → `<NAS_IP>` (NPM). The Nighthawk hands out AdGuard as the LAN's DNS server (DHCP → DNS).

**8.4 Cloudflare**: tunnel routes go to NPM only (hard-won lesson: a route that bypasses NPM breaks the name); an
Access application per hostname (email one-time PIN). The app refuses video that arrives through the tunnel
(`TUNNEL_STREAMING=block`).

**8.5 Tailscale: subnet router + split DNS** (this is what makes the same name take the LAN path away from home).
1. Subnet router for the home LAN, on an always-on box — preferably **the TrueNAS host itself** (the TrueNAS Tailscale
   app, or the node that already has 100.76.102.67), else the Proxmox host
   (`curl -fsSL https://tailscale.com/install.sh | sh`):
   `tailscale set --advertise-routes=<LAN_SUBNET>` → admin console → Machines → that machine → *Edit route
   settings* → approve `<LAN_SUBNET>`. Phones, Fire TV, Android TV and Apple TV accept subnet routes automatically
   (Linux clients need `--accept-routes`).
2. **Split DNS**: admin console → **DNS** → Nameservers → *Add nameserver* → *Custom* → `<NAS_IP>` (AdGuard) →
   turn on **Restrict to domain** → `evsiu.com` → Save. Now a tailnet device asks AdGuard (over the subnet route) for
   every `*.evsiu.com` name, gets the NPM LAN address, and talks to NPM through WireGuard — same certificate, same
   URL, video allowed. Other names keep resolving normally (MagicDNS can stay on).
3. **Who the app sees** (it caps remote streams, so it must know a Tailscale client is not on the sofa). Tailscale
   clients have `100.64.0.0/10` addresses; the app counts those as remote. But a subnet router **source-NATs** by
   default, so NPM may see the router's LAN IP instead. Check once: phone on cellular + Tailscale → open the app →
   NPM → the proxy host's access log (`/data/logs/proxy-host-*_access.log` on the NPM app) shows the client address.
   - `100.x.y.z` → nothing to do (typical when the subnet router runs on the same host as NPM).
   - `<router IP>` (the router's IP) → either list the LAN *without* that address in `.env` and recreate the app, e.g.
     for a router at .89: `LAN_CIDRS=<LAN>.0/26,<LAN>.64/28,<LAN>.80/29,<LAN>.88/32,<LAN>.90/31,<LAN>.92/30,<LAN>.96/27,<LAN>.128/25`
     → `docker compose up -d evsiu-cinema`; or (Linux subnet router only) `tailscale set --snat-subnet-routes=false`
     plus a static route `100.64.0.0/10 → <router IP>` on the Nighthawk (Advanced → Advanced Setup → Static Routes —
     **V**, verify the menu on your firmware) so replies find their way back.

**8.6 The second house (TVs without a Tailscale client).** Best: a Fire TV / Shield / Apple TV with Tailscale on
each TV that matters (ACCESS.md) — nothing else to run. For the Samsung/LG apps themselves, add a **site-to-site
subnet router** at the second house (Tailscale's "site-to-site networking" recipe): a small always-on Linux box there
(Raspberry Pi 5, N100 mini PC, or a GL.iNet travel router with Tailscale built in) with
`tailscale set --advertise-routes=<second-house LAN> --accept-routes --snat-subnet-routes=false` and IP forwarding on;
approve its route; on the second house's router a static route `<LAN_SUBNET> → <that box>`; at home the Linux subnet
router also needs `--snat-subnet-routes=false` and the Nighthawk the reverse route (`<second-house LAN> → <router IP>`).
DNS for those TVs: point the second house router's DNS at `<NAS_IP>` (reachable now) or give the TVs that DNS
server manually. **The two LANs must not overlap** — if the second house's router also uses `<LAN_SUBNET>`,
renumber the second-house LAN first (e.g. `<another private /24>`). These second-house clients arrive as their own LAN addresses:
leave them out of `LAN_CIDRS` so the remote cap (about 8 Mbps per stream, the home upload) applies.

Verify:
```sh
curl -s https://media.evsiu.com/api/config                      # from the LAN: "mode":"live","via":"lan"
# phone on cellular, Tailscale on:   https://media.evsiu.com   → plays video; Safari shows the padlock
# phone on cellular, Tailscale off:  the Cloudflare Access login, then "browse and request only"
dig +short media.evsiu.com @<NAS_IP>                        # <NAS_IP>
```
Rollback: delete the nameserver in Tailscale → DNS; un-approve the route; the tunnel path is unaffected.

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
  printf '%-22s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "http://<LXC_IP>:$p"; done      # all 200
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

## 11. Operations — 25 min hands-on
**Alerts on the phone (ntfy).** Install the ntfy app (iOS/Android) → subscribe to a long random topic on `ntfy.sh`
(`evsiu-` + 32 random characters; anyone who knows the topic can read it) or to your own ntfy server (then also
`NTFY_URL` and an access token `NTFY_TOKEN`). Put it in `.env` as `NTFY_TOPIC` → `docker compose up -d watchdog diun`.
Test: `docker compose exec watchdog sh -c 'wget -qO- --post-data "test from evsiu" "$NTFY_URL/$NTFY_TOPIC"'` (or just
`docker compose stop rclone` for two minutes: an "unhealthy" alert for every mount consumer, then "resolved").
- **watchdog** (`watchdog/watchdog.sh`): every minute — any container Docker reports *unhealthy* or *restarting*
  (rclone, NzbDav/AltMount, Jellyfin, … every service has a healthcheck), any of appdata / NVMe cache / tank/media /
  tank/backups above `DISK_ALERT_PCT` (90 %), and the newest nightly ledger backup older than `BACKUP_MAX_AGE_H`
  (26 h). One alert when it breaks, a reminder every 6 h while it stays broken, one "resolved".
- **Diun**: a new release of any image this stack runs → a low-priority ntfy message. It never updates anything:
  bump the tag in `.env`, `./check-tags.sh`, `docker compose up -d <svc>`. `GHCR_USER`/`GHCR_TOKEN` let it watch the
  private app image. (What's Up Docker can do the same with a UI; Diun was picked for its single env-only container.)

**Uptime Kuma** (already on TrueNAS): it has no REST API for creating monitors (only its Socket.IO UI protocol),
so `docker compose run --rm setup monitors` prints the exact list — HTTP checks for every service, a keyword check of
`https://media.evsiu.com/api/config` through NPM (catches an expired certificate), a DNS check of AdGuard, and two
**Push** monitors. Settings → Notifications → Setup Notification → *Ntfy* (same topic) → apply to all. Copy the two
push URLs into `.env` (`KUMA_PUSH_WATCHDOG`, `KUMA_PUSH_BACKUP`) → `docker compose up -d watchdog`. Kuma then also
alerts when the whole media LXC is gone (the watchdog heartbeat stops) — the case the watchdog cannot report itself.

**Updating the app** (CI pushes `ghcr.io/evsiu/evsiu-cinema:main` on every main commit; the Actions run summary shows
the digest):
```sh
./app-update.sh status          # what .env pins, what runs
./app-update.sh pull            # pull :main (or: ./app-update.sh pull ghcr.io/evsiu/evsiu-cinema:1.4), pin the digest,
                                # recreate, wait for healthy — rolls itself back if the new one is not healthy
./app-update.sh rollback        # back to the previous pin (history in .evsiu-image-history)
```
Other services: Diun tells you; change the tag in `.env`, `./check-tags.sh`, `docker compose up -d <svc>`; rollback =
the previous tag.

**Ledger backups and restore.** The app copies its state file (progress ledger, profiles, invites, audit, 2FA) every
night at 03:30 with SQLite `VACUUM INTO` to `tank/backups/evsiu-cinema/evsiu-state-<UTC time>.db` and keeps 30
(`STATE_BACKUP_KEEP`). Restore (tested end to end in `setup/test/ops-scripts.test.ts`):
```sh
./ledger-restore.sh --list      # every backup, integrity-checked, with its row counts
./ledger-restore.sh             # newest: verify → stop app → install (current file kept as *.before-restore-*) → start → healthy
./ledger-restore.sh evsiu-state-20261016-033000.db   # a specific night
```
Progress that also lives in Jellyfin (played state, resume points written back) comes back from Jellyfin by itself.
On a rebuilt box, also restore `/srv/appdata/evsiu-cinema/cache/.url-secret` (the install secret) or the admin's 2FA
must be enrolled again — the backup holds the 2FA secrets only encrypted with it.

**TV apps from GitHub Releases (apk-fetch).** CI publishes a rolling prerelease on every main push —
`android-latest` (Android TV / Fire TV APK) and `tv-latest` (Samsung `.wgt`, LG `.ipk`) — each with `SHA256SUMS-*`;
version tags get versioned releases. The `apk-fetch` service downloads them every 6 h into
`/srv/appdata/evsiu-cinema/apk`, installs only files whose SHA-256 matches, and the app serves the newest APK at
`/get/firetv` and `/get/android`. Token: GitHub → Settings → Developer settings → Fine-grained tokens → Generate →
Resource owner *evsiu* → *Only select repositories*: `evsiu-cinema` → Repository permissions → **Contents: Read-only**
(Metadata: read-only is added automatically) → expiry ≤ 1 year → into `.env` as `GITHUB_RELEASE_TOKEN` →
`docker compose up -d apk-fetch`. Check: `docker compose logs apk-fetch` ("SHA256 verified"), then
`curl -sI http://<LXC_IP>:8095/get/firetv` → `302` to `/get/evsiu-cinema-androidtv.apk`. Token expired → the
container turns unhealthy → the watchdog tells you.

**Usenet backend: NzbDav ↔ AltMount** ([docs/playback.md](../docs/playback.md)). In `.env`: `USENET_BACKEND=altmount` and
`altmount` instead of `usenet-direct` in `COMPOSE_PROFILES` → `./seed.sh` (re-points rclone, writes AltMount's
first-run config) → `docker compose up -d --remove-orphans` → `docker compose run --rm setup apply` (creates the
AltMount admin, replaces the *NzbDav* download client with *AltMount* in Radarr ×2, Sonarr ×2 and Sportarr) →
`docker compose run --rm setup plan --detailed-exitcode` exits 0. Titles imported through NzbDav are symlinks into
`/mnt/remote/nzbdav`: AltMount has an NzbDav importer (`POST /api/import/nzbdav` + `migrate-symlinks`, in its
web UI's import section — **V**, not exercised here), or let Maintainerr rotate them out and re-request what you still
want. Back: the same three edits in reverse.

---

## Usenet cutover on TrueNAS (the default path since round 17)

Usenet streams from articles on demand: nothing is downloaded to disk. Torrents are kept only as a fallback until a Usenet title has played.

1. Buy a primary provider and a backup on a **different backbone** (see the guide for plans and prices).
2. TrueNAS shell, as root: `bash /mnt/tank/backups/incoming/evsiu-install-r9.sh` (app update), then
   `bash /mnt/tank/backups/incoming/evsiu-ondemand-install-r1.sh --usenet` (asks for the provider host, port, user, password, connections; the
   password is read hidden and checked against the provider before anything is configured).
3. Put your indexer API keys in the root-only file `/mnt/apps/appdata/evsiu-cinema/indexers.env` (`NZBGEEK_KEY=...`, one per line), then
   `bash /mnt/tank/backups/incoming/evsiu-usenet-indexers.sh` (dry run) and again with `--apply`. Prowlarr tests every indexer before keeping it
   and syncs the survivors to Sonarr, Radarr and Sportarr.
4. Request one title, then `bash /mnt/tank/backups/incoming/evsiu-diagnose.sh "<title>"`. Play it.
5. Only then: `bash /mnt/tank/backups/incoming/evsiu-retire-torrents.sh` (dry run) and `--apply`. It refuses to run unless a Usenet client and
   indexer are enabled. Nothing is deleted; `--undo` turns torrents back on.

## Clean slate (empty the library, keep the artwork)

`bash /mnt/tank/backups/incoming/evsiu-clean-slate.sh` is a **dry run**: counts, sizes and the biggest titles in Radarr, Sonarr and Seerr, nothing
changed. `... --apply` asks you to type `DELETE ALL`, then empties the download queues (and the client), removes every movie and show **with its
files** (no import exclusion, so any title can be requested again), and removes Seerr's records of them. Posters, backdrops, logos, profiles and
settings stay. A list of what went is written to `/mnt/apps/appdata/evsiu-cinema/clean-slate-<time>.json`. Afterwards run Jellyfin → Dashboard →
Libraries → Scan All Libraries.

## "Can't play this right now" on a phone

The message now ends with the reason (the player asks the stream once after giving up). If it says the NAS refused the video, the phone reached the
app through Cloudflare: open `https://media.evsiu.com/api/config` on that phone, `"via":"lan"` is right, `"via":"tunnel"` means its DNS isn't the
NAS (§8.5). If it says Jellyfin couldn't produce the video, read Jellyfin's log for the transcode (`docker logs --since 15m <jellyfin container>`).

## Faster play starts and jumps (Jellyfin ffmpeg wrapper)

Jellyfin reads a stream-copy HLS play (every browser, phone and Safari on an MKV) at 10x real time from the first second, and probes
Blu-ray files for 200 s. `deploy/truenas/jellyfin-ffmpeg/ffmpeg` lets the first 30 s read at full speed and probes 5 s when subtitles
are left out, and after a jump it ends a piece at every keyframe, as Jellyfin's own list does (without it, later jumps in a browser landed up to
9 s wrong; `EVSIU_FF_CUTS=0` turns that part off). Everything else passes through. Measured on the NAS (10 Dec 2026, real Jellyfin commands): first segment 0.9 -> 0.12 s
(Wonka remux), 2.1 -> 0.35 s (Coco, DTS converted), 2.35 -> 2.15 s (4K tone-map); every segment decoded cleanly.

    sudo MODE=dry   bash deploy/truenas/jellyfin-ffmpeg-install.sh   # show the change
    sudo MODE=apply bash deploy/truenas/jellyfin-ffmpeg-install.sh   # install + restart Jellyfin (refuses while anyone plays)
    sudo MODE=undo  bash deploy/truenas/jellyfin-ffmpeg-install.sh   # back to Jellyfin's own ffmpeg
    # a changed wrapper only needs the file replaced (new plays use it, no restart); keep the old one beside it
    touch /mnt/apps/appdata/jellyfin/evsiu-ffmpeg/off                 # instant pass-through, no restart (rm to re-enable)

## Rollback / recovery quick reference
| Situation | Do |
|---|---|
| A container is unhealthy | `docker compose logs --tail 100 <svc>`; `docker compose up -d <svc>` |
| `Transport endpoint is not connected` on /mnt/remote | `docker compose restart rclone` (it lazily unmounts first); consumers recover via rslave |
| Wrong settings after hand edits | `docker compose run --rm setup plan` shows the drift, `apply` puts it back |
| Bad app update | `./app-update.sh rollback` |
| Bad image update (other services) | set the previous tag in `.env`, `docker compose up -d <svc>` |
| Progress / profiles lost or damaged | `./ledger-restore.sh --list`, then `./ledger-restore.sh [file]` |
| No video away from home | Tailscale on? `dig +short media.evsiu.com` on the device's network must be `<NAS_IP>` (§8.5) |
| `/get/firetv` says "no APK published" | `docker compose logs apk-fetch` — token missing/expired, or CI has not published `android-latest` yet |
| CT won't start (hook waits for NFS) | TrueNAS VM up? `showmount -e <NAS_IP>`; `EVSIU_NFS_TIMEOUT` default 600 s |
| Memory pressure | MEMORY.md "What happens in each pressure scenario"; `cat /sys/fs/cgroup/lxc/120/memory.{current,high,pressure}` |
| Back out of the LXC entirely | `pct stop 120`; the old TrueNAS containers are untouched until you remove them |
