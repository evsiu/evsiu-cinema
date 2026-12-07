# Prepare pipeline, phase 2 (2026-11-05)

Goal: near-instant at every stage, no quality loss, movies and shows including hard-to-find releases. Everything below is kill-switchable and
fails open (a switch off, or a dependency missing, gives the phase 1 behaviour). No live NAS was available: every number is a bound asserted by a
test against fake Sonarr / Radarr / Prowlarr / NNTP / AltMount / Jellyfin servers, not a measurement of the real thing.

## Stage budget, before and after

| Stage | Before | After (bound asserted in tests) | Test |
|---|---|---|---|
| Find a release | arr interactive search, one slow indexer decides (often 8 to 60 s) | per-indexer search by ID in parallel, hedged at 1.2 s, deadline 2.5 s, late results kept | hedged-search |
| Know the release is on the provider | found out after the download failed (minutes) | NNTP STAT triage before the grab, a dead top release is skipped in under 1.5 s | release-triage, release-prefilter |
| Nothing found | endless "searching" | alternate titles, year +/-1, soft-rejected, pack, anime rungs, honest not-found at about 30 s with a retry schedule | search-ladder (E03, E21, E22, E24, E25, E27) |
| Search + triage | on Play | before Play (resolve-ahead); Play then grabs with no search (`searchMs` 0, under 400 ms) | resolve-ahead |
| Download finished to arr knows | arr polls AltMount every 1 to 5 min | AltMount history watched every 400 ms while a request is active, `RefreshMonitoredDownloads` sent the moment the path is visible; Sonarr / Radarr webhook as the second route | arr-events, arr-hooks |
| arr imported to Jellyfin knows | series scan throttled to 8 s, 2 to 10 s status polls | direct refresh + a 300 ms targeted poll, the throttle lifted on import | catalog tests |
| Status to screen | 2 to 10 s poll | long-poll, woken by an event (held 250 ms to 2 s in the test, never over 3 s) | arr-hooks |
| First bad file | two playback faults, then a new search | one fault on a file under 30 min old, confirmed by the prober, then the next verified release from the earlier search, no new search (under 1.5 s) | first-fault-replace |
| Healer re-search | EpisodeSearch / MoviesSearch command | same prefilter + book first, command only when nothing is left | first-fault-replace |

## Knobs, kill switches, rollback

| Item | Switch | Other knobs |
|---|---|---|
| 1 triage | `RELEASE_TRIAGE` (see release-triage.ts) | `NNTP_TRIAGE_CONNS`, `TRIAGE_TOP_N`, `TRIAGE_TTL_HEALTHY_H` 6, `TRIAGE_TTL_DEAD_H` 24, `TRIAGE_TTL_UNKNOWN_MIN` 10 |
| 2 hedged search | `HEDGED_SEARCH=off` | `HEDGE_AFTER_MS` 1200, `HEDGE_DEADLINE_MS` 2500, `HEDGE_INDEXER_MS`, `HEDGE_PENALTY_SEC` |
| 3 ladder | `SEARCH_LADDER=off` | `LADDER_DEADLINE_SEC` 30, `LADDER_RUNG_SEC`, `LADDER_RETRY_SEC`, `LADDER_PACKS`, `LADDER_ALT_TITLES` |
| 4 events | `ARR_EVENTS=off` (hook extras), `ALTMOUNT_WATCH=off`, `STATUS_WAIT=off`, `JF_DIRECT_REFRESH=off` | `ARR_HOOK_MAX_BYTES` 65536, `ALTMOUNT_WATCH_POLL_MS` 400, `ALTMOUNT_PATH_WAIT_MS` 6000, `ALTMOUNT_PATH_MAP`, `JF_TARGETED_POLL_MS` 300, `SEERR_STATUS_TTL_MS` 2500, `LIBRARY_GAP_TRIES` 6 |
| 5 resolve-ahead | `RESOLVE_AHEAD=off` or `dry` | `RESOLVE_PER_PROFILE_MIN` 6, `_HOUR` 60, `RESOLVE_FRESH_MIN` 20, `RESOLVE_FAIL_COOLDOWN_MIN` 10, `RESOLVE_MAX_INFLIGHT` 2, `RESOLVE_KEEP` 4, budget `INDEXER_CAP_RESOLVE` (15 %) |
| 6 first-fault | `PROVEN_FAST_REPLACE_MIN=0`, `HEAL_VIA_PREFILTER=off` | `PROVEN_FAST_REPLACE_MIN` 30 |
| 7 canary | `CANARY=off` (default), `dry`, `on` | `CANARY_DELETE=on` (second key), `CANARY_EPISODE_TVDB/_SEASON/_NUMBER`, `CANARY_MOVIE_TMDB`, `CANARY_HOUR` 3, `CANARY_STAGE_TIMEOUT_S` 300, `INDEXER_CAP_CANARY` 20 |
| 8 retention | the three env values below | `KEEP_NEXT_EPISODES` 1 |

Rollback: set the switch, restart the BFF. Retention rollback: restore `JANITOR_FINISHED_GRACE_H=24`, `JANITOR_UNSTARTED_H=168`, `JANITOR_IDLE_H=72`.

## Ops settings (Sonarr and Radarr)

Settings, Connect, add a Webhook in each:

* URL `http://<cinema>/api/hooks/arr` (the BFF's address on the Docker network or LAN)
* Method POST, header `X-Evsiu-Hook: <ARR_WEBHOOK_TOKEN>` (the same value in the BFF's environment; `?token=` still works)
* Events: On Grab, On Import (Download), On Upgrade, On Series Add / On Movie Added, On Episode File Delete / On Movie File Delete, On Manual Interaction Required, On Health Issue
* The host allow-list (HTTP 421) does not apply to `/api/hooks/arr`, `/api/hooks/restart-guard` and `/api/hooks/keep-set` once `ARR_WEBHOOK_TOKEN` is set; they are token-authenticated, constant-time compared, body-limited. Every other route keeps the host check.
* AltMount watcher: needs `ALTMOUNT_URL` and `ALTMOUNT_API_KEY` (and `ALTMOUNT_PATH_MAP` if AltMount's paths differ from the BFF's mount).
* Restart guard for ops scripts: `GET /api/hooks/restart-guard` (same header) answers `allowed:false` while anyone streams or within 15 min of a playback report. Run it before restarting Jellyfin or the mount.
* Keep set for the external cleaners: `GET /api/hooks/keep-set` (same header); admin view `GET /api/admin/keep-set`.

## Retention (Msg C)

Final constants (`deploy/compose.yml` now carries them): finished grace `JANITOR_FINISHED_GRACE_H=2`, idle `JANITOR_IDLE_H=12` since last activity,
unstarted `JANITOR_UNSTARTED_H=24` after import, next episodes kept `KEEP_NEXT_EPISODES=1`. Only the active viewer's current item and the single queued
next are protected. A series with no file left, nothing protected and nothing downloading is removed from Sonarr (reason series-done). The ledger and
resume points are never deleted, so an evicted title that is requested again resumes at the saved position (test `retention`).
Guards: the janitor re-checks the shared keep set before every delete; the Maintainerr keep-tag sync reads the same set. Not guarded by design:
healer / verifier / proven demotes (repair of a broken file), user cancel of an episode, explicit admin `removeTitle`. The external cloud / NAS cleaner
is outside this repo and must read `/api/hooks/keep-set`.

## Tests and harness

`tests/unit/matrix.test.ts` is the E01 to E50 ledger: 29 cases are mapped to the titles of the focused suites (a meta-test fails if a title disappears)
and 11 are written out; 40 of 50 are covered. Not covered: E13 (executable named .mkv; needs AltMount or the verifier to read a body), E16 (second
provider), E28 (dub / language), E29, E30, E36, E42, E45 (the NNTP connection budget is checked, not the real provider's limit).
`scripts/prepare-replay-ab.mjs` compares two exports of `GET /api/admin/prepare-timings` (p50 / p95 per stage, failure rate, exit 1 when B is worse).
`GET /api/admin/prepare-timings` also returns `triage`, `events`, `hedge`, `resolveAhead` and `canary` (per-stage p50 / p95 once the canary has run).

## Risks and unverified

* No live NAS: AltMount history shape, webhook payloads from real Sonarr / Radarr, Jellyfin refresh timing and the canary's arr adapter are untested live.
* Resolve-ahead is client-driven: `LiveSource.resolveAhead(titleId, reason, episodeId)` exists, the screens must call it (the prepare-screen branch owns that UI).
* Triage NZB fetches cost indexer grabs (bounded by the budget consumers). Resolve-ahead uses Prowlarr only.
* Canary: start with `CANARY=dry`, then `on` without `CANARY_DELETE`, then add the second key. It never blocklists and only removes items it tagged and recorded itself.
