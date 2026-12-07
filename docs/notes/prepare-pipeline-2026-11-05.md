# The add episode / movie pipeline (2026-11-05)

Written after the slow adds of 4 Nov (Avatar: Seven Havens S01E02 61 s, S01E03 113 s; Spider-Man: Brand New Day Ready 107 s after a 12 s server job).
Everything below sits behind a kill switch. Server code only (`server/`, `shared/`, tests); nothing here was run against the live NAS.

## Intended pipeline

```
request -> [coalesce 15 s] -> Sonarr/Radarr add + monitor
        -> release choice: ledger push | dead-group filter + reputation | arr automatic search
        -> grab -> AltMount import (serial) -> arr imports -> Ready probe -> Jellyfin lists it -> Ready
```

Parallel to it: `PrepareGate` tells the background AltMount jobs to wait, `PrepareTimings` writes every stage to the state DB.

## Measured (4 Nov, from the investigation) and what each fix targets

| Stage | Measured | Fix |
|---|---|---|
| walking dead NZBgeek releases (same groups every episode) | 45-49 s per episode | dead-group memory + pre-filter, release ledger |
| same release grabbed + blocklisted twice | 2x 3-8 s + overhead | `noteSearched` + running-command check (see Dedupe) |
| duplicate `get.episode` 6 s apart | a second concurrent search | request coalescing |
| good release waited behind a synthetic test job in AltMount | 53 s | `PrepareGate` yields |
| Ready, then the file failed AltMount health 16 min later | item vanished | Ready probe + `replacing` state |
| film Ready 95 s after import (Jellyfin folder monitor only) | ~95 s | film fast path (below) |
| timings lost on container recreate | n/a | persisted timings, 30 days |

Tests prove the logic with fakes (the numbers below are test-time simulations, not NAS measurements):

* film fast path, Jellyfin lists the film 7 s after the arr import, client polling every 2 s: found at the first poll after the 3 s throttle, at most 1 Jellyfin search per 3 s (`tests/unit/movie-ready-fast.test.ts`). Before: only the 60 s index window or Jellyfin's own monitor (+15 s), seen by the app at +95 s.
* a known item (ledger): 0 searches, 2 arr calls (history, push) before AltMount is even involved (`release-ledger.test.ts`). A cold series with known dead groups: 1 interactive search instead of 5-6 grab/fail cycles (45-49 s). Real gain needs the NAS to confirm.

## What each piece does

1. **Dead release-group memory + pre-filter** (`release-prefilter.ts`). Groups that failed AltMount's fast-fail (blocklist message matches `PREFILTER_FAIL_MATCH`) for at least 2 distinct episodes of one series in 24 h are "dead" (movies: 3 distinct movies). Source of truth is the arr's blocklist (`GET /api/v3/blocklist`), cached 60 s, kept in the state DB (`kv_cache` ns `dead-releases`, 300 rows max). When dead groups are known the pre-filter runs the interactive search (`GET /api/v3/release?episodeId=`), drops dead groups, torrents, season packs, anything the arr rejected, anything blocklisted or already grabbed for this item, and grabs the first release left with `POST /api/v3/release {guid, indexerId}`. The list is used in the arr's own order (Sonarr prioritises the interactive list with its decision engine; see Risks), so quality profile and cutoff are the arr's. Any error, timeout, empty list, or a refused grab falls back to the normal `EpisodeSearch`. With no dead group known it does not search at all (the automatic search is identical and cheaper). Audit: `release.prefilter.grab|skip|fallback|dry`, no URLs, guids or keys.
2. **Dedupe.** The cause found in our code: after `getEpisode` issued an `EpisodeSearch`, the first status poll 2 s later saw "searching" and the Researcher issued a second `EpisodeSearch` (first try per item was always allowed), so two searches walked the same releases concurrently: the same release was grabbed and blocklisted twice. Fix: `catalog.getEpisode` calls `Researcher.noteSearched` (counts as try 1), and the Researcher refuses to search while the arr already has a queued/started search command for the item (`search-running`). The pre-filter also keeps a 15 min ledger of grabbed guids / title+size per item. (The blocklist auditor is not the cause: its 5 min cooldown is longer than a request.)
3. **Request coalescing** (`prepare-gate.ts` `Coalescer`). The same person asking for the same item (title, lane, seasons, episode) while the first is running or less than 15 s after it finished shares one request; the second answer is the fresh status. The entry is dropped when the item reaches Ready/failed or is cancelled, so a retry or a re-request after a delete is never swallowed.
4. **Queue contention.** `PrepareGate` is "a person waits on a Preparing screen" (begins at `POST /api/request`, ends at Ready/failed/cancel or after `PREPARE_GATE_MAX_SEC`, 240). While busy the blocklist auditor sweep (probes, un-blocklisting, searches), the post-import verifier sweep, proven-source re-verification and the healer sweep skip their tick (`skipped: user-prepare-active`) and run on the next one. The auditor also never un-blocklists a release whose group is dead (`holdRetry`). Not covered: jobs outside this process (an external agent's synthetic test jobs); those need to call the same gate or check `GET /api/admin/prepare-timings` -> `gate.busy`.
5. **Ready probe + `replacing`** (`ready-probe.ts`). For a preparation we watched from its request, before Ready is reported: 3 short ranged reads spread over the imported file through the mount (`Healer.probe`), capped at 8 s (AltMount has no synchronous per-file check endpoint; `/api/health` only lists what its worker found). OK -> Ready. Slow/cap -> Ready (fail open, audited). Short read/read error -> the file is healed through the existing healer path (blocklist that release, delete the file, search again) and the status is `preparing` with the new optional `replacing: { since, reason }`. The same field appears when a Ready that was reported stops being Ready for 4+ s (AltMount repair deleted the file): the tracker un-readies the item instead of letting it silently vanish. Old clients ignore the field.
6. **Persisted timings** (`prepare-timings.ts`). One record per preparation in the state DB (ns `prepare-timings`, 30 days, 1500 rows max): stage offsets (`request, search, sourceChosen, grab, import, refresh, ready`), pre-filter decisions, every release attempt with its duration and the arr's reason (read from the arr history when the preparation ends), flags (`replacing`, `ready-probe-failed`, `process-restarted`). `GET /api/admin/prepare-timings?days=&limit=&titleId=` (admin only) also returns prefilter counters, dead groups, ledger counters, gate state, Ready-probe counters and the last index rebuild time. `/api/prepare` status field names are unchanged; `prepare-times` (the estimate history) is kept.
7. **Release ledger** (`release-ledger.ts`). Durable known-good / known-bad releases keyed by TMDB id + `S01E02` (scope survives the arr being wiped). Good: from arr history (imported), the post-import verifier pass and the proven record; dropped when that release fails. Bad: history `downloadFailed` / verifier failure, expires after 10 days (`RELEASE_LEDGER_BAD_DAYS`). On a (re)request: (a) a remembered, not blocklisted release for this exact item is pushed back with `POST /api/v3/release/push` using the download URL still in the arr's history (decision engine applies, no search); if the history is gone or the push is rejected, the interactive search runs and prefers that release; (b) groups that imported fine for other episodes go first inside the top quality tier; groups that failed on 2+ items and never imported are skipped; (c) otherwise the normal search.
8. **Film Ready path** (`catalog.fastMovieLookup`). A film Radarr holds (`hasFile`, truth re-read fresh while a request is active) that Jellyfin has not listed: scan the movie library now (no waiting for Seerr 4/5) and look the film up by name+year at most once per 3 s (`MOVIE_READY_GAP_MS`). TMDB index rebuilds no longer lstat paths seen on disk in the last 2 minutes and log their duration (>= 1.5 s) and `indexStats` in the admin payload. Optional `POST /api/hooks/arr` (set `ARR_WEBHOOK_TOKEN`; Radarr/Sonarr Webhook, On Import/Upgrade) lifts the throttle and scans at once.

## Knobs

| Env | Default | Effect |
|---|---|---|
| `RELEASE_PREFILTER` | `on` | `off` / `dry` (search + audit, grab nothing) |
| `PREFILTER_MIN_FAILS` / `_MOVIES` | 2 / 3 | distinct items before a group is dead |
| `PREFILTER_TTL_H` | 24 | dead-group memory lifetime |
| `PREFILTER_SEARCH_TIMEOUT_SEC` | 30 | interactive search cap before the automatic fallback |
| `PREFILTER_FAIL_MATCH` | built-in regex | which blocklist messages count as an AltMount failure |
| `RELEASE_PREFILTER_MOVIES` | off | opt-in: pick films' releases after the Seerr request (races Seerr's own search) |
| `RELEASE_LEDGER` | `on` | `off` disables ledger reads and writes |
| `RELEASE_LEDGER_GOOD_DAYS` / `_BAD_DAYS` | 120 / 10 | retention |
| `READY_PROBE` | `on` | `off` skips the probe; `READY_PROBE_CAP_SEC` 8, `_FRESH_MIN` 30, `_POINTS` 3 |
| `PREPARE_GATE_MAX_SEC` | 240 | longest a request holds the background jobs back |
| `MOVIE_READY_GAP_MS` | 3000 | film lookup / scan throttle |
| `ARR_WEBHOOK_TOKEN` | unset | enables `POST /api/hooks/arr` |

## Risks / not verified (no live NAS here)

* Sonarr returns `GET /release` already prioritised by its decision engine (believed from its source, not observed). If it does not, the pre-filter grabs the first usable release in the order it receives; check `rank` in the audit rows on the first live run (`RELEASE_PREFILTER=dry` first).
* The exact blocklist message of AltMount's fast-fail is taken from the comments in `blocklist-audit.ts`; verify against a live blocklist row.
* `release/push` needs the download URL in grabbed history (`data.downloadUrl`); older history rows may lack it (then the search path runs).
* The Ready probe reads through the mount like the healer; a stale mount reads as a slow read (fail open). The notify-me watcher (`checkWatches`) calls the catalog directly and does not run the probe.
* `healer.heal` after a failed probe still researches with a plain `EpisodeSearch`; the pre-filter is not in that path.
* Not built: racing candidate availability checks in parallel, a client prewarm-on-hover endpoint, SSE/long-poll status, AltMount/Jellyfin event hooks (only the arr webhook exists). The existing `/api/prewarm` refuses title-open/play-focus reasons by design (round 9: no automatic downloads).
