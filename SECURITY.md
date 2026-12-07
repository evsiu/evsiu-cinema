# Security and traffic paths

Who talks to what, over which path, and how the app protects itself. Short version: **viewers never go through
Mullvad**; at home they use the LAN, away from home Tailscale; the Cloudflare Tunnel carries only the app UI and Seerr
behind Cloudflare Access; Mullvad (Gluetun) is for BitTorrent; Usenet is TLS to the provider.

## Traffic matrix

| Traffic | Path | Encryption | Who can see what |
|---|---|---|---|
| Viewer at home → app + video | LAN: split-horizon DNS `media.evsiu.com` → NPM (LAN IP) → evsiu-cinema → Jellyfin | TLS at NPM (DNS-01 cert) | nothing leaves the house |
| Viewer away → app + video | **Tailscale** (WireGuard) to the home subnet router → NPM → evsiu-cinema; Tailscale split DNS sends `*.evsiu.com` lookups to the home AdGuard, so the same name resolves to NPM's LAN address (deploy/RUNBOOK.md §8.5) | WireGuard end to end, then TLS at NPM | T-Mobile and the viewer's network see WireGuard packets only |
| Browser away without Tailscale → app UI, Seerr | Cloudflare Tunnel → NPM → evsiu-cinema, **behind Cloudflare Access** | TLS to Cloudflare, tunnel to cloudflared | Cloudflare terminates TLS. Video is **blocked** on this path (`TUNNEL_STREAMING=block`): Cloudflare's terms and the 18 Mbps upload |
| evsiu-cinema → Jellyfin, Seerr, Radarr, Sonarr | Docker network `proxy` | plain HTTP inside the host | API keys live only in the BFF's environment, never in the browser |
| NzbDav or AltMount (`USENET_BACKEND`) → Usenet provider | direct, NNTPS port 563 (or 443) | **TLS** to the provider | ISP: "encrypted traffic to a Usenet host". Provider: your IP + what you fetch |
| NzbDav → Usenet provider (optional) | through **Gluetun** (Mullvad WireGuard) — compose variant below | WireGuard + TLS | Provider sees a Mullvad IP. Costs some throughput and ~10–30 ms RTT |
| Prowlarr → indexers (optional) | through Gluetun | WireGuard + HTTPS | indexer sees a Mullvad IP |
| qBittorrent → peers | **Gluetun** only (Mullvad WireGuard, kill switch on tun0) | WireGuard | peers see a Mullvad IP; if the tunnel drops, traffic stops |
| Live TV tuner → Jellyfin | LAN (HDHomeRun HTTP) | none needed (LAN) | — |
| apk-fetch → GitHub Releases | HTTPS to api.github.com; assets via the 302 to GitHub's storage host **without** the token | TLS | GitHub: a fine-grained, read-only token (this repo, Contents: read). Every file is checked against the release's SHA256SUMS before the app can serve it |
| watchdog, Diun → ntfy; Uptime Kuma pushes | HTTPS to ntfy.sh (or your server); LAN to Uptime Kuma | TLS | ntfy sees container names, disk percentages, "backup stale" — no secrets, no titles. On ntfy.sh the topic name is the password: make it long and random |
| Diun → registries | HTTPS (Docker Hub, GHCR, lscr.io) | TLS | registries see which images you run (they already do when you pull) |

Why not Mullvad for viewers: it adds a hop and a second encryption layer for nothing — Tailscale already encrypts
end to end, and the video never touches a third party. Why Mullvad for torrents: BitTorrent publishes your IP to every
peer. Usenet does not (it's a client-server download over TLS), so routing it through Gluetun is a preference, not a
requirement.

## What the app enforces

From round 3: signed, short-lived media URLs (no API keys in the browser), session expiry (`SESSION_IDLE_DAYS`), PIN
lockout (5 wrong PINs → 15 min, doubling), sign-in rate limit per IP, no video through the tunnel, sign-in through the
tunnel only behind Cloudflare Access (`REQUIRE_ACCESS_ON_TUNNEL`).

Round 5 adds:

### Admin two-factor (TOTP)

- Settings → Security → **Two-factor authentication**: scan the QR code (or type the key) into any authenticator
  app, confirm with a code. RFC 6238, SHA-1, 6 digits, 30 s; ±1 step of clock drift; each code works once (replay
  protection).
- Once enrolled — or always, with `REQUIRE_ADMIN_2FA=true` — every admin action (add / edit / delete profiles, invites,
  the audit log, the protected-titles list and sync, the head-store status, a manual backup) asks for a code; a verified session
  stays verified for 12 hours.
- The secret is sealed with AES-256-GCM using the server secret in `/cache` before it is written to the SQLite state.
  Back up `/cache/secret` together with the state database, or re-enrol after a restore.
- Code attempts are rate-limited per profile (5/min).

### Audit log

Settings → Security → **Activity log** (admin, 2FA). Recorded with time, profile, client IP and result:
`login` (success and failure), `profile.create`, `profile.update`, `profile.delete`, `profile.image.upload`,
`profile.image.remove`, `invite.create`, `invite.revoke`, `invite.redeem` (including refused codes), `2fa.enrol`,
`2fa.verify`, `2fa.disable`, `ledger.export`, `ledger.import`, `keep.sync`, `state.backup`, `state.backup.nightly`.
Stored in the state database (pruned after 400 days), included in the nightly backup.

### Rate limits (per profile, or per IP before sign-in)

| Class | Sustained | Burst | Applies to |
|---|---:|---:|---|
| `api` | 600/min | 120 | every authenticated API call |
| `play` | 30/min | 15 | starting a play |
| `request` | 6/min | 10 | Seerr requests + background pre-warm requests |
| `admin` | 60/min | 60 | profile / invite management |
| `invite` | 5/min | 10 | invite lookups and redemptions (per IP, unauthenticated) |
| `totp` | 5/min | 5 | 2FA code attempts |

Answers are `429` with `Retry-After`. Per-profile **limits** (Settings → Profiles → edit): screens at once (default 2),
bitrate away from home (default 8 Mbps — the upload is 18 Mbps for everyone), Seerr movie / season request quotas.

### Invites

One-time codes (12 characters, ~60 bits) stored only as SHA-256 hashes; expiry (1–7 days) and a maximum number of
uses; redemption is atomic (two people can't use the last slot at once); refused codes are audit-logged; lookups and
redemptions are rate-limited per IP and, through the tunnel, require Cloudflare Access like sign-in. A redeemed invite
creates a Jellyfin user with access to all libraries and Live TV (not admin, no deleting content; kids invites also
get the rating limit and no downloads or DVR management) and the matching Seerr user, with the default limits.

### The real client IP

The BFF believes `CF-Connecting-IP` / `X-Forwarded-For` / `X-Real-IP` **only** when the request comes from an address
in `TRUSTED_PROXIES` (NPM's Docker network). Everything else uses the socket address. Rate limits, the audit log and
"home vs away" (`LAN_CIDRS`, Tailscale `100.64.0.0/10`) all use that IP.

## NPM real_ip fix

Today every tunnel user reaches NPM from cloudflared's container IP, so NPM's logs, its access lists and anything
behind it see one address. Fix it in NPM, and make sure a LAN client can't forge the header.

1. Find cloudflared's address on the shared network: `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' cloudflared`
   (give it a fixed `ipv4_address` in compose so it doesn't change).
2. NPM reads `/data/nginx/custom/http_top.conf` into the `http {}` block. Create it in NPM's data volume:

   ```nginx
   # only cloudflared may tell us who the client is
   set_real_ip_from 172.18.0.10/32;     # cloudflared (fixed address on the proxy network)
   real_ip_header   CF-Connecting-IP;
   real_ip_recursive on;
   ```

3. And `/data/nginx/custom/server_proxy.conf` (included in every proxy host) so upstreams get the corrected address and
   a forged header from the LAN is overwritten:

   ```nginx
   proxy_set_header X-Real-IP        $remote_addr;
   proxy_set_header X-Forwarded-For  $remote_addr;
   proxy_set_header CF-Connecting-IP $remote_addr;
   ```

   After the realip module, `$remote_addr` is the visitor's IP for tunnel traffic and the real peer for LAN /
   Tailscale traffic (a LAN client's own `CF-Connecting-IP` is ignored because it doesn't come from cloudflared).
4. Restart NPM, then check: a request through the tunnel shows the visitor's IP in NPM's proxy-host log and in the
   app's activity log; a request from the LAN with a forged `CF-Connecting-IP: 1.2.3.4` header shows the LAN IP.
5. evsiu-cinema: `TRUSTED_PROXIES` = NPM's address (or the proxy network, e.g. `172.18.0.0/16`) so the BFF accepts the
   header from NPM only.

## Optional: NzbDav through Gluetun

Use a second Gluetun instance (a separate Mullvad device), so qBittorrent's kill switch and NzbDav's tunnel are
independent. Only NzbDav's outbound traffic changes; rclone, Jellyfin and the BFF still reach NzbDav over the Docker
network.

```yaml
services:
  gluetun-usenet:
    image: qmcgaw/gluetun:v3.40.0
    container_name: gluetun-usenet
    cap_add: [NET_ADMIN]
    devices: [/dev/net/tun:/dev/net/tun]
    environment:
      VPN_SERVICE_PROVIDER: mullvad
      VPN_TYPE: wireguard
      WIREGUARD_PRIVATE_KEY: ${MULLVAD_USENET_WG_KEY}
      WIREGUARD_ADDRESSES: ${MULLVAD_USENET_WG_ADDRESS}
      SERVER_CITIES: ${MULLVAD_CITY}            # the nearest city keeps the Usenet RTT low
      FIREWALL_OUTBOUND_SUBNETS: 172.16.0.0/12,192.168.1.0/24   # Docker networks + LAN stay reachable
      DOT: "off"                                # DNS through the tunnel as usual; avoids a second resolver hop
    networks: [proxy]
    restart: unless-stopped

  nzbdav:
    image: nzbdav/nzbdav:0.6.4                  # deploy/compose.yml ships this variant as the usenet-vpn profile
    network_mode: "service:gluetun-usenet"      # all of NzbDav's traffic leaves through Mullvad; no tunnel = no traffic
    volumes:
      - /mnt/nvme/appdata/nzbdav:/config
    depends_on: [gluetun-usenet]
    restart: unless-stopped

# NzbDav's WebDAV / UI are now reached at the Gluetun container: point rclone at http://gluetun-usenet:3000
# (NzbDav's port) and NPM's proxy host for the NzbDav UI at the same address.
```

Expect somewhat less throughput and a higher RTT to the provider; to see the effect on cold starts, raise `rttMs` in
`DEFAULT_USENET` (shared/sim/startpath.ts) by the extra latency and re-run `npm run sim`.

## Ops containers and tokens (round 8)

- **`GITHUB_RELEASE_TOKEN`** (apk-fetch): fine-grained PAT, resource owner `evsiu`, *only* the `evsiu-cinema`
  repository, **Contents: Read-only** (+ the automatic Metadata: read). It can read code and releases of that one repo,
  nothing else; expiry ≤ 1 year (the container turns unhealthy when it expires → watchdog alert). It is never logged
  and never sent to the storage host the asset API redirects to.
- **`GHCR_TOKEN`** (docker login, Diun): GHCR only takes *classic* PATs — scope **`read:packages` only**. Stored in
  `.env` (mode 600) and in `/root/.docker/config.json` of the LXC after `docker login`.
- **Docker socket** in `watchdog` and `diun` (`/var/run/docker.sock:ro`). `:ro` does not limit the API: whoever controls
  those containers controls Docker in the media LXC. Both run pinned upstream images, publish no ports, and the
  watchdog only calls `docker ps`. If you want a hard limit, put `tecnativa/docker-socket-proxy` (`CONTAINERS=1`, nothing
  else) in between and point `DOCKER_HOST` of both at it.
- **AltMount** (`USENET_BACKEND=altmount`): login required (admin created by `setup apply`, JWT secret from `.env`);
  the SABnzbd API key is `api.key_override` (32 random hex characters); WebDAV has its own user/password. Like NzbDav,
  keep its UI (host port 3000) off the tunnel.
- **Ledger backups** on tank/backups contain the progress ledger, profile metadata, invite hashes, the audit log and
  the **encrypted** 2FA secrets (AES-256-GCM, key derived from the install secret — `URL_SIGNING_SECRET` or
  `appdata/evsiu-cinema/cache/.url-secret` — which is not in the backup; restoring onto a rebuilt box without that file
  means the admin enrolls 2FA again).

## Security review 2026-10

Findings, fixes, the remote-access recommendation and what to configure on the NAS:
[docs/notes/SECURITY-REVIEW-2026-10.md](docs/notes/SECURITY-REVIEW-2026-10.md). New settings: `CF_ACCESS_TEAM_DOMAIN` +
`CF_ACCESS_AUD` (the tunnel gate verifies Cloudflare Access's signed JWT), `ALLOWED_HOSTS` (DNS-rebinding guard; IPs,
`PUBLIC_URL` and `*.ts.net` are always allowed), `EPISODE_GET_DAILY` (single-episode Gets per profile per day, default
20), `EPISODE_GET_4K=all`, `WATCH_TOGETHER_SCOPE=all`, `CSP` (`off` or a custom policy). Simulation:
`npx tsx scripts/securitysim.ts`.

## Outside this app (open items from the audit)

- TrueNAS and Proxmox web UIs: enable 2FA for every admin account; keep them off the tunnel (Tailscale only).
- Cloudflare Access policies: one per hostname, email OTP or an IdP, short session duration for admin tools.
- Keep Radarr / Sonarr / Prowlarr / NzbDav / qBittorrent UIs off the tunnel, or behind Access with their own
  authentication enabled.
