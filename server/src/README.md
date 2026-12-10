# server/src: the BFF

`index.ts` starts the server, and `app.ts` wires every route. Each file starts with a comment that says what it does. Code is grouped by area:

| Folder | What lives there |
|---|---|
| `pipeline/` | Getting a title onto the NAS and keeping it healthy: request, search, grab, import, verify, Ready gates, blocklist handling, healer, janitor, wanted list |
| `usenet/` | Talking to Usenet directly: NNTP client and prober, NZB / NZBZ readers, PAR2, yEnc |
| `arr/` | Radarr / Sonarr readers and webhooks (honest Preparing states, availability truth) |
| `ads/` | Live-channel ad breaks (SCTE-35, emsg, break detection and its audit log) and the owner's own ads (`library.ts`: imports from Settings, converted with ffmpeg; `adroutes.ts`) |
| `live/` | Live TV: free iptv-org channels, HLS relay and start-up, guide matching, stream ranking, thumbnails, Jellyfin Live TV and recordings, VPN egress |
| `playback/` | Starting and playing a file: head store, warming, memory controller, gapless audio-language switching (audiohls / fmp4), trailer previews, play latency |
| `images/` | Image proxy and cache, title logos, channel logo choice |
| `security/` | Request hardening, signed URLs, rate limits, sessions, admin 2FA |
| `voice/` | Alexa skill |
| `catalog/` | What the app shows: the LiveCatalog (Jellyfin + Seerr merged), collections and brand pages, search, findable / available rules, progress ledger, profiles, downloads, catalog audit |
| `upstream/` | Clients for Jellyfin, Seerr and Maintainerr |
| `sports/` | Sports data: ESPN, F1, odds, portraits and logos, weather and venues, free-source health; `sports/models` (prediction models), `sports/open` (open sports sources), `sports/sync` (nflverse), `sports/data` (venue data) |
| `routes/` | Route groups outside app.ts: `account.ts` (profiles, invites, settings, ledger export, 2FA, backups) and `status-notify.ts` (Preparing status, Notify me and Web Push, ratings, Leaving Soon, admin pipeline views) |

Files still at the top level are the core: `index.ts` / `env-first.ts` (start-up), `app.ts` (routes), `config.ts`, `envparse.ts`, `flags.ts`, `state.ts` (SQLite state), `speed.ts` (deadlines, circuit breakers, caches), `buildinfo.ts`, `errors.ts`, `webpush.ts`.
