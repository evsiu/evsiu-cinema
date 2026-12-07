# Proven sources: keep what works, replace what breaks

Code: `server/src/pipeline/proven.ts` (store, classifier, demotion gate, re-verify scheduler). Hooks: `verify.ts` (`onResult`, `isProven`), `healer.ts` (`grabbedEntry`), `headstore.ts` (`proven` boost, `rewatch` reason), `catalog.ts` (`beginPlay`, `playFault`, `status`/`episodeStatus`), `shared/player-recovery.ts` (`lastFault`), `web/src/player/Player.tsx` (reports faults), route `POST /api/playback/fault`.

## What it does

1. **Remembers confirmed sources.** One record per library file (kv namespace `proven`, key = the arr's file path): the arr file id + import time (identity), `how` = `verify-pass` or `played-ok`, `decodeOk`, size/mtime when the verifier read them, the profiles that played it, item keys (`movie:123`, `tv:456:1:11`, one per episode of a multi-episode file).
   - **verify-pass**: the post-import verifier passed the file (ffprobe + sampled decode windows). Recorded in every `VERIFY_MODE` (dry included: the fact is true whether or not verify acts on it); verify's mode and behaviour are not changed. A pass that only "failed open" (`unverified after N tries`, timed-out windows) is NOT recorded.
   - **played-ok**: a play session accumulated `PROVEN_PLAYED_SEC` (300) seconds of fault-free playback. Only progress that advances in step with the clock counts (a seek counts nothing); any fault in the session restarts that clock. Trailers, previews, downloads and live TV are never counted.
   - **invalidated** when the arr's file id / import time changes (re-import), the file leaves the library listing (two listings in a row, and only if that arr answered: an arr outage never wipes records), the verifier fails the same file, or a file fault is recorded (status `suspect`: it stops counting as proven until it plays clean for five minutes again, or a re-verify passes).
2. **Uses it.**
   - Title page / Prepare: `status()` answers `ready` for a movie with a proven source on the NAS without asking Seerr or the arrs (no "Finding a source" flow). Episodes were already answered from Jellyfin alone.
   - The post-import verifier skips proven files and the availability gate never hides them (`isProven`).
   - Head store: proven files get their score x`HEAD_PROVEN_BOOST` (1.5), and each profile's most recent `PROVEN_REWATCH_PER_PROFILE` (6) proven titles within `PROVEN_REWATCH_DAYS` (60) become `rewatch` candidates (score 2.5, between next-episode and hero), so a rewatch starts from RAM/NVMe.
3. **Classifies faults on the server.** The player posts every recovery fault (`kind`, status, short detail) to `/api/playback/fault`; `classifyFault` returns:
   - `file`: `decode`, `media` (unless the detail says stall/timeout), or a message naming unreadable bytes (fragParsingError, "invalid data", EBML, truncated, ...).
   - `slow`: `stall`, `network` (timeouts, 5xx, retries), a single slow seek. Never counts.
   - `neutral`: expired token, long pause, offline, device cannot play it, upstream restarted. Says nothing about the file.
4. **Demotes only on proof.** A file fault flips the record to `suspect` at once. Only when `PROVEN_FAULT_SESSIONS` (min 2) *distinct* play sessions hit file faults within `PROVEN_FAULT_WINDOW_H` (24) does it even look. Then, in this order:
   1. NNTP prober (`nntp-prober.ts`, needs `NNTP_HOST`) on the release the arr grabbed (`Healer.grabbedEntry`): verdict `dead` demotes.
   2. Otherwise a decode check (`Verifier.verifyFile`) that returns `fail` **twice in a row** demotes. `inconclusive`/timeouts never count.
   3. Anything else: file left exactly as it is (audit `proven.fault.unconfirmed`), at most one evaluation per file per 30 min.
   Demoting calls `Healer.heal` with reason `proven-demote: <proof> (<why>)` (marks the release failed = blocklist, deletes the file, searches again; the heal note classifies it as `corrupt`, i.e. a hard fact in `docs/blocklist-policy.md`). The title then answers `preparing` / "Finding a replacement source" from `status()`/`episodeStatus()` until a file imported after the demotion shows up or `PROVEN_REPLACING_H` (3) passes.
5. **Light re-verify.** Every `PROVEN_REVERIFY_TICK_MIN` (20) minutes at most one proven file that has not been seen working for `PROVEN_REVERIFY_AGE_DAYS` (14) is decode-checked (oldest first, under `nice`, same ffprobe + windows as verify), at most `PROVEN_REVERIFY_PER_DAY` (8) per rolling 24 h (persisted, survives restarts), never while any profile streams (`Catalog.anyStreaming`, 90 s). A slow mount (inconclusive) is retried after 6 h. A failure goes through the same gate as a play fault; if the gate cannot confirm it, the file returns to `proven` and is looked at again in a day.

## Env

| Variable | Default | Meaning |
|---|---|---|
| `PROVEN` | `on` | `off` disables recording, use and everything below |
| `PROVEN_PLAYED_SEC` | 300 | fault-free seconds that prove a file (min 30) |
| `PROVEN_FAULT_SESSIONS` | 2 | distinct sessions with file faults before a demotion is evaluated (floor 2) |
| `PROVEN_FAULT_WINDOW_H` | 24 | window for those sessions |
| `PROVEN_DEMOTE` | `on` | `dry` audits `proven.demote.dry` and changes nothing; `off` never evaluates |
| `PROVEN_REPLACING_H` | 3 | how long a demoted title shows Preparing |
| `PROVEN_REVERIFY` | `on` | `off` disables the scheduler |
| `PROVEN_REVERIFY_PER_DAY` | 8 | daily cap |
| `PROVEN_REVERIFY_AGE_DAYS` | 14 | a proven file is re-checked after this long |
| `PROVEN_REVERIFY_TICK_MIN` | 20 | scheduler tick |
| `PROVEN_REWATCH_PER_PROFILE` / `PROVEN_REWATCH_DAYS` | 6 / 60 | rewatch head candidates |
| `HEAD_PROVEN_BOOST` | 1.5 | head-store score multiplier for proven files |

Audit rows: `proven.record`, `proven.played-ok`, `proven.suspect`, `proven.invalidate`, `proven.fault.unconfirmed`, `proven.demote`, `proven.demote.dry`. Counters and the list of titles being replaced are in the pipeline stats under `proven`.

## Not verified / known limits (no NAS or Jellyfin was available)

- Nothing here ran against real Sonarr/Radarr/Jellyfin/AltMount/NNTP: tests use fakes. In particular `Healer.grabbedEntry` + `NntpArticleProber.probe` on a live grab, and the real ffmpeg decode path through `Verifier.verifyFile`, are unexercised end to end.
- The client reports the recovery policy's reason string as the detail, not hls.js's `details` code, so `media`/`decode` kinds carry most of the file-fault signal. A transcode that dies because of a corrupt source usually surfaces as a `network` 5xx and is classed `slow` (it cannot demote; the periodic re-verify and the verifier remain the safety net).
- Jellyfin path -> arr file matching uses the last three path segments (same as the verifier); a library with duplicate tails would match the wrong file.
- `status()` only short-circuits movies; an episode's Prepare state was already served from Jellyfin. The title page's own availability badge is not changed during the `replacing` window (it follows Jellyfin until the deleted file leaves the library).
- `played-ok` needs the client to send progress reports; a client that never does (some native shells) can only be proven by the verifier.
- `PROVEN_DEMOTE` defaults to `on`: run with `dry` for the first days if you want to watch the audit rows first.
- The listing used for identity (`Healer.files`) walks every series in Sonarr; it is cached 5 minutes and forced only by the re-verify tick and by a lookup miss older than 60 s.
