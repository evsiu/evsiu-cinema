# Import -> Jellyfin "ready" delay: investigation (2026-11-03, read-only)

Status: investigation notes, uncommitted. Nothing was deployed, restarted, deleted or reconfigured. Times are MST (UTC-7) unless marked Z; 19:48:57 MST = 02:48:57Z.

## 3-line summary
1. The "5.5 min / 2m42s" is the **verify sweep timer** (5 min interval, first tick 2 min after BFF start), not Jellyfin work. It does not gate the UI (VERIFY_MODE default `dry`; in `on` an unverified file younger than 15 min still counts as available).
2. Jellyfin itself is **blind to the AltMount FUSE mount** since the 19:41:52 restart: its bind of `/mnt/apps/appdata/evsiu-ondemand/mount` is `rprivate` and was taken 0.2 s after rclone started, so it holds an empty directory. Every ondemand library file is a symlink into that path, so Jellyfin sees broken links and never adds the episode. The library monitor fires on time (15 s) but finds nothing.
3. Smallest fix: make Jellyfin's bind `rslave` (as Sonarr and the BFF already have) and start it after rclone is healthy; then restart Jellyfin once. Optional BFF guard below.

## Timeline

| Local (MST) | Z | Event | Source |
|---|---|---|---|
| 19:41:52 | 02:41:52 | rclone, altmount, sonarr, jellyfin all (re)start together (host/VM restart). Jellyfin starts 0.18 s after rclone | `docker inspect` StartedAt |
| 19:42:34 | 02:42:34 | Jellyfin finished boot ("Daily trigger" lines), `Watching directory /media/tv` | jellyfin log |
| 19:45:24-19:47:45 | | Live TV "Refresh Guide" task (2m21s), ended before E12 import | jellyfin TaskManager |
| 19:48:45.7 | 02:48:45 | Sonarr searches E12 | sonarr debug |
| 19:48:49.0 | 02:48:49 | Report sent to AltMount | sonarr |
| 19:48:54.1 | 02:48:54 | `Import failed, path does not exist...` (race) | sonarr |
| 19:48:57.2 | 02:48:57 | **E12 imported** (symlink created, mtime 19:48:57.246) | fs / sonarr |
| 19:49:12.5 | 02:49:12 | Jellyfin LibraryMonitor "will be refreshed" (15.3 s after import) | jellyfin |
| 19:49:12 -> now | | Jellyfin log: no further line for this series, no error. E12 never appears in Jellyfin's DB | jellyfin log, jellyfin.db |
| 19:53:55 (approx) | 02:53:55 | Verify sweep tick (every 5 min from BFF start 02:41:5x) | derived |
| 19:54:35 | 02:54:35 | verify "pass" for E12 (file probe + 3 decode windows, about 40 s) | BFF log (per caller) |
| 20:06:49 | 03:06:49 | Sonarr searches E13; grab 20:06:52.7 | sonarr |
| 20:06:57.7 | 03:06:57 | Import failed, path does not exist (race, +5.0 s after grab) | sonarr |
| 20:07:00.4 | 03:07:00 | **E13 imported** | fs / sonarr |
| 20:07:15.5 | 03:07:15 | LibraryMonitor "will be refreshed" (+15 s) | jellyfin |
| 20:07:38 | 03:07:38 | BFF container restarted (new deploy) | docker logs |
| 20:08:23 | 03:08:23 | BFF's own 45 s post-start rescan (`refreshLibraries` movie+tv), app.ts:629 | code |
| 20:09:22 | 03:09:22 | Sonarr imports S01E01 into the same season folder | fs |
| 20:09:37.9 | 03:09:37 | LibraryMonitor refresh again (the E01 file, not E13) | jellyfin |
| 20:09:38 | 03:09:38 | BFF first verify tick = start + 2 min (verify.ts:449) | code |
| 20:09:42 | 03:09:42 | verify "pass" for E13 (2m42s after import) | BFF log (per caller) |

Verify arithmetic: E12 import 19:48:57 sits just after a tick (about 19:48:55; file also younger than minAge 30 s), so it waits for the next one (about 19:53:55) and is checked about 40 s -> 19:54:35. E13: BFF restarted 20:07:38, first tick +2 min = 20:09:38, pass 20:09:42. Both match with no Jellyfin involvement.

## Evidence for the dominant cause (Jellyfin cannot see the FUSE mount)

- `docker inspect ix-jellyfin-jellyfin-1`: `/mnt/apps/appdata/evsiu-ondemand/mount` -> same path, **Propagation=rprivate**. Sonarr and evsiu-cinema have the same bind with **rslave**; rclone has rshared.
- Inside Jellyfin: `ls /mnt/apps/appdata/evsiu-ondemand/mount` is empty; `stat -L` on the E01/E11/E12/E13 symlinks fails (ENOENT). On the host and in Sonarr the same targets resolve (E12 target 329 405 352 bytes).
- Jellyfin API now: series "Avatar: Seven Havens" has 0 episodes; `jellyfin.db` holds 1 episode row in the whole library. E11 (imported 00:16) is also gone. Earlier today at 17:24:06, one second after the 17:23:42 restart, Jellyfin logged `Removing item` for the ondemand episodes "Battle of the Ruins" and "The Pants Tent": the same blind-after-restart effect.
- No `Removing item`/error is logged for E12/E13 after 19:42, i.e. Jellyfin simply skipped the dangling links.
- Not proven: whether `episodeBySE` returned the episode at any time (the BFF logs of the E12 instance are gone, the INF log has no "item added"). If the UI showed Ready, it came from a path other than Jellyfin's item list (or a cached index); worth checking `/api/status` responses next time.

## Other suspects, ruled out or minor

| Suspect | Finding |
|---|---|
| FUSE first read / ffprobe | Warm numbers only (files were already read by verify): 64 KB head 1 ms, tail 1 ms, 1 MB mid 2-9 ms, ffprobe 0.11 s including `docker exec`. A cold segment is not measurable without touching new data; Sonarr grab -> symlink is already 8 s, which includes AltMount fetching headers. Not dominant. |
| Jellyfin scheduled "Scan Media Library" | Did not run in either window (not in TaskManager log all day; interval 12 h). Only the Live TV "Refresh Guide" runs, about 2.5 min every 15-25 min (17:38, 19:33, 19:47, 20:14). It ended 3 min before E12 import and started 2 min after E13 pass, so it did not block either. It is a plausible occasional blocker (library refresh is serial); avoid by not importing during it, or move its schedule. |
| Library options | Lean (no trickplay/chapters), nothing slow found. LibraryMonitor delay is 15 s (log gap import -> "will be refreshed"). |
| Sonarr "path does not exist" race | Real but cheap: E12 failed at +5.1 s after grab, imported at +8.2 s; E13 failed +5.0 s, imported +7.7 s. Sonarr's tracked-download poll sees AltMount's "completed" before the folder is visible under `/media/.altmount/completed/tv`, retries on the next pass (about 3 s). Total cost about 3 s, one Error line each. 14 such lines in the retained logs. Cosmetic; no fix needed. |
| BFF triggerScan/refresh load | Outbound calls are not logged, so counts are derived from code. `scanImportedEpisode` (catalog.ts:1519): at most one `refreshItem(series)` per 8 s per series while Sonarr says "importing" and Jellyfin lacks the episode. Prepare screen polls `/api/status` about every 3 s (BFF log), so about 7 refresh calls/min per watched series. `triggerScan` (whole TV library refresh) at most every 10 s per kind, from the title poll (catalog.ts:1413). Plus rescan 45 s after every BFF start, then every 30 min (app.ts:629). While Jellyfin is blind this loop never terminates, so a stuck "importing" screen keeps queuing refreshes indefinitely. Jellyfin refreshes are queued serially, so these can stack behind the Guide task but are not the cause of the 5 min. |

## Recommended change (smallest, safe)

1. Config (the real fix): in the Jellyfin app's storage for `/mnt/apps/appdata/evsiu-ondemand/mount`, set bind propagation to `rslave` (TrueNAS custom-app/compose: `bind: { propagation: rslave }`, or `:ro,rslave` in short syntax). Then restart Jellyfin once and run a library refresh so the ondemand items are re-added. Check afterwards: `docker exec ix-jellyfin-jellyfin-1 ls /mnt/apps/appdata/evsiu-ondemand/mount` must list `tv`, `movies`.
2. Ordering: make Jellyfin (and Sonarr/Radarr/BFF) start only after `evsiu-rclone` is healthy (compose `depends_on: condition: service_healthy`, or a boot-time script), so a restart can never snapshot an unmounted path. rslave alone fixes the "mounted later" case on its own.
3. Optional BFF hardening (not done): a canary in `mount-guard.ts` that compares the entry count of the ondemand mount as Jellyfin sees it (any known symlink target via a Jellyfin `/Items` path lookup, or a periodic `ls` through `docker exec`) with the host's, and surfaces "Jellyfin cannot see the NAS mount" instead of an endless "importing"; and stop `scanImportedEpisode` after N (about 6) fruitless attempts per episode.
4. Verify gate: if the verify delay matters anywhere user-visible, run an immediate verify of a single new file on import (Sonarr webhook) instead of waiting for the next 5-minute tick; today it only matters for logs/audit because VERIFY_MODE is `dry`.

Expected result: with Jellyfin able to resolve the links, the path is Sonarr symlink (t0) -> monitor refresh (+15 s) -> item added (a few seconds, no ffprobe-heavy options) so "ready" in about 20-30 s; the BFF's own `refreshSeries` poll could bring that to about 8-10 s.

## Not verified / limits
- I could not time a real Jellyfin add because Jellyfin is blind right now and I was not to restart or change it. Re-measure after the fix with a fresh episode (watch `DateCreated` on the new Jellyfin item vs the symlink mtime).
- Jellyfin INF logging has no "item added" line; enable Debug for `Emby.Server.Implementations.Library` temporarily if finer timing is needed.
