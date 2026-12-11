# Blocklist policy: a release stays blocklisted only if it is verifiably bad

Code: `server/src/pipeline/blocklist-audit.ts` (policy), `nntp.ts` (client), `nntp-prober.ts` (verdict), `nzb.ts` / `nzb-source.ts` (NZB), `healer.ts` (notes), CLI `scripts/blocklist-truth.mjs`.

## Why

Upstream AltMount fails an import on any STAT error or timeout ("fast-fail segment check failed: no regular files were successfully processed"). Sonarr/Radarr then blocklist the release for good, even when every article is still on the provider (Avatar S1E11: 0 of 40 sampled articles missing; the same release imported fine 28 minutes later). A blocklist entry is therefore only a claim. This policy turns the claim into a fact by asking the provider.

## What gets blocklisted, and what is verified

| Cause of the blocklist row | Treatment |
|---|---|
| AltMount fast-fail / validation / timeout / connection / unrecognised or empty message | **verified** |
| Arr message "missing articles", "430", "DMCA" (a claim about the provider) | **verified** (a probe can confirm or refute it) |
| "Manually marked as failed" made by OUR healer for a **soft** cause: a timeout (`ffprobe timed out`, `timeout (xN)`, `too slow`) or a mount/provider fault in errno style (`ENOTCONN`, `EIO`, `ENOENT`, `ESTALE`, `target missing`, `transport endpoint`, `stale`, `no such file`, `mount`, ...; `MOUNT_FAULT_RX`) | **verified** (re-verifiable; the heal note says `timeout`) |
| "Manually marked as failed" made by our healer for a **hard** cause: corruption (unreadable file, `degraded:<n> missing`, decode error, malware extension, wrong runtime) or a `proven-demote:` | **hard fact, stays** |
| "Manually marked as failed" with no healer note (a human clicked it, or it predates the notes) | **stays** (verified only with `BLOCKLIST_VERIFY_MANUAL=on` or CLI `--include-manual`) |
| password / encrypted / virus / malware / executable / sample / unsupported extension / archive | **hard fact, stays** (articles cannot prove these) |

The healer writes the note (kv namespace `heal-notes`, key = release title lower-cased, kept 90 days) right before it marks the release failed. The reason is classified by `classifyHealReason`: `timeout` if it matches timeout / timed out / `(xN)` / `too slow`, or `MOUNT_FAULT_RX` (an errno-style reason says the mount or provider failed, which is no evidence about the release); everything else is `corrupt`.

**Soft vs hard, in one place.** A *soft* fact is one that does not prove the release bad: a slow read, an errno from a stale mount, an arr message that merely claims missing articles. Soft causes are re-verified against the provider and the entry is freed when the articles are fine. A *hard* fact is one the articles cannot refute (corruption the healer saw, malware, password, executable, sample, unsupported extension, archive): it stays. The healer applies the same split before it ever blocklists: a file whose read only *timed out* is soft (healed only after 3 slow sweeps in a row), a read error is hard. Nothing is healed, demoted or blocklisted while the mount sentinel (`mount-guard.ts`) says the rclone mount is not alive: its root(s) (`RCLONE_MOUNT_ROOT`, else `WARM_ROOTS`, else `/mnt/remote`) must list, be non-empty, and a recently seen good file must still stat; otherwise the pass is skipped and nothing counts as a strike.

## How a release is verified

1. **Get the NZB** (`nzb-source.ts`, each strategy a separate function, first parsable NZB wins):
   1. `history-url`: the arr's `grabbed` history record for that exact title; `data.downloadUrl` / `data.guid` / `data.nzbInfoUrl` are tried when they look like download links.
   2. `prowlarr-search`: Prowlarr `/api/v1/search?query=<title>`, matched by `guid`, else title AND size (same title with a different size is a different upload and is refused), then its `downloadUrl` (the Prowlarr proxy) with `X-Api-Key`.
   3. `arr-release`: the arr's interactive search (`/api/v3/release?episodeId=` or `movieId=`), matched by title + size. Costs an indexer query; last resort.
   The Prowlarr key is sent only to the Prowlarr origin and dropped on cross-origin redirects. Message-ids containing whitespace, `<`, `>` or control characters make the NZB invalid (they could inject NNTP commands).
2. **STAT every segment** of the main file(s). par2 files and extras (nfo, sfv, jpg, ...) are ignored for the verdict. STAT is pipelined (24 per write).
3. **BODY** the first, middle and last segment of the biggest main file and check the yEnc header, declared size and CRC32 (re-fetched once before it counts).
4. **Judge**:

| Verdict | Condition (any one) |
|---|---|
| `dead` | missing + corrupt segments >= **1 %** of the main segments (`BLOCKLIST_DEAD_FRAC`, 0.01) |
|  | **4 consecutive** segments of one file missing (`BLOCKLIST_DEAD_RUN`) |
|  | any missing segment while the NZB has **no par2** (nothing can repair it; `BLOCKLIST_GAP_NEEDS_PAR2=off` disables) |
|  | an executable main file (`.exe`, `.scr`, `.bat`, ...) |
| `alive` | every segment answered, none of the above (so 0 missing, or fewer than 1 % scattered gaps with par2 present, e.g. 1 of 500 = 0.2 %) |
| `unknown` | NZB unobtainable, connection errors, timeouts, the 180 s cap (`NNTP_PROBE_MAX_SEC`) hit, any segment unanswered while not already dead |

`missing` means the provider answered 430/423. A greeting 502 ("too many connections"), a socket reset, a timeout or any other status is an `error`, retried with back-off, and is **never** counted as missing. `dead` can be declared with errors outstanding (the 430s are facts), `alive` never can.

The 1 % / 4-run / needs-par2 thresholds only let a release with gaps through as `alive` where par2 can repair them; with no par2, one missing segment is already `dead`. A release declared alive with a few gaps can still be imported by AltMount with `damage_policy: tolerant` (zero-filled); the healer's degraded-file guard then catches it and marks it failed with a `degraded:` note, which is a hard fact.

## What happens to the verdict

* **alive**: the blocklist row is deleted immediately (no age limit; only the 5-minute settle time after the failure) and, if the title is still wanted, searched again (`Researcher`, falling back to the arr's own search command). Audit `blocklist.verified-alive`. Two guards for a release the provider says is fine but AltMount keeps failing: (1) un-blocklisted `BLOCKLIST_MAX_ALIVE_UNBLOCKS` (3) times within 24 h and failing again: left blocklisted and not looked at for 6 h (outcome `alive-loop`); (2) the **final record**: verified alive and un-blocklisted twice in its lifetime (`aliveTotal` >= 2, the 24 h window forgets, this count does not) and back on the blocklist: marked `unimportable`, kept blocklisted for good and never probed again, with no indexer request and no provider load (outcome `alive-unimportable`, audit `blocklist.verified-alive-unimportable`). The same final record is written for `dead` (until the TTL ends).
* **dead**: kept. Recorded `verdict: dead` with `until = now + BLOCKLIST_DEAD_TTL_DAYS` (7); not probed again until then. Audit `blocklist.verified-dead`.
* **unknown**: untouched. Retried after 30 min, doubling to 6 h (`BLOCKLIST_UNKNOWN_BACKOFF_MIN`). One audit row (`blocklist.verify-unknown`) for the first miss only.

Budget: `BLOCKLIST_VERIFY_PER_SWEEP` (6) probes per sweep (each is an NZB download from the indexer plus a STAT pass); newest failures first; the rest on later sweeps. Every indexer request the prober makes (NZB fetch, Prowlarr search, arr interactive search) must fit three limits: its own `BLOCKLIST_INDEXER_DAILY` (60 per rolling 24 h), the `prober` consumer's cap in the shared indexer ledger, and that ledger's total (`indexer-budget.ts`: `INDEXER_DAILY_TOTAL`, default 1500, with per-consumer `INDEXER_CAP_<NAME>`; see docs/pipeline.md). The audit's own search fallback draws as `audit`, so the blocklist work can never starve a person pressing Play. An unaffordable fetch makes the probe `unknown`. Probes use at most `NNTP_PROBE_CONNS` (6) provider connections, so AltMount's own 100-connection pool is not starved. `BLOCKLIST_RETRY=dry` probes and audits (`outcome: dry`) but changes nothing; `off` disables everything.

Without a prober (`NNTP_HOST` unset) the old behaviour stays: one more grab for transient messages after the cooldown (see README, `BLOCKLIST_RETRY_*`).

## Configuration

`NNTP_HOST`, `NNTP_PORT` (563), `NNTP_USER`, `NNTP_PASS`, `NNTP_TLS` (`off` = plain TCP, tests only), `NNTP_PROBE_CONNS` (6, max 32), `NNTP_CMD_TIMEOUT_SEC` (20), `NNTP_RETRIES` (3), `NNTP_PROBE_MAX_SEC` (180), `NNTP_PROBE_BODY` (`off` skips the BODY samples), `BLOCKLIST_INDEXER_DAILY` (60), plus `PROWLARR_URL` / `PROWLARR_API_KEY` (already used by Findable). The credentials are never logged and never placed in an error message or audit row (`redactor` in `nntp.ts`; tested).

## Failure modes

* NZB not retrievable (indexer purged it, Prowlarr down, title changed): `unknown`, the entry stays as it is.
* Provider busy / login wrong / network down: `unknown`. Never `dead`.
* NZB downloads count against the indexer's grab/API limits: the per-sweep budget, the dead/unknown back-offs and the shared indexer ledger bound that.
* An article that exists on this provider but not on the one AltMount uses (or the reverse): the probe asks the provider configured in `NNTP_*`; point it at AltMount's primary provider.
* Hard-fact classification is by message text; an unfamiliar hard message is verified and may be freed if the articles are fine.

## CLI: what is the truth about the blocklist right now?

```
node scripts/blocklist-truth.mjs                       # read-only table of ALL entries
node scripts/blocklist-truth.mjs --json                # same, machine readable
node scripts/blocklist-truth.mjs --apply               # also un-blocklist the alive ones and search again
node scripts/blocklist-truth.mjs --include-manual --only avatar --limit 10
```

Keys: `SONARR_API_KEY`/`RADARR_API_KEY`/`PROWLARR_API_KEY` (+ `*_URL`, defaults `http://127.0.0.1:8989|7878|9696`) or `--sonarr-config <config.xml>` / `--radarr-config` / `--prowlarr-config` (reads `<ApiKey>`, `<Port>`, `<UrlBase>`). NNTP: `NNTP_*` or `--altmount-config <config.yaml>` (first provider). The script bundles the TypeScript with the repo's esbuild; in the container use `node server/dist/blocklist-truth.mjs` (built by `npm run build:server`) through a one-line wrapper or `node -e "import('/app/server/dist/blocklist-truth.mjs').then(m=>m.main(process.argv.slice(1)))" -- --apply`. Table columns: app, title, indexer, segments total, missing, verdict (`*` = applied), reason. Entries that are hard facts print `skipped` with the reason and are never probed. The CLI has no access to the BFF's heal notes, so "Manually marked as failed" rows are skipped unless `--include-manual`.


## Importable, not just present (added after the Ocean Waves re-grab, 2026-11-02)

"All segments present" is necessary, not sufficient. Upstream AltMount only imports plain video files: a RAR-packed release logs
`Skipping RAR archive group with missing volume(s)` and an obfuscated-name release `no files with allowed extensions found`, and the
grab fails in seconds even though every article is on the server. Seen live: EIDER 1080p and SHiNiGAMi (RAR) and Anonymoose (obfuscated)
were probed alive, un-blocklisted, grabbed and failed at once; the Emmid single-file mkv imported. The prober therefore returns
`unknown` (never `alive`) for an NZB with no plain video file among its main files, without spending any STATs, so such an entry stays blocklisted.
`BLOCKLIST_REQUIRE_DIRECT_MEDIA=off` turns this off (do that after the AltMount upgrade if the new version handles RAR).
