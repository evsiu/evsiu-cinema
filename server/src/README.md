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
| `models/`, `open/`, `sync/`, `data/` | Sports prediction models, open sports sources, nflverse sync, venue data |

Files still at the top level are the core (`app.ts`, `config.ts`, `state.ts`, `speed.ts`, `flags.ts` ...), the catalog (`catalog.ts`, `collections.ts`, `merged.ts`, `search-service.ts`, `jellyfin.ts`, `seerr.ts` ...) and sports (`espn*.ts`, `f1.ts`, `odds.ts`, `sports-*.ts` ...). Those last two groups move into folders of their own once the open work on them has landed.
