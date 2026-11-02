# AltMount pipeline research: fast-fail, config knobs, safety

Date: 2026-11-02. Source read: `github.com/javi11/altmount` (now `kipsilabs/altmount`), cloned at HEAD `76d7468` (2026-10-30, 825 commits), plus tag `v0.3.2` (2026-07-18), plus `javi11/nntppool` tag `v5.0.0`. All paths below are relative to the altmount repo unless prefixed `nntppool/`.

Evidence labels: **[SRC]** read directly in source. **[DOC]** stated in AltMount's own docs. **[INF]** my inference. **[UNK]** could not determine. **[WEB]** forum or web result, weak.

## 3 lines

1. Fast-fail is a **STAT-only** probe (never BODY, never yEnc decode, never size checks). On current code a transport error, timeout, or 502 can never reject a release. On **v0.3.2 and any image built before 2026-09-05, any STAT error did**.
2. Rank 1 for your false rejections: the running build is old (compare to `v0.3.2`). Rank 2: current build, `acceptable_missing_segments_percentage: 0`, and the NZB has **declared gaps** (subject says `(1/470)` but only 469 articles are listed). Gaps are rejected with no STAT at all, so your manual STAT/BODY tests can never see them.
3. `health.check_all_segments` does **not** touch import fast-fail. `damage_policy`, `max_download_workers`, chunk size, and padding caps are **not config keys** in current source (padding caps are hard-coded constants).

---

## 1. The fast-fail segment check

### 1.1 Where the log lines come from [SRC]

| Log text | Location |
|---|---|
| `Skipping file due to early fast-fail segment check error` (WARN, only `file=`, no reason) | `internal/importer/processor.go:678`, inside `preParseFastFail` (starts :441), fires for every file with `result.Broken && !isPar2` |
| `fast-fail segment check failed: no regular files were successfully processed (all files failed validation)` | `NewNonRetryableError("fast-fail segment check failed", fastFailErr)` at `processor.go:1043`, wrapping `multifile.ErrNoFilesProcessed` (`internal/importer/multifile/processor.go:25`), returned at `processor.go:780` when `eligibleRegularCount > 0 && brokenCount == eligibleCount` |
| Different text, **not** your symptom: `fast-fail segment check inconclusive: ...` | `processor.go:1039`, used when STAT errors were transient |

The second message with the word "failed" (not "inconclusive") proves that, on a current build, at least one file was judged broken by a definitive 430/423 or by a declared gap [SRC].

### 1.2 What it does, step by step (current HEAD) [SRC]

Sequence in `ProcessNzbFile` (`processor.go:~1000-1043`):

1. `parser.InsertSegmentGapPlaceholders(n)` fills holes in segment numbering with fake IDs (INFO log `NZB omits articles; inserted gap placeholders`). Done **before** fast-fail, `processor.go:1008`.
2. `WarmFirstSegments` runs in parallel: BODY fetch of the first segment of each file plus one middle segment's yEnc header (`parser.go:1040-1085`). This is the BODY traffic you see; it is not part of the verdict.
3. `preParseFastFail`:
   - PAR2 files are given **no segments** (never STATed). `.nfo/.sfv/.jpg` etc. are STATed like anything else (sidecar leniency exists only for Stremio imports, `processor.go:542`).
   - **Phase 1, release probe** (`validation/fast_fail_verdict.go`): flattens all non-PAR2, non-placeholder segments of the whole NZB, picks a sample with `usenet.SelectSegmentsForValidation`: first 3, last 2, random middle, target `max(total * import.segment_sample_percentage / 100, 5)` (`internal/usenet/validation.go:340-350`), capped to 64 total (`maxReleaseProbeSamples`, `fast_fail.go:337`; keeps the 5 edge picks).
   - Two waves: first 8 articles swept to completion (`probeFirstWave`), then the rest, cancelled on the first definitive miss.
   - **Call**: `ExistsMany` = NNTP **STAT** (`nntppool/stat.go`), wrapped in `hedgedStatMany` (`fast_fail_hedge.go`): if answers go quiet for 3x median latency (clamped 250-750 ms), outstanding IDs are re-issued on the priority lane.
   - **Concurrency**: `cfg.StatConcurrency()` = max `stat_inflight_requests` over providers (default 100, `config/accessors.go:188-227`); on an idle pool widened to `min(pool.StatCapacity, 2x)` (`pool/manager.go:659`); narrowed to 1 connection's depth while any stream is active.
   - **Timeouts**: `proc.validationTimeout = 30s` hard-coded (`processor.go:294`, not configurable). First attempt `min(30s, 2s)` per wave (`fast_fail_verdict.go:84`). Whole probe has a 15 s wall-clock budget (`fastFailStatBudget`, `fast_fail.go:28`).
   - **Retries**: transient errors and unanswered IDs are retried at least 3 attempts (`fastFailStatMaxAttempts`), 100-400 ms backoff, as long as each attempt shrinks the unanswered set, within the 15 s budget. Definitive 430/423 is **never retried** (on a single-provider setup there is no second chance).
   - **What counts as missing**: only `errors.Is(err, nntppool.ErrArticleNotFound)`, i.e. NNTP 430 or 423 (`fast_fail.go:38`, `nntppool/errors.go:59-98`). Everything else is "transient" and ends as `ErrFastFailInconclusive`, which is logged as "inconclusive", not "failed".
   - Probe tolerates up to 2 unanswered stragglers when the sample is >= 32 and nothing is missing (`tolerableUnverified`).
   - **Phase 2 escalation**: only if phase 1 saw a miss. Per-file sweep `FastFailCheckFiles`: per file, always first and last segment plus `n * pct / 100` of the middle (no floor of 5), chunks of `min(maxConnections, 64)`, first chunk 16. With `acceptable_missing == 0` it stops at the first miss per file/RAR set (`stopFileOnFirstMiss`).
   - "Dead release" shortcut: >= 8 definitive misses and >= 50% of answers so far => whole release condemned, remaining STATs skipped (`releaseLooksDead`, `fast_fail.go:222-241`).
4. **Declared-gap files are Broken with zero STATs** (`PlaceholderResults`, `fast_fail.go:254`): any file whose segment list contains a placeholder is `Broken=true`, `KnownGapCount>0`.
5. Verdict per file (`processor.go:~630-690`): a Broken non-PAR2 file is excused as **degraded** only if `acceptableMissingPercent > 0` AND the file is a standalone `.mp4/.m4v/.mov/.mkv/.webm` (`holes.EligibleFile`, `holes/holes.go`) AND the projected damage is inside the hole caps (see 2.4). Otherwise it is excluded ("Skipping file...").
6. If every non-PAR2 file ended up excluded: `ErrNoFilesProcessed`, non-retryable. (If PAR2 repair-on-import is enabled and an archive set is damaged and PAR2 exists, it is deferred instead; `par2_repair.repair_on_import` default false.)

What it does **not** do [SRC]: no BODY/HEAD/ARTICLE, no yEnc decode, no CRC check, no comparison of NZB `bytes` to decoded size, no connection-contention accounting. A pool-wide `502 service unavailable` mid-session removes that provider from the pool (`nntppool/nntp.go:3491-3496`) and yields `all providers exhausted: 502`, which is classified transient (inconclusive). A greeting-time 502/400 ("too many connections") maps to `ErrMaxConnections` and throttles slots (`nntp.go:135-163`, :900, :1130), never to article-missing.

### 1.3 Version-dependence: the important finding [SRC]

`git show v0.3.2:internal/importer/validation/fast_fail.go`:

```
// missing reports whether any sampled segment was unreachable. A 430 / Stat
// failure / timeout yields (true, nil) ...
for r := range usenetPool.StatMany(statCtx, ids, ...) {
    if r.Err != nil { cancel(); return true, nil }
```
and in the per-file sweep: `if statErr := errByID[job.segID]; statErr != nil { results[...].Broken = true`.

So in **v0.3.2 any STAT error (timeout, connection reset, 502, pool exhaustion, context deadline) marks the file Broken**, and the same two log lines are emitted. The fix for transient errors landed in stages: health `0410fc6` (2026-08-30, #865), import `67a9efc` (2026-09-05, #909, introduces `ErrFastFailInconclusive`), retries/hedging `5d92f49`/`026bd93` (2026-09-08), slow-provider fallback `718be40` (2026-10-05). The last tagged release is still v0.3.2, so a pinned image or an old `:latest` pull has the lenient-to-failure behavior. Check: build version in the UI/`/api` or `docker image inspect` creation date vs 2026-09-05.

### 1.4 Ranked hypotheses for "healthy release rejected in 9 s"

Facts you gave: manual STAT of 40 articles OK, BODY of first/mid/last OK in 0.3-1.3 s, 5 files (1 tiny, 14/28/56, 469 mkv), 532 messages/24 h, `check_all_segments=true`, `max_connections=100`, `max_processor_workers=2`.

| Rank | Cause | Evidence | Fits? | How to confirm |
|---|---|---|---|---|
| 1 | **Old build (<= v0.3.2 / before 2026-09-05)**: any STAT error = missing. Contention from 100% health sweeps (`check_all_segments`) plus imports plus streams on 100 connections makes STAT timeouts/pool errors likely; 9 s is consistent with a timeout wave. | [SRC] v0.3.2 code above | Strong, if build is old | Image creation date; absence of log lines `Fast-fail release probe` / `Retrying inconclusive fast-fail STATs` / `Starting STAT sweep` at INFO/WARN (new builds emit them); with log.level=debug, `segment check unresolved` (new) |
| 2 | **Declared gaps + zero tolerance (current build)**: NZB lists 1..4 fewer segments than the subject total (or a hole in numbering). Placeholder => Broken with no network call; `acceptable_missing=0` forbids degraded import. Your manual STAT only tests listed IDs, so it cannot see this. | [SRC] `gaps.go` (allows up to 4 missing or 25%), `PlaceholderResults`; [DOC] "0%... a freshly grabbed release with even one confirmed missing segment is rejected immediately". Single-file obfuscated posts with a wrong subject total are not protected by the #1007 heuristic, which needs >= 3 files ending at the same segment number (`minTailGapEvidence`). | Plausible; the 469-seg mkv is exactly that shape | Grep log for `NZB omits articles; inserted gap placeholders` right before the failure; count `<segment number=` entries vs `(1/N)` in the subject |
| 3 | **Real 430 at import time that your later test didn't hit**: your 40 STATs are a different sample than AltMount's (random middle). A single missing article among 469 is found by a 40-sample only ~8% of the time. Or Newshosting backend/propagation inconsistency for fresh posts (STAT 430 at grab time, 223 minutes later). Single provider, no retry of 430s, no backup. | [SRC] no retry of 430; random sample | Plausible for fresh or older-than-retention-edge posts | STAT **all** ~570 IDs; run import at DEBUG (shows `hedged fast-fail STAT answered ... error`) |
| 4 | Provider-side oddities: `max_article_age_days` + `strict_max_article_age` excluding the only provider (ignored if all excluded, `retention.go`) | [SRC] | Unlikely | Check provider config |
| 5 | Connection contention on current build | [SRC] transient => "inconclusive" message, not your "failed" message | Ruled out for the "failed" text on current build | n/a |
| 6 | yEnc decode, CRC, `bytes` mismatch, obfuscated segment sizes | [SRC] not examined by fast-fail (STAT-only). Segment sizes matter later (`CheckMetadataIntegrity` in health) | Ruled out for import fast-fail | n/a |
| 7 | PAR2/NFO counted | [SRC] PAR2 excluded from sweep; `.nfo` is STATed but a dead `.nfo` alone cannot trigger the bail-out unless it is the only non-PAR2 file | Unlikely given the mkv | n/a |

Also [INF]: 532 messages/24 h is mostly *arr re-grab churn: AltMount reports `Failed` through the SAB API, the *arr blocklists and re-searches, finds another dead release. Many of the 532 are probably genuinely dead posts, so measure the false-rejection rate before concluding anything. A 5-minute experiment: set `log.level: debug`, replay the one "healthy" NZB, and read whether the verdict was `Dead`, a hedged-STAT error, or a gap placeholder.

[UNK]: your exact AltMount version, your actual `acceptable_missing_segments_percentage` (Go default is **2**; `config.sample.yaml` documents **0**, so a config seeded from the sample would be 0), your `import.segment_sample_percentage`.

---

## 2. Config knobs

Defaults come from `DefaultConfig()` in `internal/config/manager.go` unless noted. Keys that do not exist in current source are listed in 2.8.

### 2.1 Import validation / fast-fail

| Key | Default | Effect | Recommended |
|---|---|---|---|
| `import.segment_sample_percentage` | 1 (sample yaml says 1) | Probe sample = `max(total*pct/100, 5)`, cap 64; per-file sweep uses `n*pct/100` + first + last | **5-10**. Cost is bounded by the 64 cap; raises odds of catching a lone missing article |
| `health.acceptable_missing_segments_percentage` | Go default 2; sample yaml 0; docs say range 0-10 | Single control for import AND health: <= threshold => file imports "degraded" (zero-filled), above => rejected/repair. 0 = reject on any confirmed miss or declared gap. Only standalone `.mp4/.m4v/.mov/.mkv/.webm` can be degraded; RAR sets only for declared gaps | **0.5** if you want few false rejections and nearly invisible glitches (1-2 articles of 469; hole caps still apply). **0** only on a build >= 2026-09-05, and accept gap-placeholder rejections. [INF] my judgment |
| `import.max_processor_workers` | 2 | Parallel NZB imports | 2 is fine. Fewer simultaneous probes |
| `import.max_concurrent_imports` | 0 (unlimited) | Cap on end-to-end imports; NNTP use is balanced, imports yield to streams | 0 |
| `import.stream_headroom_connections` | unset => 1/4 of pool, min 2 (25 at 100 conns) | Connections withheld from import per active stream. Config comment: 8 costs nothing, 32 costs 7-13% import throughput for p50 147 ms | Keep default; raise to 32 if first-frame latency matters more than import speed |
| `import.read_timeout_seconds` | 300 | Import-phase read timeout | default |
| `import.max_download_prefetch` | 10 (`DefaultMaxDownloadPrefetch`) | Segments prefetched during archive analysis | default |
| `import.iso_analyze_timeout_seconds` | 120 | Hard cap per ISO analyse | default |
| `import.allowed_file_extensions` | media list (see 3) | Whitelist; **empty list = allow everything** (`utils/file_validation.go:79`) | Never empty |
| `import.filter_sample_files` | true | Drops files with `sample`/`proof` as a word and size <= 200 MB | true |
| `import.rename_to_nzb_name` | true | Renames obfuscated leaf to NZB name | true |
| `import.verify_content` / `verify_content_timeout_seconds` | false / 15 | After import, reads first 512 bytes of each media file and requires a known container signature; `ContentInvalid` or confirmed-missing head article fails the import; probe errors are retried, never definitive | **true** (cheap: one article) |
| `import.import_strategy`, `import_dir`, `watch_dir`, `failed_item_retention_hours` (24), `history_retention_days` (90) | | housekeeping | default |
| `stremio.fast_fail_header_only` | true | Stremio-category imports abort at the first probe miss, skipping the per-file sweep | n/a unless Stremio |
| Hard-coded (not configurable) [SRC] | | validation timeout 30 s, probe first-attempt 2 s, probe budget 15 s, 3+ attempts, backoff 100-400 ms, first wave 8, sweep chunk <= 64, dead-release 8 misses/50% | requires a code change |

### 2.2 Health checks

| Key | Default | Effect | Recommended |
|---|---|---|---|
| `health.enabled` | false | Master engine | true if you want repair |
| `health.check_all_segments` | false (`accessors.go:77`) | Forces health sample to 100% (`health/checker.go:254-257`). **No effect on import fast-fail** | **false**; 100% STAT of every library file each cycle is the main source of pool contention [INF] |
| `health.segment_sample_percentage` | 5 | Health sweep sample | 5 (10 if you want more) |
| `health.max_concurrent_segment_checks` | 0 = adaptive | In-flight STATs per sweep; narrows while streaming | leave 0 |
| `health.check_batch_size` / `check_interval_seconds` / `max_concurrent_jobs` | 50 / 5 / 1 | Throughput of health loop | default |
| `health.max_retries` | 2 | Health retry budget (transient failures do not consume it since #865) | default |
| `health.read_timeout_seconds` | 30 | Health sweep only, not playback | default |
| `health.library_sync_interval_minutes` / `library_sync_concurrency` | 360 / 5 | Library discovery | default |
| `health.verify_content` / timeout | false / 15 | Same 512-byte signature probe during health checks; marks corrupted | true is reasonable; destructive if misfired per code comment |
| `health.corruption_action` | `repair` | `repair` = notify *arr; `delete` = remove metadata | `repair` |
| `health.corrupted_retention_days` | 0 (forever) | Prune safety copies | optional |
| `health.repair.*` | enabled, 60 min, 24 h cooldown, 3 retries, backoff, `auto_search_wait_seconds` 120, `file_delete_confirm_seconds` 15 | *arr redownload loop | default |
| `health.verify_data` | unused per code comment | | ignore |

### 2.3 Streaming, read-ahead, cache, connections

| Key | Default | Effect | For first frame / seeking / integrity |
|---|---|---|---|
| `streaming.max_prefetch` | 60 | Read-ahead segments per reader; also bounded by 96 MB (`StreamReadAheadBytesCap`). Fresh reader opens with 16 segments for articles < 2 MiB, only 2 for >= 2 MiB articles until first byte read (`usenet_reader.go:139-159, 565-579`); first 2 segments are "demand", the rest draw from a pool-wide speculative budget = total provider connections | 60 default; 80-90 only for high bitrate (docs). First frame is set by the opening window, not this number |
| `streaming.read_timeout_seconds` | 120 (struct default); 0 => 120; -1 disables | Bounds a single read (WebDAV and FUSE) | default |
| `streaming.failure_masking.enabled` / `threshold` | false / 3 | Hides a file from mounts after N stream failures | true; stops Plex/Jellyfin retry loops [DOC] |
| `segment_cache.memory_mb` | 256 | In-RAM decoded-article tier, on by default | 256; makes rewind and seek-back instant |
| `segment_cache.enabled` (+ `cache_path`, `max_size_gb` 10, `expiry_hours` 24) | false | Disk tier | **true**, on SSD, 50-150 GB, 72 h [DOC] |
| `memory_limit_mb` | 0 = derived (~930 MB typical) | Go soft memory limit | default |
| provider `max_connections` | per provider | Pool size; STAT sweeps and BODY share it | match plan (Newshosting 100) but note 100% health sweeps compete |
| provider `min_connections_alive` | 2 | Warm connections for fast first byte; -1 = on demand | **10-20** for faster first frame [INF] |
| provider `inflight_requests` | 10 | Bodies per connection (memory ceiling; raising does not help) | default |
| provider `stat_inflight_requests` | 100 | STAT pipeline depth; sets sweep concurrency | 100 |
| provider `stream_inflight_requests` | 0 => 4 | Caps streaming bodies per connection so a seek waits behind fewer read-ahead bodies; costs sequential throughput | **4 or lower (2-4) for seeking** [SRC comment]; leave 4 |
| provider `keepalive_*`, `max_article_age_days`, `strict_max_article_age`, `quota_*`, `is_backup_provider` | | See 1.4 #4. A second provider on a different backbone as backup is the single best fix for "430 on one backend" | add a backup provider |
| `webdav.*` | port, user, password, host only | **No** stream/chunk tuning here | n/a |
| `mount_type` | none / rclone / fuse | | FUSE if you want AltMount's own read-ahead |
| `fuse.max_read_ahead_mb` 128, `async_buffer_size_mb`, `attr_timeout_seconds` 30, `entry_timeout_seconds` 1 | | Kernel/FUSE tier | docs defaults |
| `rclone.vfs_cache_mode` | full | Needed for seeking and multi-stream [DOC] | full |
| `rclone.vfs_read_chunk_size` 32M, `_limit` 2G, `vfs_read_ahead` 128M, `vfs_read_chunk_streams` 4, `buffer_size` 32M, `dir_cache_time` 10m | defaults in `DefaultConfig` | Docs recommend 56M chunk, `--vfs-read-ahead 80G`, `--buffer-size 0`, `--dir-cache-time 5s` | 56M chunks. Treat the 80G read-ahead as aggressive: it only bounds disk-cache fill, not memory [INF] |

Seamless seeking, [SRC]: a forward seek within `BufferedAhead()` reuses the reader; beyond it a new reader opens with the small opening window and priority lane, so seek latency ~ one round trip plus segment size. Large (>= 2 MiB) articles make seeks slower; nothing to tune beyond `stream_inflight_requests`.

No corrupted playback, [SRC]: yEnc CRC mismatch => `DataCorruptionError` => routed into health/repair. Missing articles on playback are zero-filled only within hole caps (run <= 4 segments, total <= 64, <= 2% of file bytes, `internal/holes/holes.go:20-45`) and only for `.mp4/.m4v/.mov/.mkv/.webm`; beyond that the stream is killed and the file failed. Those caps are **constants, not config**.

### 2.4 Hole policy ("damage policy")

No `damage_policy` key exists [SRC grep, whole repo]. The equivalents:

- Tolerance: `health.acceptable_missing_segments_percentage` (0-100, clamp, `accessors.go:128-141`). Semantics 2.1.
- Caps (constants): `MaxPadRunSegments=4`, `MaxPadTotalSegments=64`, `MaxPadFileBytesRatio=0.02`, `ProjectionMinHits=8`, `ProjectionMargin=2`. Declared-gap archive sets get double the total cap (128).
- Verdicts: clean / degraded / failed / unknown (`holes.Verdict`).
- "max_missing" does not exist; "retries" for the fast-fail probe are hard-coded; health uses `health.max_retries`; repair uses `health.repair.max_repair_retries`.

### 2.5 SABnzbd-compat endpoint

Mounted at `/sabnzbd` (`internal/api/server.go:188`). Keys: `sabnzbd.enabled` (false), `complete_dir`, `categories[]` (name/order/priority/dir), `download_client_base_url`, `history_retention_minutes` (10080), `delete_guard_max_folders` (50) and `delete_guard_window_minutes` (10; negative disables), `fallback_host` / `fallback_api_key` (send failed imports to a real SABnzbd). Failed imports are kept on history page 1 (`start=0`) so Sonarr/Radarr (default history limit 60) see the failure and blocklist (#993). Recommended: keep defaults; set `fallback_host` only if you want a real SAB as last resort.

### 2.6 Arrs queue cleanup

Keys: `arrs.enabled` (false), `max_workers` 5, `queue_cleanup_enabled` (true per sample), `queue_cleanup_interval_seconds` 10, `queue_cleanup_grace_period_minutes` 5, `queue_cleanup_max_failures` 0 (breaker off), `queue_cleanup_rules[]`.

Behavior [SRC `internal/arrs/worker/stuck_cleanup.go`]: only acts on queue items owned by AltMount's download client, with `trackedDownloadStatus == warning` and a message matching an enabled rule (case-insensitive substring), after the grace period. Actions: `remove`, `blocklist`, `blocklist_search`. Ghost entries (already imported, or source path gone) are removed immediately, never blocklisted, never counted. Default rules blocklist+search on: `Sample`, `is not a valid video file`, `No files found are eligible`, `Found archive file`, `unsupported extension`, `potentially dangerous file`, `Found executable file`, `Unable to parse file`, etc.; remove-only on "Not an upgrade", "already imported", etc.; transient rules disabled.

The breaker (`HandleImportFailure`, `import_failure.go`) counts failures per episode/movie across re-grabs and, at the threshold, unmonitors the target and removes with blocklist-without-search. **Recommended: `queue_cleanup_max_failures: 3`** [INF] to cap the dead-release loop that likely generates much of your 532/day.

### 2.7 PAR2 repair (relevant to fast-fail)

`par2_repair.enabled` false (beta), `repair_on_import` false, `arr_first` true, `max_repair_ratio`, `max_memory_mb`, `max_concurrent_jobs`, `max_connections`, `min/max_release_size_mb`, `max_patch_store_mb`, `patch_dir`. When on, a damaged RAR set with PAR2 defers instead of failing (`fastFailOutcome`). Does not help a single-mkv release (no archive set).

### 2.8 Names you asked about that do not exist at HEAD [SRC]

`damage_policy`, `max_download_workers` (removed 2026-02-11, #283), `max_range_size` / streaming chunk size (removed 2025-12-22), `max_connections_for_health_checks` (migrated to `max_concurrent_segment_checks`), per-feature padding caps, `max_missing`. If your `config.yaml` has any of these they are ignored or migrated; check the file against `config.sample.yaml`.

---

## 3. Corruption and malware safety

### 3.1 What AltMount does [SRC]

| Threat | Behavior | Evidence |
|---|---|---|
| Executables (`.exe .scr .bat .lnk .msi`) | **No explicit blocklist, no AV.** Only protection is the `allowed_file_extensions` whitelist: anything not listed is skipped at import for regular files and for files inside archives. **Empty list allows everything.** Default list has no executables. The whitelist also always passes subtitles/images/`.nfo` only if they are in the list when a list is given | `utils/file_validation.go:51-84`; archive aggregators receive `AllowedFileExtensions` (`archive/rar/aggregator.go:125`) |
| Fake/obfuscated extensions | Filename chosen by priority (PAR2 > subject > yEnc header); for obfuscated names, extension corrected from magic bytes **only to `.rar` or `.7z`** (`fileinfo.go:163`). Nothing renames an `.exe` named `movie.mkv` | `fileinfo.go` |
| Content not video, named `.mkv` | Only `import.verify_content` / `health.verify_content`: 512-byte signature check via `mimetype.Detect` plus MPEG-TS/PS sync heuristics, for known video/audio extensions, excluding names containing "sample". Header only; says nothing about the rest of the file | `contentverify/probe.go`, `fileinfo/mediasignature.go`, `detector.go:142` |
| Password-protected RAR | NZB `password` meta is passed to rardecode (`rar/processor.go:167-173`); AES keys extracted and decrypted on the fly. Wrong or missing password => analysis error (`ErrBadPassword`/`ErrArchiveEncrypted` are treated as structural). **Compressed (non-store) RARs are unsupported** ("Compressed or encrypted RARs are not supported", `rar/processor.go:201`), which incidentally prevents hidden payload inside compressed archives | source |
| Sample files | Dropped if `filter_sample_files` (true), name matches `(^|[^a-zA-Z0-9])(sample|proof)([^a-zA-Z0-9]|$)` and size <= 200 MB | `file_validation.go:14-23` |
| AV / virus scanning | **None** (`grep -ri clamav\|virus\|malware` finds nothing) | |
| Truncated or damaged video | Fast-fail (availability), yEnc CRC on read, hole caps, health checks | sec. 1-2 |

### 3.2 What Sonarr/Radarr add

- [SRC] AltMount's default cleanup rules react to *arr status messages `potentially dangerous file` and `Found executable file` with blocklist+search. That implies the *arr emits them, but see below.
- [WEB, weak] Sonarr 4.0.12+ (and Radarr 5.x) added a per-indexer "Fail Downloads" option with **Executables** and **Potentially Dangerous** categories (PR #7397 referenced in forum threads). Forum reports say it is evaluated when the *arr inspects the finished download's file list, `.lnk` and `.zipx` handling has been inconsistent, and a thread notes "Sonarr doesn't know what the file is until it's downloaded". Source pages: forums.sonarr.tv threads 40799 and 39073, and r/sonarr posts. I could not open wiki.servarr.com (fetch blocked) so exact extension lists and the per-version behavior are **[UNK]**.
- "Reject Blocklisted Torrent Hashes" is a torrent-indexer setting [INF from its name; not verified]; irrelevant for Usenet.
- Custom Formats only score release **title/metadata** text. A regex for `exe|scr` on the title helps only against obviously named releases [INF].
- I found no "Unwanted file" feature in either *arr [UNK].
- With AltMount, the *arr sees only files AltMount exposed. If the whitelist excludes executables they never appear on the mount, so the *arr-side check is a second line only for names that pass the whitelist.

### 3.3 Recommended layered defense

| Layer | What | Where | Cost | Catches | Misses |
|---|---|---|---|---|---|
| (a) Whitelist | Keep `allowed_file_extensions` as media-only; add nothing executable; never empty. Add `.srt .ass .sub .idx` only if wanted. Keep `filter_sample_files: true` | AltMount config | Zero | Outright `.exe/.scr/.bat/.lnk/.msi/.zip/.arj`, samples | An `.exe` renamed `.mkv` |
| (a2) Signature gate | `import.verify_content: true`, `health.verify_content: true` | AltMount config | 1 article per file (~750 KB), 15 s timeout, 1 retry | Renamed non-video payloads (PE `MZ`, zip, text) at the head | Mid-file garbage; polyglot files with a valid MKV/MP4 header |
| (b) ffprobe | After import, for the new virtual path via the mount: `ffprobe -v error -show_entries format=format_name,duration:stream=codec_name,codec_type -of json file`; require container in {matroska, mov/mp4, avi, mpegts}, >= 1 video and 1 audio stream, duration within ~15% of expected runtime, bitrate sane; reject a "video" with no streams | A sidecar script/service triggered from the *arr "Connect" webhook (On Import) or a post-import poll of AltMount's API, not inside AltMount | 1-3 s, reads ~1-5 MB from the start (+ MKV Cues/tail seek, a few more articles). Uses priority-lane connections | Container/codec mismatch, empty or truncated container, weird codecs the player cannot decode | Corruption beyond the header; mid-stream gaps |
| (c) Decode window | `ffmpeg -v error -xerror -ss <T> -t 20 -i file -map 0:v:0 -f null -` at 2-3 offsets (10%, 50%, 90%) | Same sidecar, run for new imports only, not library-wide | ~20 s of media per probe: roughly 10-60 MB at typical 4-20 Mbps, up to ~300 MB for 80 Mbps remux; seeks cost a new reader each | Mid-file article loss beyond hole caps, bad CRC, broken GOP, wrong codec profile; also proves seeking works | Whole-file coverage (a 3-window test samples ~1-3%) |
| (d) ClamAV | `clamdscan` (ClamAV container exists on the NAS) on **non-media artifacts only**: leftover small files, `.nfo`, and anything that survives the whitelist but is not video; optionally the first 25 MB of a file | Sidecar on the NAS | Scanning a 20 GB mkv through the mount means downloading it: do **not**. clamd INSTREAM default max ~25 MB, `MaxFileSize` 100 MB, `MaxScanSize` 400 MB [INF, from ClamAV defaults, not verified here] | Known malware signatures in small payloads | Anything inside video streams (unlikely vector); zero-day |

Ordering [INF]: (a) and (a2) catch the realistic threat (disguised or extra executables) at essentially zero cost and need no new infrastructure; (b) is cheap and worth running on every new import; (c) is worth it only for flagged cases or a nightly sample of recent imports; (d) is low yield for video-only whitelisted content, so run it on a schedule against the small-file/sidecar bucket and on any file whose extension is outside the whitelist if you ever relax it.

---

## 4. What to do next (ordered)

1. Record the AltMount build date. If older than 2026-09-05, pull a current image: this alone should remove timeout- and 502-driven rejections.
2. Set `log.level: debug` for one day. For each "failed" import, classify: `judged the release dead` / `hedged fast-fail STAT answered ... error=nntp: 430` / `inserted gap placeholders` / `inconclusive`.
3. STAT all segment IDs of one "healthy but rejected" NZB (not 40; all ~570) and compare `<segment number>` list with the subject `(1/N)`.
4. Decide `acceptable_missing_segments_percentage` (0 vs 0.5 vs 2) knowing it governs import and health together.
5. Turn off `health.check_all_segments` (keep 5%); add a backup Usenet provider on a different backbone; set `arrs.queue_cleanup_max_failures: 3`; enable `import.verify_content` and `health.verify_content`; enable the segment cache disk tier.

## 5. Limits of this research

- Read static source only; nothing was run against Newshosting, and the running version and live `config.yaml` were not available.
- Web access to `wiki.servarr.com` was blocked, so the Sonarr/Radarr section rests on forum/Reddit snippets and AltMount's own default rules.
- ClamAV limits and ffprobe/ffmpeg cost figures are from general knowledge, not measured on this NAS.
- `nntppool` was read at v5.0.0 as pinned by HEAD; v0.3.2 may pin an older nntppool with different error mapping.
