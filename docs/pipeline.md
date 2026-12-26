# The acquisition pipeline, and every variable that changes it

Nothing here is invented: each statement was read from the code named next to it.

## Flow

```
UI (Play / Get)
  -> BFF (server/src/catalog/catalog.ts)       title not on the NAS: Seerr request (movies, whole seasons) or Sonarr direct (one episode, episodeget.ts)
  -> Sonarr / Radarr                   monitor + search; they own the blocklist and the import
  -> Prowlarr                          fans the search out to the indexers: NZBgeek (+ Usenet-Crawler)
  -> AltMount                          the download client, speaks the SABnzbd API; "downloads" nothing: it STATs the articles and
                                       publishes the release as virtual files; the arr imports with import strategy SYMLINK
  -> rclone FUSE mount                 WebDAV remote `usenet:` mounted at /mnt/remote/<backend>; symlinks in the library point into it
  -> Jellyfin                          scans the symlinks; the BFF streams from Jellyfin and warms the mount (warm.ts)
```

NzbDav (the earlier backend) is still selectable in `deploy/` (`USENET_BACKEND`), but it is unmaintained and the live system runs AltMount.

What AltMount does that shapes everything else (upstream releases; Edison's NAS runs evsiu's own AltMount build, which fixes the corruption bugs in docs/notes/fetch-pipeline-2026-12.md): any STAT error or timeout during import fails the release ("fast-fail segment check failed"); the arr then blocklists it for good, although the articles are usually fine. It only imports plain video files (RAR-packed and obfuscated releases fail at once). `damage_policy: tolerant` imports a release with missing articles zero-filled. These three facts are why the blocklist verifier, the healer and the degraded-file guard exist.

Safety nets around the flow (each in its own file header):

| Stage | Module | Job |
|---|---|---|
| search health | `indexer-keeper.ts` | resets an indexer the arr put into failure back-off by testing it (`POST /api/v3/indexer/test`), spaced 90 s, 3, 9, 27 min, max 30 min; a long-failing one waits 60 min |
| shared quota | `indexer-budget.ts` | one rolling 24 h ledger every spender draws from, so NZBgeek is not asked into a key ban |
| blocklist | `blocklist-audit.ts`, `nntp-prober.ts`, `nzb-source.ts` | un-blocklist a release only when the provider proves its articles are there ([blocklist-policy.md](blocklist-policy.md)) |
| after import | `verify.ts`, `healer.ts`, `degraded.ts` | decode check, takedown detection, files imported with holes |
| mount | `mount-guard.ts` | nothing is healed, demoted or blocklisted while the rclone mount is stale or empty |
| proven sources | `proven.ts` | keep what played fine ([proven-sources.md](proven-sources.md)) |

## Shared indexer budget (`indexer-budget.ts`)

Consumers and their defaults (priority, reserve = share of the total that must remain after their spend, cap = share of the total):

| Consumer | Priority | Reserve | Default cap | Spent by |
|---|---|---|---|---|
| `user` | 0 | 0 | 100 % | a person pressed Play / Get |
| `research` | 1 | 5 % | 50 % | Researcher re-searches (`research.ts`) |
| `heal` | 1 | 5 % | 30 % | re-search after the healer dropped a file |
| `prober` | 2 | 15 % | 20 % | NZB grabs for the blocklist prober (`nzb-source.ts`) |
| `audit` | 2 | 15 % | 10 % | the blocklist audit's search fallback |
| `keeper` | 2 | 15 % | 5 % | indexer tests by the keeper |
| `findable` | 3 | 30 % | 27 % | "is this title findable" checks (`findable.ts`), the first to be starved |

The ledger is persisted (state DB kv `indexer-budget`), so a restart does not hand out a fresh allowance.

| Variable | Default | Effect |
|---|---|---|
| `INDEXER_DAILY_TOTAL` | `1500` | rolling-24 h total across all consumers |
| `INDEXER_CAP_USER`, `_RESEARCH`, `_HEAL`, `_PROBER`, `_AUDIT`, `_KEEPER`, `_FINDABLE` | share of the total (table) | absolute per-consumer cap per rolling 24 h |
| `BLOCKLIST_INDEXER_DAILY` | `60` | the prober's own extra allowance (`nzb-source.ts`), on top of the shared one |
| `FINDABLE_DAILY` / `FINDABLE_DAILY_USENET` | `400` / `250` | Findable's cap (the second when only Usenet indexers exist) |
| `INDEXER_CAP_STATS` / `STATS_REACH` | `100` / on | Settings > Stats' random availability sample (`catalog/reach.ts`), its own slice; `off` stops it |
| `INDEXER_CAP_GAPS` / `CANT_GET` / `CANT_GET_ELSEWHERE` | `60` / on / on | Settings > Can't get re-checks (`catalog/gaps.ts`): search + NZB triage of titles nobody could supply, its own slice; binsearch.info asked about indexer gaps |
| `FINDABLE_USENET` | `on` | `off`: never ask a Usenet indexer when no torrent indexer exists |
| `FINDABLE_INDEXERS` / `FINDABLE_GAP_MS` | `3` / `4000` | indexers asked per check / spacing of Usenet queries |

## Indexer keeper (`indexer-keeper.ts`)

| Variable | Default | Effect |
|---|---|---|
| `INDEXER_KEEPER` | `on` | `off` disables it, and the Prowlarr keeper (`prowlarr-keeper.ts`: ends Prowlarr's own pause of an indexer as soon as it can be reached again; reads Prowlarr's status every minute) |
| `KEEPER_EVERY_SEC` | `180` | periodic pass |
| `KEEPER_MIN_GAP_SEC` | `90` | minimum spacing between tests of one indexer (grows x3 per failed test, capped at 30 min) |
| `KEEPER_LONGTERM_GAP_MIN` | `60` | spacing for an indexer failing > 6 h (`IndexerLongTermStatusCheck`) |

Only indexers named in the arr's health messages are tested; each test costs one `keeper` request from the shared budget.

With `EGRESS_PROXY` set, the app's own NZB downloads (Prowlarr answers them with a redirect to the indexer) and its binsearch lookups go through the VPN too, with no direct fallback (`outsideViaVpn` in `live/egress.ts`).

## Mount sentinel (`mount-guard.ts`)

| Variable | Default | Effect |
|---|---|---|
| `RCLONE_MOUNT_ROOT` | – | mount root(s), comma separated; wins over `WARM_ROOTS` |
| `WARM_ROOTS` | `/mnt/remote` | fallback mount root(s); also the roots the healer and warmer use |
| `WARM_PATH_MAP` | – | `from=to` prefixes mapping an arr path to the BFF's path (healer) |

A root must list and be non-empty, and a recently seen good file (ring of 5, expires after 6 h, persisted in kv `mount-guard`) must still stat. A failed check is retried later; no strike is counted.

## Blocklist verification (`blocklist-audit.ts`, `nntp-prober.ts`)

Policy and thresholds: [blocklist-policy.md](blocklist-policy.md). Variables (defaults in [configuration.md](configuration.md)): `BLOCKLIST_RETRY` (`on`/`dry`/`off`), `BLOCKLIST_RETRY_EVERY_MIN` (10), `BLOCKLIST_RETRY_COOLDOWN_MIN` (5), `BLOCKLIST_RETRY_MAX` (1), `BLOCKLIST_RETRY_PER_SWEEP` (5), `BLOCKLIST_RETRY_MAX_AGE_H` (48), `BLOCKLIST_RETRY_PAGES` (5), `BLOCKLIST_RETRY_MATCH`, `BLOCKLIST_RETRY_NEVER_MATCH`, `BLOCKLIST_VERIFY_PER_SWEEP` (6), `BLOCKLIST_DEAD_TTL_DAYS` (7), `BLOCKLIST_UNKNOWN_BACKOFF_MIN` (30), `BLOCKLIST_MAX_ALIVE_UNBLOCKS` (3), `BLOCKLIST_VERIFY_MANUAL` (`off`), `BLOCKLIST_DEAD_FRAC` (0.01), `BLOCKLIST_DEAD_RUN` (4), `BLOCKLIST_GAP_NEEDS_PAR2` (`on`), `BLOCKLIST_REQUIRE_DIRECT_MEDIA` (`on`), `NNTP_HOST` / `NNTP_PORT` (563) / `NNTP_USER` / `NNTP_PASS` / `NNTP_TLS`, `NNTP_PROBE_CONNS` (6), `NNTP_CMD_TIMEOUT_SEC` (20), `NNTP_RETRIES` (3), `NNTP_PROBE_MAX_SEC` (180), `NNTP_PROBE_BODY`. `PROWLARR_URL` / `PROWLARR_API_KEY` are used to fetch the NZB.

## Healer, researcher, AltMount

| Variable | Default | Effect |
|---|---|---|
| `HEALER` | `on` | `dry` reports only, `off` disables |
| `HEAL_INTERVAL_MIN` / `HEAL_RECENT_DAYS` / `HEAL_OLDER_PER_SWEEP` | `30` / `14` / `6` | sweep period, "recent" window, older files probed per sweep |
| `HEAL_CONFIRM_SEC` / `HEAL_PROBE_TIMEOUT_SEC` | `45` / `25` | pause before the second look / per-read timeout (a timeout is soft) |
| `HEAL_DEGRADED` | `on` | `dry` / `off` for the degraded-file guard |
| `ALTMOUNT_URL` / `ALTMOUNT_API_KEY` | – | enables the degraded-file guard; also `ALTMOUNT_API_AUTH`, `ALTMOUNT_PATH_MAP`, `ALTMOUNT_TIMEOUT_SEC`, `ALTMOUNT_DEGRADED_STATUSES`, `ALTMOUNT_DEGRADED_MIN_MISSING` (README) |
| `RESEARCH_MIN_SEC` / `RESEARCH_MAX_TRIES` / `RESEARCH_WINDOW_H` | `600` / `6` / `24` | re-search spacing / tries per title / window |
| `EPISODE_GET_DAILY` / `EPISODE_GET_4K` | `20` / – | per-profile daily single-episode Gets (0 = unlimited; admin exempt) / `all` opens the 4K Sonarr to every profile |
| `SONARR_QUALITY_PROFILE_ID` / `SONARR_ROOT_FOLDER` | `Best available (anime)` for anime, `Best available (4K first)`, else `WEB-1080p`, else `HD-1080p`, else the first profile; first root | used only when a Get has to add the series to Sonarr |

## Release ranking and audio language (`release-rank.ts`)

Releases found through Prowlarr (resolve-ahead before Play, the hedged search when the arr is slow) are put in the arr's own order before
anything is verified or grabbed: every title goes through the arr's `GET /api/v3/parse` (its parser and custom-format engine, a few ms each),
then quality (profile order, 4K first) and custom-format score decide, exactly as the arr would. Before this, `roughRank` put 1080p above 2160p.

Audio language (Edison, 9 Dec): titles play in their original language, so fetching wants the original-language audio, which both arrs
already require (Radarr profile language "Original", Sonarr "Language: Not Original" -10000). No extra-languages preference. Only when a
title has its own audio pick that is not the original (`audioLang` on `POST /api/request`, ISO 639-1/2) do the releases that carry it go
first, each group still in the arr's quality order; if none carries it, nothing moves. Subtitles in the profile's language come from Bazarr.

Japanese anime, series and films (Edison, 22 Dec, "Both, if quality is equal"): a copy whose name says Japanese + English audio goes before
the copy it would replace when it is as good: same resolution, same or better source, same profile position, score within 249 points (less
than one sound format; service, repack and tier labels are smaller) and not a clearly smaller file. Otherwise the best Japanese copy stays
first. Copies with only a dub go last. It runs in `chooseAndGrab`, so the search, the ladder, resolve-ahead and failover all follow it. A
language picked for the title still wins, a remembered copy that played before is still handed straight back, and no score is set in Sonarr,
so files already in the library are not replaced. A bare MULTi is not counted: it is often French + Japanese.

Releases with subtitles burned into the picture (HC, SUBBED, HARDSUB, KORSUB and other `<word>SUBS` tags after the year / episode marker,
Radarr's rule; not SOFTSUBS / MULTi-SUBS / ESubs) are dropped before triage, for both arrs.

| Variable | Default | Effect |
|---|---|---|
| `RELEASE_RANK` | `on` | `off`: Prowlarr hits keep the rough order, no audio-language move |
| `ANIME_BOTH_AUDIO` | `on` | `off`: anime copies with Japanese + English audio get no preference |
| `RANK_DEADLINE_MS` | `1500` | wall cap for parsing one list (titles not parsed keep their order after the parsed ones) |
| `RANK_PARSE_CONCURRENCY` / `RANK_MAX_PARSE` | `12` / `120` | parses at once / titles parsed per list |

## Playback start (`catalog.ts`, `play-latency.ts`)

| Variable | Default | Effect |
|---|---|---|
| `PRESTART` | on | `off`: do not start the Jellyfin transcode (init + first segment) while the client is still loading playlists |
| `PBINFO_CACHE` | on | `off`: every Play asks Jellyfin for PlaybackInfo (use when measuring first-play time) |
| `PBINFO_HLS_CACHE` | on | `off`: do not cache PlaybackInfo answers that are an HLS transcode |
| `PBINFO_HLS_TTL_SEC` | `240` | lifetime of that cache |

## Not verified here

No real Sonarr, AltMount, NNTP provider or indexer was available: behaviour is covered by tests with fakes. Defaults are quoted from the code at the commit this branch is based on.
