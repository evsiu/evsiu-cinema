# Pipeline assessment: is the loading screen accurate? (2026-11-05)

Branch `pipeline-assess`, based on the live deploy `e8fe963`. Code read: `server/src` (catalog, routes8, prepare-track, prepare-timings, prepare-gate, ready-probe, release-prefilter, arr-events, episodeget, research), `shared/` (prepare-stage, prepare-eta, prepare-budget), `web/src/player/PrepareView.tsx` (read only). No live NAS was available: every number below is either quoted from a document that measured it, or marked **unmeasured**.

## In 3 lines

1. The server knows far more than the screen shows: stage, retries, source, indexers, the arr queue's bytes. The bar ignores most of it and draws `(step + 0.4) / 5`, which jumps backwards when a download is first measured and sits at 100% for the last 15 to 30 s.
2. Nothing in the repo measures per-stage time on the real NAS yet. The tracker's "about 30 s left" is a countdown from a hard-coded 45 s / 75 s default: it is a guess shown as a number.
3. Done here (server + shared, no UI): an additive payload (`stageId`, `sub`, `queue`, `retries`, `source`, `indexers`, `items`, `idleMs`), a pure monotonic model with a stall detector (`shared/prepare-progress.ts`), weights from the persisted timings (`GET /api/prepare/weights`), and Cancel now also clears AltMount's own queue.

## Contents (each section is short)

* [1. Stage map](#1-stage-map)
* [2. What is measured, what is not](#2-what-is-measured-what-is-not)
* [3. Where the screen lies today](#3-where-the-screen-lies-today)
* [4. The honest model](#4-the-honest-model)
* [5. The payload](#5-the-payload)
* [6. Cancel audit](#6-cancel-audit)
* [7. Gaps ranked by user impact](#7-gaps-ranked-by-user-impact)
* [8. Plan (checklist)](#8-plan-checklist)
* [9. For the UI agent](#9-for-the-ui-agent)

---

## 1. Stage map

```
 request -> adding -> searching -> chosen -> fetching -> importing -> library -> verifying -> READY
   BFF       arr        indexers    grab      AltMount     arr          Jellyfin    ready       Jellyfin
   call      add        (hedged,    (push /   queue +      import       refresh     probe       lists it
             monitor    ladder)     release)  fast-fail    (symlink)    + monitor   (<= 8 s)
                                       ^          |
                                       +-- copy failed: blocklist, search again (retry) --+
```

The ids are `PrepareStageId` in `shared/types.ts`. Time per stage is in section 2.

### Episode (Sonarr direct: `POST /api/request {episodeId}` -> `catalog.getEpisode`)

| Stage | Signal source | Failure and retry |
|---|---|---|
| request | the POST itself: 15 s coalescing, kids/quota checks, TMDB -> TVDB id | 429 daily Get budget, 404 no TVDB id, 502 Sonarr refused (budget given back) |
| adding | `POST /series` (monitor none) if new, `PUT /episode/monitor` (inside the POST, no separate signal) | Sonarr down -> 502 |
| searching | Sonarr `/command` (EpisodeSearch queued/started, message "N active indexers"), `/health`; prefilter: hedged per-indexer search (2.5 s deadline), triage (NNTP STAT), ledger push | 0 reports -> `no-release` after 30 s; ladder rungs (alt titles, year +/-1, soft-rejected, pack, anime) then honest `notFound` at about 30 s and retries at 2 min, 10 min, 1 h; indexers down -> `indexers-down` (stalled) |
| chosen | Sonarr history `grabbed`, queue row appears (lags the client by seconds) | grab refused -> falls back to EpisodeSearch |
| fetching | Sonarr queue `size/sizeleft/timeleft`; AltMount SAB queue (new: position, mb/mbleft); AltMount history watcher (400 ms) and the arr webhook wake the status long-poll | AltMount fast-fail (STAT check, 15 s wall budget) -> `downloadFailed` -> blocklist -> the arr searches the next copy (**retry: the stage goes back to searching**); AltMount down -> `downloader-down` (stalled) |
| importing | queue `trackedDownloadState` importPending/importing; `RefreshMonitoredDownloads` kick | import blocked (`import-blocked`, stalled), Sonarr "path does not exist" race (retries about 3 s later) |
| library | `episodeBySE` on Jellyfin; `scanImportedEpisode` (refresh the show, throttle 8 s, lifted on the import webhook); targeted poll every 300 ms | Jellyfin blind to the FUSE mount (see 3 Nov doc): never appears, the screen loops on "importing"; `libraryGap` message after 6 tries |
| verifying | Ready probe: 3 ranged reads through the mount, cap 8 s, fail open | bad read -> heal path, `replacing` field, back to searching |
| ready | Jellyfin lists the episode | AltMount health repair later deletes the file -> `replacing` |

### Movie (Seerr: `POST /api/request` -> `seerr.createRequest`)

| Stage | Signal source | Difference from an episode |
|---|---|---|
| request | Seerr `POST /request` | quota 403, already requested 409 is fine |
| adding | Seerr hands the film to Radarr; the BFF shows "Waiting for Radarr to pick it up" for up to 3 min | the code comment says "within a minute or two": **unmeasured**. Opt-in `RELEASE_PREFILTER_MOVIES` looks at 0.6 s then every 1.2 s |
| searching .. importing | as above, Radarr `/queue?movieIds=`, `/history/movie` | none |
| library | `fastMovieLookup`: scan the movie library now, look the film up by name + year at most every 3 s; the Radarr webhook lifts the throttle | before the fast path the film became Ready 95 s after the import |
| ready | Jellyfin lists the film | `proven` source check can short-cut to Ready |

### Season and whole show (Seerr: `seasons` or `'all'`)

Same stages as a movie, but through Sonarr and many episodes:

* Ready is `availabilityFromSeerr(..., inLibrary)`: as soon as the series exists in Jellyfin and Seerr says partially available the event is `ready`. That is the first episode that imports, not every episode and not necessarily the one Play will start (**unverified**: `playOnce` throws "No episodes on the NAS" if the series row exists with none).
* Episodes queue behind each other in AltMount (imports are serial). A whole-show request puts the episode you will watch in a line with every other episode (**unmeasured**; there is no priority).
* `items` in the payload now says how many episodes are queued / imported / failed in the request.
* Cancel for a season does not withdraw the Seerr request; for a show it does only when nothing of the show is in the library (section 6).

---

## 2. What is measured, what is not

### Measured (quoted, with the source)

| Fact | Value | Source |
|---|---|---|
| Sonarr grab -> symlink imported | 8.2 s and 7.7 s (2 episodes, includes a 5 s "path does not exist" race, retry about 3 s later) | `docs/notes/jellyfin-add-delay-2026-11-03.md` |
| Import -> Jellyfin's own library monitor fires | 15.3 s and 15.5 s | same |
| Slow adds of 4 Nov | S01E02 61 s, S01E03 113 s, Spider-Man: Brand New Day Ready 107 s after a 12 s server job | `docs/notes/prepare-pipeline-2026-11-05.md` |
| Walking dead releases | 45 to 49 s per episode | same |
| Same release grabbed and blocklisted twice | 2 x 3 to 8 s | same |
| A good release waiting behind a synthetic AltMount job | 53 s | same |
| Film Ready after the arr import (before the fast path) | 95 s | same |
| AltMount rejected a healthy release | in about 9 s (fast-fail) | `docs/altmount-pipeline-research.md` |

### Bounds asserted by tests (fakes, not NAS measurements)

Hedged search deadline 2.5 s; a dead top release skipped in under 1.5 s (triage); Play after resolve-ahead grabs with no search in under 400 ms; arr event wakes the long-poll in 250 ms to 2 s (never over 3 s); first-fault replace under 1.5 s; film found at the first poll after the 3 s throttle; ladder not-found at about 30 s. Config caps: Ready probe 8 s (`READY_PROBE_CAP_SEC`), AltMount fast-fail wall budget 15 s.

### Unmeasured (say so on screen: no number)

* Searching time on the real indexers after the hedged search; time to `chosen`.
* The AltMount queue wait and its import time per release (the arr reports `size/sizeleft`, but whether AltMount fills them with anything useful is **unknown**: the phase 2 doc says a usenet "download" completes almost instantly).
* Seerr -> Radarr/Sonarr hand-off time.
* Per-stage p50/p95 over the last 30 days: they exist on the live NAS (`GET /api/admin/prepare-timings`, `scripts/prepare-replay-ab.mjs`) and are not in this repo. **First action of the plan: export them.**
* The tracker's `typicalSec` defaults (movie 75 s, episode 45 s) are constants in `prepare-track.ts`, not measurements, until 3 finished ones have been recorded (`typicalFrom: 'history'`).

The seed weights in `shared/prepare-progress.ts` apportion those two defaults over the stages; only `fetching` 8 s (episode), `library` 15 s and the `verifying` cap 8 s are anchored in the table above. They are flagged `from: 'seed'` and **never produce a time left**.

---

## 3. Where the screen lies today

Ranked by how wrong the user is made to feel. All from reading `PrepareView.tsx` and the server code (no change made to the UI).

| # | What | Why it is wrong |
|---|---|---|
| 1 | `progress = (activeIdx + 0.4) / (steps - 1)` when nothing is measured | A fixed share per step, regardless of how long a step takes. Values: requested 8%, searching 28%, found 48%, mounted 68%, library 88%. The long stages (searching, library) look short and the quick ones look long |
| 2 | `m.measured ? m.fraction : step arithmetic` | When a download is first measured at 2% the bar goes from 48% **back to 2%**. A non-monotonic jump |
| 3 | `if (activeIdx >= mounted) m = {fraction: 1}` | At "Connected" the bar is **100%** and stays there through "Added to your library" and "Ready" (15 to 30 s: the 15 s Jellyfin monitor alone). Over-reports |
| 4 | `etaSec = typical - elapsed` in `PrepareTracker.observe`, shown as "about 30 s left" | Counts down from a **default** (45 s / 75 s, `typicalFrom: 'default'`). The UI shows it with the same confidence as a measured time. It also vanishes without notice when elapsed passes the default |
| 5 | The server `progress` (0.18, 0.28, 0.3 + 0.55 x pct, 0.9, 0.92) is monotone but unused by the bar | The better signal is thrown away; it also has its own gaps (0.18 for every search, 0.2 for a retry search) |
| 6 | Retry: a failed copy -> stage `failed-download` / `searching` | `step` is clamped forward by the tracker, so the label keeps saying "Source found" while the arr is searching again; `retries` is not sent |
| 7 | No stall signal except the server's `stalled` flag and `prepareVerdict` (3 / 5 / 4 min budgets) | A stage can be quiet for minutes before "Taking longer than usual". The Jellyfin-blind-mount case never flags |
| 8 | The Ready probe runs inside the last status request (up to 8 s) | The screen is silent for up to 8 s after the file is in Jellyfin; no `verifying` state exists |
| 9 | Transient `step: 'failed'` ("isn't fetching this one right now · it's back to Get", arr truth cache) | The tracker treats it as finished: `gate.end`, the timing record closes as failed, then later polls continue without a record |
| 10 | Long-poll signature `step|progress|message` | A change in sub-progress or queue position does not wake a held request (up to 3 s late) |

---

## 4. The honest model

`shared/prepare-progress.ts` (pure, no clock of its own, unit tested). Rules:

1. **Forward only.** The held fraction never decreases. A retry, an earlier stage id or a smaller reading sets `retrying`, not a smaller bar.
2. **Measured beats guessed.** `fetching` with `sub` (bytes) is drawn from `done/total` inside that stage's slice (`mode: 'measured'`). Every other stage creeps along `0.9 x (1 - e^(-t/typical))`, which never reaches the end of the stage on time alone (`mode: 'staged'`).
3. **Stall.** Nothing visible changed (stage, sub done, queue position, retries) for `max(floor, 4 x stage typical)` seconds, or the server flag is set: `stalled`, the creep stops and the time left is withdrawn. Floors: request 10, adding 25, searching 40, chosen 20, fetching 40, importing 25, library 40, verifying 15 s.
4. **Queue wait is not a stall** while the queue moves (`queue.ahead` is part of the change signature); the bar does not creep while waiting its turn.
5. **ETA only when earned.** From the measured download speed (`etaBasis: 'speed'`) or from finished preparations on this server (>= 3, `etaBasis: 'history'`). Seed weights: `etaBasis: 'none'`, the screen says "no estimate yet".
6. **Unknown mode.** No event, or a stage nobody can place: `mode: 'unknown'`, no fraction (the held one is kept).
7. **Slow.** A stage past `max(15 s, 2 x typical)` that still changes: `slow` ("taking longer than usual"), distinct from `stalled` ("nothing is moving").

### Weights

`weightsFromTimings(records, kind)` takes the finished `TimingRecord`s (replaced, restarted and probe-failed runs excluded; at least 3) and derives seconds per stage from the recorded offsets:

| Recorded offsets | Stage(s) |
|---|---|
| request -> search | adding |
| search -> sourceChosen | searching |
| sourceChosen -> grab | chosen |
| grab -> refresh | fetching (includes the arr's import start) |
| refresh -> ready | importing + library + verifying, split by the seed's shares (the offsets cannot separate them) |

`request` keeps its seed (not separable). Kinds: movie, episode (has `episodeId`), season/show (episode-kind record without one).

Seed seconds (episode / movie): request 1/1, adding 3/10, searching 8/17, chosen 2/3, fetching 8/17, importing 3/4, library 15/15, verifying 5/8 (sum 45 / 75 = the tracker defaults). **Only the anchored ones are measurements** (section 2).

### What the model gives at each stage

| Stage | Fraction | ETA |
|---|---|---|
| request, adding | creep inside a small slice | none |
| searching | creep, stops at the stall limit; `indexers`, `retries` explain it | none (unmeasured) |
| chosen | creep | none |
| fetching | **measured** when the arr/AltMount reports bytes; queue position shown when waiting | speed-based if two readings moved |
| importing, library, verifying | creep, capped at 99% | history only |
| ready | 1 | 0 |

A retry holds the bar and shows `retrying` with the count; the time left, when history exists, is recomputed from the stage the pipeline is really in (so it may rise, the bar does not fall).

---

## 5. The payload

All fields are optional additions to `PrepareEvent` in `shared/types.ts` (old clients ignore them; the existing fields keep their values). `/api/status/:id` and the per-episode status carry them.

| Field | Meaning | Source |
|---|---|---|
| `stageId` | current stage (not clamped forward; a retry says `searching` again) | `shared/prepare-stage.ts` (`STAGE_ID`), else derived (`stageIdFor`) in `PrepareTracker` |
| `sub` | `{kind:'bytes', done, total}` real reading | arr queue `size/sizeleft`; AltMount `mb/mbleft` when the arr row has none |
| `queue` | `{ahead, total}`: releases in front in AltMount's queue | new `server/src/pipeline/altmount-queue.ts` (SAB `mode=queue`, 1.5 s cache) |
| `retries` | copies that failed since the search began (30 min window, same as the on-screen sentence) | arr history `downloadFailed` |
| `source` | `{indexer, sizeBytes, group, protocol}`; never a URL, guid or key | queue row, else grab history `data` |
| `indexers` | indexers in the running search | search command message "N active indexers" |
| `items` | `{queued, imported, failed}` episodes of a season/show request | Sonarr queue + history (not for a single episode) |
| `idleMs` | ms since stage/sub/queue/retries last changed, by the server's clock | `PrepareTracker` (survives a re-opened screen) |

New endpoint `GET /api/prepare/weights` (any signed-in profile): `{movie, episode, season, show, seedBasis}`, each `{sec, from: 'history'|'seed', samples, totalP50Sec?, totalP90Sec?}`. Admin payload `GET /api/admin/prepare-timings` gains `altQueue` counters.

Kill switch: `ALTMOUNT_QUEUE=off` (needs `ALTMOUNT_URL` + `ALTMOUNT_API_KEY`, the same as the watcher). Without them the payload still carries everything the arr gives. The SAB slot field names are the SABnzbd API's and are **not verified against a live AltMount**; the parser tolerates missing fields and an unreachable AltMount is "nothing known".

---

## 6. Cancel audit

`POST /api/prepare/cancel` -> `catalog.cancelPrepare` (film / episode / season / show). Verified in `tests/contract/cancel.test.ts` (fake Sonarr/Radarr with the published OpenAPI specs; now also a fake AltMount SABnzbd API).

| Target | Search command | Queue row (arr) | Download client (AltMount) | Monitoring | Imported file | Seerr request | Covered by a test |
|---|---|---|---|---|---|---|---|
| Film | `MoviesSearch` deleted | deleted, `removeFromClient=true&blocklist=false&skipRedownload=true` (now asserted) | **new:** the ids of the queue rows and of the item's `grabbed` history (30 min) are deleted from AltMount's queue if it still lists them | Radarr movie unmonitored | deleted | withdrawn (this profile, pending/approved) | yes |
| Episode | `EpisodeSearch` deleted | deleted, same query | **new**, same | unmonitored | deleted | not applicable (Sonarr direct) | yes |
| Season | Episode/Season/SeriesSearch of the season | rows of the season's episodes and packs | **new** | unmonitored | deleted (imported within 24 h) | **not withdrawn** | yes |
| Show | all of the show | all | **new** | unmonitored | deleted (24 h) | withdrawn only when nothing of the show is in the library | yes |
| Library items | never touched (`kept`) | | | | | | yes |

Sweeps repeat the cancel every 4 s for about 48 s (the arrs re-search by themselves); the AltMount clean-up is part of each sweep.

### Gaps found

| Gap | Status |
|---|---|
| The download client was never contacted by Cancel: if the arr had not queued a fresh grab yet, or ignored `removeFromClient`, the import kept running in AltMount | **Fixed** (`AltMountQueue.remove`, only the cancelled item's ids; tests: client ignores the delete, grab not queued yet, a library episode's and other items' downloads untouched, AltMount absent) |
| The film queue delete query was not asserted | **Fixed** (asserted) |
| qBittorrent: no code path. Torrents are retired (usenet only, `usenetOnly` guards); if a torrent client came back, `removeFromClient` still covers it through the arr | By design, not tested |
| Season cancel leaves the Seerr request; a show with any episode already in the library does too | **Open**, medium: if the request is still pending it stays on the list. Server fix is small (withdraw the profile's request when every season of it is cancelled) but it needs a decision about partial shows |
| A season-pack queue row is shared by several episodes: removing it for one cancelled episode removes the pack from the client for all of them | **Open**, low (pack requests are rare; needs a check of the other episodes' state first) |
| `cancelEpisode` and `cancelMovie` read the arr queue with `pageSize 200` unfiltered | **Open**, low (a very busy queue could hide the row; the 48 s sweeps and the new history ids cover most of it) |
| Cancel does not clear `notFound` (the ladder's retry schedule) for the item | **Open**, low: only acts while someone polls, and the item is unmonitored |
| The AltMountWatcher keeps the item `active` for up to 10 min (polls fast) | **Open**, harmless |
| The real AltMount behaviour on queue delete during an import is not verified | **Open**: live check needed |

---

## 7. Gaps ranked by user impact

| Rank | Gap | Impact | Fix | Status |
|---|---|---|---|---|
| 1 | Bar and "100%" arithmetic (section 3, items 1 to 3) | Every preparation shows a bar that jumps and sits full for 15 to 30 s | UI uses `nextProgress` | Model done; **UI is the other agent's** |
| 2 | Time left from unmeasured defaults | Users wait on a wrong number | Show a time only with `etaBasis` speed/history | Model done; UI needs to stop showing `etaSec` when `typicalFrom === 'default'` |
| 3 | No per-stage data from the real NAS | Weights are seeds | Export `/api/admin/prepare-timings` from the NAS, check `GET /api/prepare/weights` flips to `history` | **Open: needs the live NAS** |
| 4 | Jellyfin blind to the mount: infinite "importing" | Silent hang | `idleMs` + stall detector now flag it after about 60 s at `library`; the real fix is the `rslave` bind and the mount canary in the 3 Nov doc | Detector done; infra fix open |
| 5 | Retry shown as going on ("Source found") | Confusing | `retries` + `stageId` now in the payload | Payload done; UI |
| 6 | Whole-show request floods AltMount's serial queue; the first episode waits | Slow Ready for Play on a show | Request only the episode(s) to be played first, or season-by-season, then the rest; or a priority in the grab order | **Open**: needs a live measurement of the queue wait first (`queue.ahead` now measures it) |
| 7 | Ready probe silent for up to 8 s | Small | Make it async with a cached verdict and report `verifying` | **Open**, small |
| 8 | Transient `failed` closes the timing record and gate | Lost data, background jobs resume early | Ignore `failed` from the arr-truth path in `PrepareTracker` unless it repeats | **Open**, small |
| 9 | Long-poll signature ignores sub-progress | Up to 3 s late updates | Add `sub.done` bucket and `queue.ahead` to `sigOf` | **Open**, trivial |
| 10 | Cancel gaps (section 6) | Rare | listed there | partly fixed |

---

## 8. Plan (checklist)

Server and shared (this branch):

* [x] Additive payload on `PrepareEvent` (`stageId, sub, queue, retries, source, indexers, items, idleMs`)
* [x] `shared/prepare-progress.ts`: weights, monotonic fraction, stall detection, unknown mode, ETA basis
* [x] `GET /api/prepare/weights` from the persisted timings (seed flagged)
* [x] AltMount queue reader (position, percentage) behind `ALTMOUNT_QUEUE`
* [x] Cancel clears AltMount's own queue; film query asserted
* [x] Tests: `prepare-progress`, `prepare-payload`, `b14-cancel`, `c8-arr`

Next, in this order:

* [ ] 15 min: export `GET /api/admin/prepare-timings` from the NAS; run `weightsFromTimings` on it; replace the seed numbers and `SEED_BASIS` with the measured medians (and p90 for the stall floors)
* [ ] UI agent (section 9): use `nextProgress` for the bar, show the stage label from `stageId`, retries, queue position, source and indexer count; stop showing `etaSec` unless `etaBasis` is `speed` or `history`
* [ ] 30 min: ranks 7 to 9 above (probe state, transient failed, long-poll signature)
* [ ] On the NAS: verify the SAB queue field names (`curl '<altmount>/sabnzbd/api?mode=queue&output=json&apikey=...'`), and what AltMount does when a queue item is deleted mid-import
* [ ] Decide rank 6 after reading `queue.ahead` for a real show request
* [ ] Decide the Seerr withdrawal rule for season cancels

---

## 9. For the UI agent

```ts
import { nextProgress, seedWeights, type ProgressState } from '../../../shared/prepare-progress';

// once per screen: weights = await fetch('/api/prepare/weights') -> pick the kind (movie / episode / season / show)
// on every poll:
const { state, view } = nextProgress(prevState, { kind, now: Date.now(), event, speedBps: measure(stamps).speedBps }, weights);
// view.fraction (undefined = draw an indeterminate bar), view.mode, view.stageId, view.stalled / stallReason,
// view.retrying + view.retries, view.slow, view.etaSec only when view.etaBasis !== 'none'
```

* Keep `state` in a ref; it is the monotonic memory. A cancelled or finished preparation starts from `undefined`.
* `mode: 'staged'` should not look like a measured percentage (no "%" number); `mode: 'measured'` may.
* `event.sizeBytes / leftBytes` still exist; `event.sub` is the same reading in the new shape, and the AltMount one when the arr row lags.
* The stage labels are the UI's; the ids are `request, adding, searching, chosen, fetching, importing, library, verifying, ready`.

## Tests

* `tests/unit/prepare-progress.test.ts` (19): monotonic under retries and regressions, creep cap, queue wait, stall (quiet, reset, server flag, re-opened screen), unknown, ETA basis, slow, weights from timings
* `tests/unit/prepare-payload.test.ts` (11): detail from the arr (no URL/guid/key leaks), tracker `stageId`/`idleMs`, AltMount queue (position, cache, delete only listed ids, dead AltMount)
* `tests/contract/cancel.test.ts` (13, 4 new): removeFromClient query, client clean-up for film / episode / show, AltMount absent
* `tests/contract/arr.test.ts`: payload through `/api/status`, `/api/prepare/weights`

---

## Update 2026-11-06 (branch `zk-backlog`, see `docs/notes/backlog-zk-2026-11-06.md`)

* Gap 7 (Ready probe silent for up to 8 s): done. The status now says `verifying` / "Checking it plays" (progress 0.97, never Ready) while the probe runs in the background.
* Gap 8 (transient failures): done for *read errors* of Radarr / Sonarr / AltMount (last good state held, `degraded` + `stale`, backoff, bounded window, then a failure with a reason). A real `failed` from the arr-truth path is unchanged.
* Gap 9 (long-poll signature): done, `statusSig()` in `shared/prepare-stage.ts` (sub as whole percent, queue, stage id, retries, degraded), used by server and client.
* Seerr withdrawal on a season cancel: built behind `SEERR_WITHDRAW_ON_CANCEL` (off); rule decision open.
* Gap 6 (first episode waits behind the rest): built behind `PRIORITISE_FIRST_EPISODE` (off); decide after reading `queue.ahead` on the NAS.
* Plan item 1 (re-derive the seed weights): `scripts/derive-prepare-weights.ts` ready; needs the NAS export.
