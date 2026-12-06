# Audit 2026-12: report

Branch `claude/project-thread-ebxklq` (merged with integration incl. PR 1 and PR 4). Area files: [player.md](player.md),
[fire-tv.md](fire-tv.md), [server.md](server.md), [ui.md](ui.md), [INVENTORY.md](INVENTORY.md).

## In 3 lines
1. Changed: A/V sync fixed at the source (BFF rewrites fragment timelines, sidecar handles every audio conversion), Fire TV gets the new
   design after a deploy (build stamp + per-build shell cache), D-pad Down walks one row per press, no time estimates in the UI,
   server waste and two seasonal regressions fixed, ~20 stale e2e tests and the benchmark repaired.
2. Proven: A/V within 20 ms on every served path in CI (90 measurements, one leftover reading shown to be a measurement artifact);
   unit/contract suite green in CI (4,174 tests, run 47680764645); each fix has the test named in its area file.
3. Not proven / not done: the harness fix re-run, the 2 h drift run, a green e2e suite (69 failing, 88 on integration), Fire TV
   before/after on the device, Phase 3 repeats, and the deploy. GitHub Actions stopped starting jobs (billing), which also blocks
   the Docker image the NAS pulls.

## Defects

| ID | area | severity | fixed | proof |
|---|---|---|---|---|
| AV-1 | player | S1 | yes | fmp4.test.ts; av-sync "jf hls via BFF" 0 to 1.4 ms |
| AV-2 | player | S1 | yes | fmp4.test.ts signed tfdt; av-sync no longer crashes |
| AV-3 | player | S1 | yes | audiohls.test.ts; av-sync sidecar rows −3 to +1.4 ms |
| AV-4 | player | S1 | yes | client-class.test.ts; converted-audio rows marked "not served" |
| AV-5 | player | S2 | yes | audiohls.test.ts; 5.1 sidecar in av-sync |
| AV-6 | player (test harness) | S3 | yes, not re-run | offsets `[0,0,0,0,0,0,0,-52]` show the end-of-range artifact; re-run blocked |
| AV-7 | player | n/a | reverted | made seeks −580 ms; recorded |
| FTV-1 | Fire TV | S1 | yes | buildstamp.test.ts; live zzn reported version "unknown" |
| FTV-2 | Fire TV | S1 | yes | shell-freshness.test.ts |
| FTV-3 | Fire TV | S2 | yes | shell-freshness.test.ts (startupReload) |
| FTV-4 | Fire TV / D-pad | S1 | yes | Browser pane walk; cinema.spec D-pad passes (CI) |
| SRV-1 | server | S3 | yes | open-sweep.test.ts |
| SRV-2 | server | S2 | yes | bff.test.ts "discovery shared" |
| SRV-3 | server | S2 | yes | r9-speed.test.ts "startup warm" |
| SRV-4 | server/UI wording | S3 | yes | zk-search.spec.ts |
| SRV-5 | tooling | S2 | yes | `npm ci` on Windows |
| SRV-6 | security | S2 | yes (2 moderate left) | `npm audit` |
| UI-1 | UI | S2 | yes | r33-autoplay.spec.ts (local Edge) |
| UI-2 | UI | S2 | yes | round2.spec.ts (local Edge) |
| UI-3 | code quality | S3 | partly (14.7 → 12.9 KB gz, budget 11) | bundle:sports; b9 first-load passes |
| UI-4 | tests | S2 | yes | the specs |
| UI-5 | CI | S2 | yes (PR 4) | 8 shards finish |
| UI-6 | UI layout | S3 | yes, not re-run in CI | local probe; CI layout gates |
| UI-7 | tests | S2 | open | 69 failing e2e, listed in ui.md |

## A/V sync before / after (worst ms, + = audio late)

| path | before | after |
|---|---|---|
| Jellyfin HLS on MSE (web, Fire TV, Tizen) | −69 to −84 | 0 to 1.4 |
| sidecar + video from start | −45 to −64 | −3 to +1.4 |
| sidecar after a seek | to −64 | −1 to 0 |
| Jellyfin converted audio after a seek | +339 to +821 | not served (sidecar plays) |
| TrueHD after a seek | +911 | 0 |
| DTS clip | +11 | +11 (the source file itself) |

## Fire TV
- Old design: the image carried no build id (version "unknown"), so the update check never fired, and the service worker cache name
  never changed, so the WebView kept the old shell. Both fixed (FTV-1, FTV-2, FTV-3).
- Frame and start times at 4× CPU (CI): key p95 128 ms (desktop), 184 ms (TV layout); Home interactive 1.9 to 2.0 s. No comparable
  "before" exists (see fire-tv.md); device numbers need the Fire TV.

## Phase 3 and 4 status
- Suite 3× in a row, throttled e2e, mutation checks, 2 h soak: NOT run. CI is the lab for these and Actions is blocked.
- Deploy: NOT done. Needs a CI-built image (blocked) and then `ssh truenas` with a ledger backup and `deploy/app-update.sh`.
- Version bump past zzn and release notes: not done; they go with the deploy.

## What only Edison can do
1. Fix GitHub Actions billing or raise the spending limit (github.com/settings/billing). About 5 min. Everything below waits on it.
2. Say whether the e2e suite must be fully green before the deploy, or whether the deploy may go with the open e2e list (UI-7). About 2 min.
3. After the deploy, on the Fire TV 4K: open the app, check Settings > About shows the new build, hold Down on Home and say whether it
   feels smooth. About 5 min.
4. Decide on the sports chunk: keep its 11 KB budget and fund a deeper split, or accept 12.9 KB for the real people and logos feature. About 1 min.
