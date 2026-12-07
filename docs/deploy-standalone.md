# Deploying the app container on its own

Use this when Jellyfin, Seerr and a reverse proxy already run and you only want to add the evsiu Media container (`compose.example.yml`). For the full stack (26 services, one idempotent setup CLI) follow [deploy/RUNBOOK.md](../deploy/RUNBOOK.md) instead.

## Steps (Docker, behind Nginx Proxy Manager)

1. Build the image on the NAS (or in CI): `docker build -t evsiu-cinema:latest .` The image is a single Node 22 Alpine image
   (SPA + BFF, about 34 MB of production dependencies) that runs as a non-root user and includes a `/healthz` healthcheck.
2. Create an API key in Jellyfin (Dashboard → API Keys → "evsiu-cinema") and copy Seerr's API key into a `.env` file next to
   `compose.example.yml`:
   ```
   JELLYFIN_API_KEY=…
   SEERR_API_KEY=…
   ```
3. Merge `compose.example.yml` into the stack that shares a Docker network with NPM, Jellyfin and Seerr. Use service names, not
   IPs, so an ISP or router change needs no edits. PUID/PGID 568, and `<appdata>/evsiu-cinema/cache` holds artwork.
4. NPM: add a proxy host `media.example.com` → `http://evsiu-cinema:8080` with Websockets off, Block Common Exploits on and SSL
   on. In the **Advanced** tab, stop nginx from buffering video:
   ```nginx
   location /api/stream/ {
     proxy_pass http://evsiu-cinema:8080;
     proxy_buffering off;
     proxy_request_buffering off;
     proxy_read_timeout 3600s;
     proxy_set_header Range $http_range;
     proxy_set_header If-Range $http_if_range;
   }
   ```
5. Cloudflare Tunnel stays pointed at NPM (no direct tunnel route). Streaming large
   files through Cloudflare's free tunnel conflicts with its media terms, and it would push 4K over the home upload, so the
   BFF **refuses `/api/play` and the stream proxy for requests that came through the tunnel** (`cf-ray` /
   `cf-connecting-ip`), and the UI says so. At home use the LAN; away from home use Tailscale.
   If the tunnel route stays for browsing, put a **Cloudflare Access** application (one-time PIN or Google) in front of
   `media.example.com`: with `REQUIRE_ACCESS_ON_TUNNEL=true` the profile list and sign-in only answer tunnel requests that
   carry `Cf-Access-Authenticated-User-Email`.
6. **Split-horizon DNS** so `media.example.com` resolves to the LAN at home: in AdGuard Home → Filters → DNS rewrites, add
   `media.example.com → <NPM's LAN IP>`. NPM already holds a valid certificate for the name, so HTTPS works on the LAN with no
   warnings and no traffic leaves the house. (Without a rewrite, use `http://<nas>:8095` on the LAN.)
7. Mount the rclone/AltMount mount into the container **read-only** (`/mnt/remote`, `rslave` propagation; see
   `compose.example.yml`) and use the rclone flags under [Server-side pre-buffering](playback.md#server-side-pre-buffering-warming). The image includes `ffprobe`.
8. Smoke test: `curl https://media.example.com/api/config` should return `{"mode":"live","via":"lan"|"tunnel",…}`. Then sign in
   on the TV and check that Continue Watching matches Jellyfin.

**Security model.** The session id travels only in a header (`x-evsiu-session`), never in a URL; sessions expire after
`SESSION_IDLE_DAYS` idle and sign-out revokes everything derived from them. Media URLs carry an opaque, per-play stream
token bound to that item, user and play session (8 h sliding expiry) instead of the session; the Watch Together SSE uses a
short-lived token too. Sign-in is rate-limited per IP (10/min) and five wrong PINs or passwords lock that profile for 15 min, doubling on repeat.
Image URLs are HMAC-signed by the BFF (`sig=`), widths are whitelisted (96…2560), SVG is rasterised to WebP (never served
as SVG) with `nosniff` and a sandbox CSP, and the disk cache is capped with LRU eviction.

`MODE=mock` needs no upstream services: the same container serves the click-through demo.

---

[← Docs index](README.md) · [Project README](../README.md)
