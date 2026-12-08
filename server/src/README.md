# server/src: the BFF

`index.ts` starts the server, and `app.ts` wires every route. Each file starts with a comment that says what it does. Code is grouped by area:

| Folder | What lives there |
|---|---|
| `pipeline/` | Getting a title onto the NAS and keeping it healthy: request, search, grab, import, verify, Ready gates, blocklist handling, healer, janitor, wanted list |
| `usenet/` | Talking to Usenet directly: NNTP client and prober, NZB / NZBZ readers, PAR2, yEnc |
| `arr/` | Radarr / Sonarr readers and webhooks (honest Preparing states, availability truth) |
| `ads/` | Live-channel ad breaks (SCTE-35, emsg, break detection and its audit log) and the owner's own ads |
| `live/` | Live TV: free iptv-org channels, HLS relay and start-up, guide matching, stream ranking, thumbnails, Jellyfin Live TV and recordings, VPN egress |
| `playback/` | Starting and playing a file: head store, warming, memory controller, gapless audio-language switching (audiohls / fmp4), trailer previews, play latency |
| `images/` | Image proxy and cache, title logos, channel logo choice |
| `security/` | Request hardening, signed URLs, rate limits, sessions, admin 2FA |
| `voice/` | Alexa skill |
| `catalog/` | What the app shows: the LiveCatalog (Jellyfin + Seerr merged), collections and brand pages, search, findable / available rules, progress ledger, profiles, downloads, catalog audit |
| `upstream/` | Clients for Jellyfin, Seerr and Maintainerr |
| `models/`, `open/`, `sync/`, `data/` | Sports prediction models, open sports sources, nflverse sync, venue data |

Files still at the top level are the core (`app.ts`, `config.ts`, `state.ts`, `speed.ts`, `flags.ts` ...), the extra routes (`routes5.ts`, `routes8.ts`) and sports (`espn*.ts`, `f1.ts`, `odds.ts`, `sports-*.ts` ...). Sports moves into a folder of its own once the open sports work has landed.
