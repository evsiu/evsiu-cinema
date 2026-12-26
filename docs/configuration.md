# Configuration (BFF environment variables)

Every environment variable the BFF (`server/`) reads, with its default. In the full stack these go in `deploy/.env` (see [`deploy/.env.example`](../deploy/.env.example) for placeholders); never commit real keys. The acquisition pipeline's own variables are explained in [pipeline.md](pipeline.md).

| Variable | Default | Meaning |
|---|---|---|
| `MODE` | `mock` | `mock` (demo catalog in the browser) or `live` |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | listen address |
| `JELLYFIN_URL` | `http://jellyfin:8096` | Jellyfin base URL as seen from the container |
| `JELLYFIN_API_KEY` | – | **recommended**: lists all users and builds the TMDB index. Users still sign in with their own password or PIN |
| `JELLYFIN_USER` / `JELLYFIN_PASSWORD` | – | fallback when there is no API key (only public users are listed) |
| `SEERR_URL` / `SEERR_API_KEY` | – | Seerr base URL and API key (Settings → General) |
| `SEERR_USER_MAP` | – | `Edison:1,Kids:3` when Seerr usernames differ from Jellyfin |
| `KIDS_MAX_CERT` | `PG` | certification cap applied to profiles that have a Jellyfin parental limit (or are named Kids) |
| `CORS_ORIGINS` | – | e.g. `null` for the packaged Tizen app (file:// origin) |
| `TMDB_IMAGE_BASE` | `https://image.tmdb.org/t/p` | image CDN the BFF proxies and caches |
| `CACHE_DIR` | `/tmp/evsiu-cinema-cache` (`/cache` in Docker) | image cache, URL-signing secret, pre-warm ledger |
| `WEB_DIR` | `dist/web` | built SPA |
| `WARM_ROOTS` | `/mnt/remote` | read-only rclone mount(s) the BFF may warm; paths outside are refused (realpath-checked) |
| `WARM_PATH_MAP` | – | `jellyfinPath=bffPath,…` when Jellyfin sees the mount under another path |
| `WARM_MAX_JOBS` / `WARM_CHUNK_MB` | `2` / `8` | concurrent warm jobs; sequential read size |
| `VFS_CACHE_MAX_GB` | `200` | rclone `--vfs-cache-max-size`; warming stays ≤ 80 % of it ahead of playback |
| `FFPROBE` | `ffprobe` | binary for VBR packet sizes (`off` = use average × margin only) |
| `PREWARM_DAILY_BUDGET` | `20` | background requests per day, all users |
| `PREWARM_TAG_RADARR` / `PREWARM_TAG_SONARR` | – | tag ids added to pre-warm requests (for the Maintainerr rule) |
| `TUNNEL_STREAMING` | `block` | `allow` to permit video through the Cloudflare tunnel (not recommended) |
| `REQUIRE_ACCESS_ON_TUNNEL` | `true` | profiles/sign-in via the tunnel only with a Cloudflare Access identity |
| `TUNNEL_HOSTS` | – | extra hostnames that count as "via the tunnel" (`cf-ray`/`cf-connecting-ip` are detected anyway) |
| `SESSION_IDLE_DAYS` | `30` | sessions expire after this much inactivity |
| `URL_SIGNING_SECRET` | generated into `CACHE_DIR/.url-secret` | HMAC key for signed image URLs |
| `IMAGE_CACHE_MAX_MB` | `2048` | image disk cache cap (LRU eviction) |
| `CATALOG_REGION` | `US` | watch region for provider lists, discover and certifications |
| `NETFLIX_TOP10` | `on` (`off` under `NODE_ENV=test`) | fetch Netflix's official Top 10 TSVs |
| `NETFLIX_TOP10_URL` / `NETFLIX_TOP10_GLOBAL_URL` | Netflix's Tudum URLs | override (tests point these at a fake) |
| `STATE_DIR` / `STATE_FILE` | `CACHE_DIR` / `evsiu-state.db` | SQLite state: progress ledger, profile settings, invites, audit log, 2FA (Node ≥ 22.13 `node:sqlite`) |
| `STATE_BACKUP_DIR` / `STATE_BACKUP_AT` / `STATE_BACKUP_KEEP` | `STATE_DIR/backups` / `03:30` / `14` | nightly backup (`VACUUM INTO`) |
| `STATE_BACKUP_CMD` | – | shell command run after each nightly backup, with `$EVSIU_BACKUP` = the file (e.g. copy to tank) |
| `PUBLIC_URL` / `SERVER_NAME` | – / `evsiu` | invite links and QR codes; the name on the onboarding screen |
| `TRUSTED_PROXIES` | `127.0.0.0/8,::1/128,172.16.0.0/12` | only these peers may set `CF-Connecting-IP` / `X-Forwarded-For` |
| `LAN_CIDRS` | `192.168.0.0/16,10.0.0.0/8` | "at home" for the per-profile remote bitrate cap (Tailscale counts as away) |
| `REQUIRE_ADMIN_2FA` | `false` | `true`: the admin must enrol TOTP before any admin action |
| `DEFAULT_MAX_STREAMS` / `DEFAULT_REMOTE_MBPS` | `2` / `8` | defaults for new profiles |
| `DEFAULT_MOVIE_QUOTA` / `DEFAULT_TV_QUOTA` / `DEFAULT_QUOTA_DAYS` | – / – / `7` | Seerr request quotas for new profiles |
| `RADARR_URL` / `RADARR_API_KEY` / `SONARR_URL` / `SONARR_API_KEY` | – | keep-while-watching tag sync (MAINTAINERR.md) |
| `KEEP_TAG` / `KEEP_TAG_EVERY_MIN` | `evsiu-keep` / `60` | the tag and how often it is synced |
| *(pipeline)* | – | the whole request-to-playable flow and every variable that changes it (indexer budget, keeper, mount guard, prober, prestart): [docs/pipeline.md](pipeline.md) |
| `HEALER` / `HEAL_INTERVAL_MIN` / `HEAL_RECENT_DAYS` | `on` / `30` / `14` | library healer (server/src/pipeline/healer.ts): finds files Usenet took down, blocklists the release, deletes the file, searches again; `dry` only reports |
| `ALTMOUNT_URL` / `ALTMOUNT_API_KEY` | – | AltMount's HTTP port and API key. Enables the degraded-file guard: files AltMount imported with missing Usenet segments (`damage_policy: tolerant` zero-fills them, every read succeeds, the stream is corrupt) are healed like dead ones. Unset = disabled |
| `HEAL_DEGRADED` | `on` | `dry`: only report degraded files (audit `heal.degraded.dry`), `off`: ignore. Healed ones are audited as `heal.file` with `reason: "degraded:<n> missing"` and `degraded: true` |
| `LABEL_CHECK` | `on` | a fetched film's real details (from Radarr's own read of the file) against its release name: docs/release-checks.md. `dry`: only audit (`label.refused.dry`), `off`: no check |
| `THEATRE_FORMAT` | `on` | keeps the custom format "Cinema recording or screener" (-10000) in every Radarr profile, so Radarr's own searches refuse such copies too. `off`: don't touch Radarr |
| `ALTMOUNT_DEGRADED_STATUSES` / `ALTMOUNT_DEGRADED_MIN_MISSING` | `degraded` / `1` | AltMount health statuses that mean "imported with holes"; ignore files with fewer known missing segments |
| `BLOCKLIST_RETRY` / `BLOCKLIST_RETRY_EVERY_MIN` | `on` / `10` | retry-before-blocklist (server/src/pipeline/blocklist-audit.ts). upstream AltMount marks a release broken on any STAT error or timeout ("fast-fail segment check failed"), and the arr then blocklists a good release for good. Every N minutes (and when a title is found with no release) each arr's blocklist is read; a release whose failure message looks transient is un-blocklisted ONCE and the existing re-search runs. `dry` only audits (`blocklist.retry`, outcome `dry`), `off` ignores |
| `BLOCKLIST_RETRY_COOLDOWN_MIN` / `BLOCKLIST_RETRY_MAX` / `BLOCKLIST_RETRY_PER_SWEEP` | `5` / `1` / `5` | minutes since the failure before it is retried / un-blocklists allowed per release (key = indexer + release title, kept in the state DB; the second failure stays blocklisted for good) / un-blocklists per sweep. Only for episodes / movies that are still wanted (monitored, no file) |
| `BLOCKLIST_RETRY_MAX_AGE_H` / `BLOCKLIST_RETRY_PAGES` | `48` / `5` | only failures younger than this are considered / blocklist pages (100 rows) read per arr |
| `BLOCKLIST_RETRY_MATCH` / `BLOCKLIST_RETRY_NEVER_MATCH` | built in | regexes (case-insensitive) for a transient message (`fast-fail`, `segment check`, `validation`, `timeout`, …) and for messages that are never retried (`Manually marked as failed` = the healer's confirmed hard error, missing articles, DMCA, password, executable, sample, …). With `NNTP_HOST` set the NNTP prober verifies the articles instead (next rows; policy in [docs/blocklist-policy.md](blocklist-policy.md)) |
| `NNTP_HOST` / `NNTP_PORT` / `NNTP_USER` / `NNTP_PASS` | unset / `563` / – / – | the Usenet provider the blocklist prober asks (NNTP over TLS, STAT/BODY). Point it at AltMount's primary provider. Unset = no prober. The credentials are never logged. `NNTP_TLS=off` = plain TCP (tests / a local relay only) |
| `NNTP_PROBE_CONNS` / `NNTP_CMD_TIMEOUT_SEC` / `NNTP_RETRIES` / `NNTP_PROBE_MAX_SEC` | `6` / `20` / `3` / `180` | hard cap on probe connections (never starves AltMount's pool; max 32) / per-command timeout / retries of transient errors (502 greeting, reset, timeout — never counted as missing) / wall-clock cap for one release's STAT pass. `NNTP_PROBE_BODY=off` skips the BODY samples |
| `BLOCKLIST_VERIFY_PER_SWEEP` / `BLOCKLIST_DEAD_TTL_DAYS` / `BLOCKLIST_UNKNOWN_BACKOFF_MIN` / `BLOCKLIST_MAX_ALIVE_UNBLOCKS` / `BLOCKLIST_VERIFY_MANUAL` | `6` / `7` / `30` / `3` / `off` | prober path: releases verified per sweep / a verified-dead release is not probed again for this long / first back-off after an inconclusive probe (doubles, max 6 h) / alive-and-un-blocklisted this often in 24 h and still failing = left for a human / also verify manual failures that have no healer note |
| `BLOCKLIST_DEAD_FRAC` / `BLOCKLIST_DEAD_RUN` / `BLOCKLIST_GAP_NEEDS_PAR2` | `0.01` / `4` / `on` | a release is `dead` when ≥ this share of its main-file segments is missing / this many consecutive segments are missing / any gap exists and the NZB has no par2. Otherwise `alive` (or `unknown` while anything is unanswered) |
| `BLOCKLIST_REQUIRE_DIRECT_MEDIA` | `on` | the blocklist prober calls a release `alive` only if its NZB holds a plain video file; RAR-packed / obfuscated ones are `unknown` because upstream AltMount cannot import them |
| `VERIFY_MODE` | `dry` | post-import verification gate (server/src/pipeline/verify.ts): `off`, `dry` (records and audits `verify.fail.dry` / `verify.malware-suspect.dry`; hides and heals nothing), `on` (heals failed files with reason `verify:<why>` and hides flagged / unverified-after-grace files from the UI). Checks, cheapest first: extension whitelist (`mkv mp4 m4v mov webm avi ts m2ts`; anything else, or an exe / script / archive / double extension, is malware-suspect: deleted, blocklisted, audited), container signature of the first bytes (a PE / ELF / zip / rar / script / text head under a video name is malware-suspect), ffprobe (video stream, known codec, resolution, size vs bitrate, runtime vs the arr's), then sampled decode windows (`ffmpeg -v error -xerror`, start / middle / near the end) that catch zero-filled holes. A failing window is run again before the verdict; a timeout is inconclusive, never a failure |
| `PROVEN` / `PROVEN_DEMOTE` / `PROVEN_REVERIFY` | `on` / `on` / `on` | proven sources (server/src/pipeline/proven.ts, [docs/proven-sources.md](proven-sources.md)): files that verify passed or that played fault-free for `PROVEN_PLAYED_SEC` (300 s) are remembered; rewatch gets head-store priority (`HEAD_PROVEN_BOOST` 1.5) and Ready without the finding-a-source flow; repeated file faults in `PROVEN_FAULT_SESSIONS` (2) fresh sessions demote a source only after the NNTP prober says dead or a decode check fails twice (`PROVEN_DEMOTE=dry` audits only); a light re-verify checks one proven file per tick, at most `PROVEN_REVERIFY_PER_DAY` (8), never while someone streams |
| `VERIFY_INTERVAL_MIN` / `VERIFY_RECENT_DAYS` / `VERIFY_MIN_AGE_SEC` | `5` / `7` / `30` | sweep period (each sweep lists the arrs' files, like the healer) / only imports newer than this are verified / a fresh import is left alone this long |
| `VERIFY_MAX_PER_SWEEP` / `VERIFY_MAX_HEALS_PER_SWEEP` / `VERIFY_CONCURRENCY` | `4` / `3` / `1` | files checked per sweep, newest import first / files healed per sweep / parallel checks (1-2). A sweep where 85 % of at least 5 fail is treated as an outage and heals nobody |
| `VERIFY_GRACE_MIN` | `15` | availability truth (mode `on`): a title is available when its file exists and the verdict is pass, or it is not verified yet and the file is younger than this, and it is not flagged. Files imported before the first sweep stay allowed while unverified |
| `VERIFY_WINDOWS` / `VERIFY_WINDOW_SEC` / `VERIFY_WINDOW_TIMEOUT_SEC` / `VERIFY_PROBE_TIMEOUT_SEC` | `3` / `6` / `60` / `30` | decode windows per file / seconds decoded per window / hard timeout per window / ffprobe timeout. Measured cost: ffprobe about instant, a window a fraction of a second warm and up to tens of seconds from the cold Usenet mount; the whole file is never decoded (22.7 min / 335 MB took 268 s cold) |
| `VERIFY_RUNTIME_TOLERANCE` / `VERIFY_TV_TOLERANCE` / `VERIFY_MIN_KBPS` | `0.55` / `0.35` / `150` | how much shorter than the arr's runtime a file may be (movies / episodes: Sonarr's runtime is nominal); a longer one, such as an extended cut, always passes / average bitrate under which a file is a stub or sample |
| `VERIFY_INCONCLUSIVE_LIMIT` / `VERIFY_NICE` | `3` / `on` | tries (3 minutes apart) before a file whose checks only time out passes with a warning (fail open: the healer still reads it) / run ffprobe and ffmpeg under `nice -n 19`. `FFMPEG` / `FFPROBE` name the binaries |
| `GET /api/admin/pipeline` | – | admin only: the request-to-ready timer plus `imports` (24 h: ok / failed / fast-fail rate / median and p90 grab-to-ready from the arrs' history), `blocklist` (retries, probed-dead, dry) and `verify` (mode, pass / fail / malware / inconclusive, recent failures, last sweep) |
| `ALTMOUNT_API_AUTH` / `ALTMOUNT_PATH_MAP` / `ALTMOUNT_TIMEOUT_SEC` | `header` / – / `15` | `header` sends `X-API-Key` + `Authorization: Bearer`, `query` sends `?apikey=`; `from=to` prefix map from AltMount's paths to the arr's |
| `HEADSTORE` | on | `off` disables the RAM head store |
| `HEADSTORE_DIR` / `HEADSTORE_GB` | `/dev/shm/evsiu-heads` / `24` | the tmpfs and its budget (RAM-CACHE.md) |
| `HEADSTORE_HEAD_SEC` / `HEADSTORE_TAIL_MB` | `45` / `32` | head length at peak bitrate; tail size |
| `LINE_MBPS` / `USENET_CONNECTIONS` | `223` / `20` | the start-path model's prior for the Usenet ingest rate |
| `RCLONE_VFS_META_DIR` / `RCLONE_MOUNT_ROOT` | – / first `WARM_ROOTS` entry | rclone's `vfsMeta/<remote>` dir (read-only) and the mount it mirrors: NVMe-warm heads start without the ingest measurement |
| `FIRST_RANGE_MB` | `2` | a cold direct play's opening `bytes=0-` is asked of Jellyfin as this much first, then the rest (one 206 to the browser); `0` = off |

---

[← Docs index](README.md) · [Project README](../README.md)
