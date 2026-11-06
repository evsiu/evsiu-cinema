# Backlog zk (2026-11-06): pipeline honesty, dead channels, two opt-in switches

Branch `zk-backlog`, based on the live release `rel-zj` (4fa31ef). Nothing here is deployed. Read first: `docs/pipeline-assessment-2026-11-05.md` (gaps 6, 7, 8, 9 and the Seerr cancel gap), `shared/prepare-progress.ts`.

## In 3 lines

1. Preparing now has an honest **"Checking it plays"** stage, a transient Radarr/Sonarr/AltMount error **holds the last good state** instead of resetting or failing, and the long-poll signature sees **bytes and queue**.
2. A Live TV channel whose play or first segment fails its one retry is **down for 3 minutes**: the guide says "Unavailable right now" and a press answers at once instead of spinning.
3. Two behaviours are built but **OFF**: `SEERR_WITHDRAW_ON_CANCEL` and `PRIORITISE_FIRST_EPISODE`. Both need a decision from you (below). The seed weights are **not** re-derived: the real timings are not in this repo; a script does it on the NAS.

## Contents

* [1. Verifying](#1-verifying-checking-it-plays)
* [2. Transient arr failures](#2-transient-arrseerr-failures-hold-the-last-good-state)
* [3. Long-poll signature](#3-long-poll-signature)
* [4. Dead channels](#4-live-tv-dead-channels-b2)
* [5. Seed weights](#5-seed-weights-script-for-the-nas)
* [6. Seerr withdrawal on season cancel](#6-seerr-withdrawal-on-season-cancel-off)
* [7. Prioritise the first episode](#7-prioritise-the-first-episode-off)
* [8. Housekeeping](#8-housekeeping)
* [Decisions needed](#decisions-needed-from-you)
* [Not verified](#not-verified-needs-the-nas)

---

## 1. Verifying ("Checking it plays")

**Before:** the Ready probe (3 ranged reads through the mount, cap 8 s) ran inside the status request that was about to say Ready. The screen was silent for up to 8 s, and there was no state for it.

**Now** (`server/src/ready-gate.ts`, wired in `routes8.ts` `probed`):

```
 Jellyfin lists it -> probe starts (one per item, in the background)
        |
        +-- answers within READY_VERIFY_WAIT_MS (1200)  -> ok/slow/skip: Ready, bad: "replacing"
        |
        +-- not yet -> status says:  step library, progress 0.97,
                       stage / stageId 'verifying', message 'Checking it plays', no jellyfinId
                       next poll finds the verdict
```

* New `PrepareStage` `'verifying'` (`shared/types.ts`), `STAGE_ID.verifying = 'verifying'`, `STAGE_CAPTION` / `VERIFYING_MESSAGE` in `shared/prepare-progress.ts`. The model already had the `verifying` stage; now the server sends it.
* **Never a fake 100 %.** The payload progress is 0.97, the model caps every non-ready stage at 0.99, the item is not Ready and has no `jellyfinId` (nothing to play) until the probe passes.
* `PrepareView.tsx` (two lines only): the stage caption is `STAGE_CAPTION.verifying` while the stage id is `verifying`, and a `degraded` event shows the hint "Reconnecting to your NAS services". `web/src/fx` and the loader props are untouched.
* Admin `GET /api/admin/prepare-timings` -> `readyProbe.verifying { served, inFlight }`.

## 2. Transient arr/Seerr failures hold the last good state

**Before:** `ArrStatus.snapshot` swallowed errors on queue and history (`.catch(() => [])`). A 503 read as "nothing queued" (the status fell to "searching" / "no release"); a failed movie lookup skipped the overlay (progress jumped back to Seerr's coarser event). `AltMountQueue` returned `[]` on an error and cached that for 1.5 s, so the queue position vanished and came back on every blip.

**Now:**

| Layer | Behaviour |
|---|---|
| `ArrStatus.snapshot` (`arrstatus.ts`) | A core read (movie/series lookup, queue, history, episode row) that fails (timeout, connection, 4xx/5xx) **throws `ArrReadError`** ("unknown", not "empty"). Health and the running commands are *soft*: the last good answer for that URL is used for up to 5 min |
| `ArrDegraded` (`arr-degraded.ts`, used by `routes8.overlay`) | On a throw: serve the **last good event** (stage, progress, sub, queue kept) with `degraded: {source:'arr', since, reason, failsInSec}` and `stale: true`. The arr is asked again after **1, 2, 4, 8, 15 s** (then every 15 s); polls in between do not touch it |
| Bounded window | Failures lasting longer than `ARR_DEGRADED_FAIL_SEC` (default **120 s**) turn into `step: 'failed'` with the reason: "Sonarr hasn't answered for 2 minutes (Sonarr answered 503). Nothing was lost: try again in a moment." The progress it had is kept. The first good read clears it |
| `AltMountQueue` (`altmount-queue.ts`) | On an error the last good queue is served for up to 60 s (`ALT_STALE_MS`), asked again with a backoff (1.5, 3, 6, 12 s); the event gets `degraded: {source:'altmount'}` + `stale`. It never fails a preparation (it is a bonus signal). Cancel (`fresh`) ignores the backoff |
| `ArrTruth` (`arrtruth.ts`) | A failed rebuild keeps every previous verdict (also the file maps and release gates): no "back to Get" from a blip. The next attempt is due after 2, 4, 8 s ... (up to the TTL) instead of waiting the full 30 s |

New optional `PrepareEvent` fields: `degraded?: PrepareDegraded`, `stale?: boolean`. Old clients ignore them. Counters: admin payload `arrDegraded { held, failed, recovered, skippedReads, readErrors }` and `altQueue.degraded`.

Not changed (still true, see the assessment, gap 8): a *real* `failed` from the arr-truth path ("isn't fetching this one right now", `catalog.ts`) is still a failure; only read errors are now not mistaken for it.

## 3. Long-poll signature

`statusSig()` in `shared/prepare-stage.ts`, used by **both** the server (`app.ts`) and the client (`LiveSource.ts`), so they always agree:

```
step | progress% | message | stageId | sub as whole percent of total | queue ahead/total | retries | degraded
```

`sub` is bucketed to 1 % of its total, so a transfer that moves every second does not turn every held poll into an immediate answer; a 1 % change or a queue move does wake it. Old signature (`step|progress|message`) could not see the AltMount queue at all.

## 4. Live TV dead channels (B2)

(`B2` is in `claude/evsiu-master-task-list-2026-11-03.md` in the Project; I had no Project reader in this session, so I worked from the code: `shared/channel-health.ts` already flagged channels after two strikes, with a 10 min dead flag.)

Added `ChannelHealth.down()` (3 min default, `downMs`): **a request that already retried once and failed again** marks the channel down at once, without the two-strike rule, never doubling.

| Trigger | Retry | Then |
|---|---|---|
| `POST /api/play` -> 5xx (`catalog.play`) | once (`LIVE_PLAY_RETRY_MS`, 300 ms) | `down('play-500')`, answer **503 `channel_unavailable`** "This channel is unavailable right now. Try another channel, or try again in a few minutes." |
| first segment of a play 404/410 (`app.ts` live relay) | once (`LIVE_SEG_RETRY_MS`, 250 ms) | `down('segment-404')`, **503 `channel_unavailable`** (was 404, which hls.js retried) |
| a press while the channel is down | none | the same 503 **at once**, no play attempt, no spinner |

* The guide already greyed `dead` channels: the caption now reads **"Unavailable right now"** (was "Off air right now").
* `Player.tsx`: a live 503 on a *fragment* load is now treated like the manifest 503 (give up with "unavailable"), and the message says "unavailable right now".
* The flag lapses by itself after 3 min; a segment that arrives clears it at once. Known dead channel *DreamWorks Latin* (segment 404) is covered by the general rule, nothing is hard-coded.
* Tests: `b16-dead-channels.test.ts` (play 5xx twice -> down + 503 + instant refusal; first segment 404 twice -> down + 503; healthy feed untouched; ok clears), `zk-backlog.test.ts` (TTL, no doubling, guide marks).

## 5. Seed weights: script for the NAS

The real per-stage timings are **not in this repo** (they live in the NAS state DB, 30 days). I did not invent numbers: the seed in `shared/prepare-progress.ts` is unchanged.

`scripts/derive-prepare-weights.ts` (logic in `shared/prepare-weights-report.ts`, tested) reads the endpoint output and prints, per kind, the medians, p50/p90 of the total, what differs from the seed, and a paste-ready `SEED` line. A kind with fewer than 3 finished records prints "KEEP THE SEED".

```bash
# on the NAS (admin profile's session)
curl -s -H "x-evsiu-session: $ADMIN_SESSION" 'http://localhost:8080/api/admin/prepare-timings?days=30&limit=500' > prepare-timings.json
npx tsx scripts/derive-prepare-weights.ts prepare-timings.json          # [--min 3]
```

Then paste the printed `episode:` / `movie:` line into `SEED` and set `SEED_BASIS` to "median of N finished preparations, <date>". `GET /api/prepare/weights` already serves the same numbers live once >= 3 finished records exist (`from: "history"`); the script is for freezing them as the seed. Limit to know: the records cannot separate `importing` / `library` / `verifying` (one `refresh -> ready` span, split by the seed shares) or `request`. A separate `verifying` timing would need a new record offset (not done).

## 6. Seerr withdrawal on season cancel (OFF)

`SEERR_WITHDRAW_ON_CANCEL=on` (default off, `server/src/flags.ts`).

Rule as built: cancelling **one season** also deletes this profile's open (pending/approved) Seerr request when
1. the request is for **exactly that season** (every season of the request is the cancelled one), and
2. the library holds **no episode of that season**.

A request that also covers other seasons ("all", or 1+2) is left alone, and so is a season the library partly has. Whole-show cancel is unchanged (it already withdraws when nothing is in the library). Tests in `b14-cancel.test.ts` (off by default; on withdraws only the exact-season request 556, not the 1+2 request 557; on but the library has the season: nothing).

## 7. Prioritise the first episode (OFF)

`PRIORITISE_FIRST_EPISODE=on` (default off). For a **TV** request in the standard lane without an episode id: before the Seerr request, `getEpisode` is called for **episode 1 of the lowest requested season** (season 1 for "all"; specials never), bounded by `FIRST_EPISODE_WAIT_MS` (8 s), best effort (a refusal is audited as `request.first-episode ok:false` and the request goes out anyway).

Why it should help: Sonarr then searches/grabs that episode first, so it queues in AltMount's serial queue ahead of the episodes Seerr hands over a moment later (assessment gap 6). It rides the existing single-episode path: the prefilter, the daily `EPISODE_GET_DAILY` budget (20 for non-admins; it counts as one Get and is given back if already monitored), and the kids check.

Tests in `b14-cancel.test.ts`: off by default (no episode call, one Seerr post), on (the episode call happens first with zero Seerr posts so far, lowest season, season 1 for "all", audit row), Sonarr refusing (request still goes out).

## 8. Housekeeping

* Removed `scripts/_dbg.mjs`: tracked ad-hoc debug script with a hard-coded path into another worktree (`/home/claude/wt-league/...`) and a fixed local port, referenced nowhere. Nothing else tracked looked like scratch (checked `*.orig`, `*.bak`, `*.tmp`, `*.log`, `~`, `scratch`).
* `docs/pipeline-assessment-2026-11-05.md`: a short "Update 2026-11-06" section marks gaps 7, 8, 9 and the Seerr/first-episode items.
* Test helper `fake-hls-origin.ts`: new mode `seg404` (playlists answer, segments 404).

---

## Decisions needed from you

| # | Decision | Default | My lean |
|---|---|---|---|
| 1 | `SEERR_WITHDRAW_ON_CANCEL`: withdraw the Seerr request on a single-season cancel? And for a **multi-season** request (1+2, or "all") when only one season is cancelled: leave it (as built), edit the request down to the remaining seasons (Seerr `PUT /request/{id}`, not built), or delete it? | off | Turn it on for the exact-season case; leave multi-season alone until you say otherwise (editing someone's request is more invasive) |
| 2 | `PRIORITISE_FIRST_EPISODE`: ok to ask Sonarr for the first episode before the Seerr hand-off? Consequences: counts against the daily Get budget, and Seerr's later whole-season search may still pick a **season pack** that makes the first episode wait anyway | off | Try it on for the admin profile for a week and read `queue.ahead` in `/api/admin/prepare-timings` first (the assessment asked for that measurement before deciding) |
| 3 | Replace the seed weights once the NAS export exists (script above) | seed | Do it after the first export; keep `SEED_BASIS` honest |
| 4 | `ARR_DEGRADED_FAIL_SEC` (120) and the channel `downMs` (3 min): fine, or shorter? | 120 s / 3 min | Keep |

## Not verified (needs the NAS)

* The SABnzbd queue field names of AltMount (carried over from the assessment); my fault tests use a fake with those names.
* Real Radarr/Sonarr 5xx/timeouts behaviour: tested with fakes that return 503, drop the socket, throw timeouts; not against a live arr under load.
* `verifying` through the real BFF with a real Healer probe: the gate, status shape, model and tracker are unit-tested; the whole path (Jellyfin lists it -> probe -> 'verifying' -> Ready) was **not** run end to end, and the Playwright view of the new caption was not looked at.
* The real DreamWorks Latin feed: the segment-404 path is tested with a fake origin.
* `PRIORITISE_FIRST_EPISODE` against a live Sonarr+Seerr (a series Seerr adds right after Sonarr already has it; the single-episode path adds a series with monitor "none", then Seerr sets monitoring).
* Seerr's `mediaInfo.requests[].seasons` shape for the withdrawal rule comes from the Seerr API as I know it and the fixture; not seen live.

## Tests run (6 Nov, on the shared machine at load 13 to 50)

* `npm run typecheck` clean; `npm run lint:compat` clean.
* `npx vitest run`: **280 files, 3847 passed, 5 skipped, 0 failed** (includes `tests/unit/b9-budget.test.ts`, the initial-JS budget).
* New: `tests/unit/zk-backlog.test.ts` (24), `tests/contract/zk-arr-faults.test.ts` (7, fault-injecting fake Radarr + fake AltMount through the real BFF), extended `tests/contract/b14-cancel.test.ts` (+6: both switches) and `tests/contract/b16-dead-channels.test.ts` (play 5xx twice, first segment 404 twice).
* Playwright (ports 5483/5484, one spec at a time, servers restarted after the rebuild): `c8-recovery` 3/3 passed; `r33-autoplay` 5/6 passed, the failing one ("Preparing screen: no invented percentage...") **fails identically on the unchanged base build 4fa31ef** under this load (it expects to catch the first 'requested' state, and the machine is slow enough that it is already at 'found'); `b20-cancel` did **not** pass: Chromium crashed ("Target crashed") or timed out on mock-queue predicates in 4 attempts at load average 30 to 50 with about 1.5 GB RAM free. Those specs run in the browser-side mock and do not touch the code changed here beyond two lines of `PrepareView.tsx`, but I cannot claim they pass. Re-run on a quiet machine.
