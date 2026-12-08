# Resume reliability: why "Resume" did not always land on the exact spot, and what changed

Branch `resume-fix` (from the live deploy `e8fe963`). Report: "Resume also doesn't always work reliably to resume at the exact spot every time."

## In 3 lines

1. The saved spot was only protected inside our own ledger. A report the ledger **refused** (a 0 from a player whose seek had not landed, a stale stop, a late old report) was still **forwarded to Jellyfin**, which stores it with a *newer* date; the next Play read that as "another client has a later position" and adopted it. That is how a good 30:00 turned into 0:01.
2. The player itself sent those 0.x s reports (hls.js and native players read ~0 until the seek to the resume point lands), the 4 s rewind crept the point backwards on every open/close, and a TV with a slow clock lost to older reports.
3. Fixed on both ends (client gate, server guards, Jellyfin kept clean), pinned by 23 unit + 8 contract + 8 mock-browser + 3 live-fake-browser tests, with a "what the app thinks" line in Settings > About.

## How a position travels (read this once)

```
 <video>.currentTime (SOURCE time: Jellyfin HLS keeps the file's own timeline, startPosition = session.startSec)
   |  Player.report()   start / every 10 s / pause / seeked+0.7 s / hidden / app-pause / stop (unmount, pagehide)
   v
 LiveSource.reportPlayback()  -> localStorage queue first (evsiu-pos-queue, newest per item, with its own `at`)
   |  POST /api/playback/report   (keepalive fetch for stop / pause / hidden)     body: position, event, at, sentAt
   v
 catalog.report()
   |-- ProgressService.reportChecked()  -> ledger (SQLite, key movie:tmdb:N / ep:tmdb:N:sXeY)   <- the truth
   |-- jf.report()  -> Jellyfin PlaybackProgress / Stopped                                       <- must mirror the ledger
   v
 next Play: catalog.play -> ProgressService.beforePlay (ledger vs Jellyfin by date) -> resumeStart(position) = position - 4 s -> session.startSec
```

## Failure-mode table

Status: **FIXED** (with a test), **GUARD** (already safe, test added), **OPEN** (not changed, why).

| # | Where | What went wrong | Evidence | Status |
|---|---|---|---|---|
| 1 | server `catalog.report` | A report the ledger refused was still sent to Jellyfin; Jellyfin saved it with a newer `LastPlayedDate`; `beforePlay` then let that "newer" Jellyfin value overwrite the ledger. Hits every session that ends before its first good report, every Fire TV stale stop, every refused late report. | `tests/contract/resume-reliability.test.ts`: with forwarding re-enabled the test fails with `expected 1.5 to be 1800` (Jellyfin held 1.5 s) and the next Play starts at 0; fixed: Jellyfin keeps 1800 | FIXED |
| 2 | web `Player.report` | While the seek to the resume point is in flight the element reads 0.x s. `start` (0) and the first `progress` (0.8 s) were sent as the position. | Browser test on the baseline build: after resuming at 27 s a report with `positionSec 0` is recorded (`e2e/resume-reliability.spec.ts`, last assertion of test 1, fails on `e8fe963`, passes now). Fix: `positionTrusted()` (shared/resume-guard.ts): nothing is reported until the playhead is within 30 s of the start point, or has played 8 s (so a stream that really plays from 0 is still saved), or the person sought | FIXED |
| 3 | server + client | Resume rewinds 4 s (`resumeStart`). Open a film and leave at once: the stop is the *rewound* spot, so each open/close moved the saved point 4 s back ("it creeps"). | unit `holdResumePoint`, contract "open and close three more times"; the ledger now holds the saved point until the playhead has passed it | FIXED |
| 4 | server clock | Last-writer-wins used the device's `at`. A TV with a clock 10 min behind lost to an older report from another client; a clock ahead was clamped but still skewed ordering. | unit `serverStamp`, contract "TV clock 10 minutes slow". Client now also sends `sentAt`; the server puts `at` on its own clock (`at + now - sentAt`). Queued reports keep their age | FIXED |
| 5 | server late path | `reportLate` (no live play session: server restarted, report held offline) dropped the event, so the "stop near 0 within a minute of a real position" guard did not apply to it. | unit "a late stop near 0 right after a real position" | FIXED |
| 6 | file replaced | The saved seconds belong to the old file. A healer/proven swap or better release with another length resumed at the wrong scene. Also, any import event overwrote `durationSec`, so the old length was lost. | unit `mapResumePosition` (same cut within 1.5 % / 30 s keeps the seconds, else maps by fraction), unit "beforePlay maps the saved point onto the new file", unit "an import ... does not erase which file the position belongs to". `durationSec` now only changes with the position | FIXED |
| 7 | app backgrounded (Fire TV / Android shell) | `MainActivity.onPause` paused the `<video>`, but the page was still `visible`, so the pause was treated as "nobody asked for this" and was **not** reported; timers then froze. | Shell now dispatches `evsiu:app-pause` first; the player reports a `pause` with keepalive; any unexpected pause also saves the spot (>= 3 s apart). Mock test dispatches the event; Kotlin edit is one JS string (not compiled here) | FIXED |
| 8 | `pause` transport | A pause was a normal `fetch`; if the page froze right after, it could be lost. | live-fake test; `pause` now uses the keepalive path like `stop` | FIXED |
| 9 | stop on unmount (Back) | Suspected: React detaches the `<video>` ref before the unmount cleanup, so the final `stop` finds no element and sends nothing. | **Not reproduced.** The baseline build delivers the stop on Back (test 1 passes up to the new assertion on `e8fe963`). A `knownPos` fallback was added anyway (cheap, never worse) | NOT A BUG (defence added) |
| 10 | web layout | Back docks a mini player and keeps playing; the stop is sent when the mini player is closed. | mock test "web layout: Back docks the mini player ... closing it saves the spot" | GUARD |
| 11 | tab/app killed | At most the last 10 s tick is lost; the queued report is delivered with its own time at the next launch / play (`flushPositions`). | mock test "force-kill", live-fake test "a report that could not be delivered stays in the device queue" | GUARD |
| 12 | profile switch | Resume state is per profile (ledger key includes the profile; mock state per profile). | mock test "resume points are per profile" | GUARD |
| 13 | transcoded (HLS) session | Position must be SOURCE time, not time inside the transcode. Jellyfin's HLS output keeps the file timeline, hls.js `startPosition` = `startSec`, `StartTimeTicks` is retargeted to the resume point. | contract "a transcoded (HLS) session": resumes at 2996 s, a refused 0.4 s / 2.1 s pair leaves 3000 s. **Real Jellyfin not available here**: the fake HLS asserts the protocol and numbers, not ffmpeg's timestamps | GUARD (see "what remains") |
| 14 | quality / audio / burn-in switch | New session at an explicit `startSec = currentTime` (not "resumed"), old session gets its own stop at the old playhead. | read the code; positions are explicit so the rewind guard does not apply | GUARD |
| 15 | autoplay next | Next episode starts with `flow=1`, no `restart`: a partly watched next episode resumes, a fresh one starts at 0. | read the code (`playNext`) | GUARD |
| 16 | thresholds | Jellyfin defaults: < 5 % = not started, >= 90 % (or the credits marker) = finished, < 5 min items never resume. A film watched for 8 min of 3 h shows **Play**, not Resume. The play route still starts at the Jellyfin position for it (ledger "no opinion"), so button and behaviour disagree. | code read (`shared/resume.ts`, `shared/ledger.ts` `resumable`, `catalog` `jfStart`) | OPEN |
| 17 | credits marker | Finish is decided by the Outro marker if known, else 90 %. A long film's last 10 % can be 15 minutes: leaving at 91 % counts as watched. `RESUME_FINISH_PCT` exists. | code read | OPEN |
| 18 | Tizen / AVPlay | `AvPlayElement.currentTime` is the file's time; start is applied on `loadedmetadata`; visibility hidden is fired by the platform. | code read only (no device) | OPEN (device check) |

## What changed (by file)

| File | Change |
|---|---|
| `shared/resume-guard.ts` (new) | `holdResumePoint`, `reachedResumePoint`, `mapResumePosition`, `serverStamp`, `positionTrusted`, `describeAge` (all pure) |
| `shared/ledger.ts` | `durationSec` only follows the position (it is the length of the file the position was measured in) |
| `server/src/catalog/progress.ts` | `reportChecked` / `reportLateChecked` (say whether the ledger took it), rewind hold (`begin(..., {startSec, resumed})`), `serverStamp`, file-length mapping in `beforePlay`, `positionOf` |
| `server/src/catalog/catalog.ts` | A refused report is **not** forwarded to Jellyfin (a refused stop still closes the stream, carrying the ledger position); `positionInfo()` |
| `server/src/app.ts`, `shared/api.ts`, `shared/types.ts` | `GET /api/playback/position/:itemId`, `PositionInfo`, `ReportBody.sentAt`, optional `CinemaSource.savedPosition` |
| `web/src/player/Player.tsx` | `knownPos` fallback, `positionTrusted` gate, save on unexpected pause, `evsiu:app-pause`, seek marks the start as reached |
| `web/src/data/live/LiveSource.ts`, `mock/MockSource.ts`, `progress-queue.ts` | `sentAt`, keepalive for `pause`, `savedPosition`, last-report note for diagnostics |
| `web/src/pages/Settings.tsx` | About line `data-testid="resume-diag"` |
| `clients/android-tv/.../MainActivity.kt` | `onPause` dispatches `evsiu:app-pause` before pausing the `<video>` |

Size: initial JS 235.0 KB gz (baseline 234.8 KB; budget 250). Build target is es2019 (Chromium 85 safe); no new syntax beyond what the build already transpiles.

## The diagnostics line (Settings > About)

```
Resume: Low Tide S1E3: this app sent 31:04 (stop) 12 s ago · server holds 31:04 (report, 11 s ago) · Jellyfin 31:04 · queued 0
```

* "this app sent" = the last position this device sent (survives restarts, localStorage). "server holds" = the ledger row (source: `report`, `jellyfin`, `import`, `manual`) and its age on the server clock. "Jellyfin" = Jellyfin's own copy, read fresh. "queued" = reports still waiting on the device.
* Reading it: sent != server holds = a report did not arrive or was refused (see `queued`); server != Jellyfin = the two stores disagree (the ledger wins at the next Play, it is written back).

## Tests (all green on this branch)

| Level | File | Count | Notes |
|---|---|---|---|
| unit | `tests/unit/resume-reliability.test.ts` | 23 | pure rules + `ProgressService` |
| contract (real BFF + fake Jellyfin that, like Jellyfin, re-dates any report) | `tests/contract/resume-reliability.test.ts` | 8 | refused reports, creep, clock skew, queued, late, position endpoint, transcoded session |
| browser, mock build (port 5683) | `e2e/resume-reliability.spec.ts` | 8 | play, seek to 30 s, leave by Back (TV layout), mini-player close, history Back, pagehide + hidden, app-pause, force-kill (page dropped), profile switch, About line |
| browser, live-fake (real BFF build, port 5684) | `e2e/resume-reliability.live.spec.ts` | 3 | what the browser really sends: stop at the exact playhead with `at`/`sentAt`, keepalive progress when hidden, pause position, offline queue delivered later with `queued` and its own time |

Baseline check: test 1 of the mock spec fails on `e8fe963` (a report below the resume point), and the contract spec fails when forwarding is put back (Jellyfin holds 1.5 s).

## What remains

* Devices: a real Fire TV / phone / iPad / Tizen run of Home, kill and relaunch (the Kotlin `onPause` line is not compiled in this environment, the Playwright test dispatches the same event).
* Real Jellyfin transcode: confirm HLS segment timestamps equal source time after `StartTimeTicks` (the fake serves a canned playlist).
* #16 button vs behaviour (Play at 4 % but the player resumes), and #17 (91 % of a 3 h film = watched): product decisions, not changed. A 2-minute absolute floor beside the 5 % rule would remove most of #16 and touches `playCta`, `resumeDecision` and `resumable` together.
* Native ExoPlayer path: reports come from `PlayerActivity` through `bridge.ts`; they now pass the same server guards, but the player's own start-position handling was not changed.
* Two full-run load flakes seen once when `vitest run` shared the machine with other jobs (`r9-speed`, `round2` images); both pass alone and on the baseline.
