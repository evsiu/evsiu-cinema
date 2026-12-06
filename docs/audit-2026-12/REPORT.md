# Audit 2026-12: report

Branch `claude/project-thread-ebxklq` (merged with integration incl. PR 1 and PR 4). Area files: [player.md](player.md),
[fire-tv.md](fire-tv.md), [server.md](server.md), [ui.md](ui.md), [INVENTORY.md](INVENTORY.md).

## In 3 lines
1. Changed: A/V sync fixed at the source (BFF rewrites fragment timelines, sidecar handles every audio conversion), Fire TV gets the new
   design after a deploy (build stamp + per-build shell cache), D-pad Down walks one row per press, no time estimates in the UI,
   server waste and two seasonal regressions fixed, ~20 stale e2e tests and the benchmark repaired.
2. Proven: A/V within 20 ms on every served path in CI (run 47694086543: 90 measurements, 0 over 20 ms, language switch 0 ms);
   unit/contract suite and bench smoke green in CI (run 47694083394); deployed as 0.17.27-zzo (58c3fef) on the NAS, healthy,
   build stamp reported by /api/config; each fix has the test named in its area file.
3. Not proven / not done: a green e2e suite (UI-7, the pre-existing list), Fire TV before/after on the device, Phase 3 repeats.
   The 2 h drift run is running (47696111573).

## Defects

| ID | area | severity | fixed | proof |
|---|---|---|---|---|
| AV-1 | player | S1 | yes | fmp4.test.ts; av-sync "jf hls via BFF" 0 to 1.4 ms |
| AV-2 | player | S1 | yes | fmp4.test.ts signed tfdt; av-sync no longer crashes |
| AV-3 | player | S1 | yes | audiohls.test.ts; av-sync sidecar rows −3 to +1.4 ms |
| AV-4 | player | S1 | yes | client-class.test.ts; converted-audio rows marked "not served" |
| AV-5 | player | S2 | yes | audiohls.test.ts; 5.1 sidecar in av-sync |
| AV-6 | player (test harness) | S3 | yes | av-sync 47694086543: switch row 0 ms, 0 of 90 over 20 ms |
| AV-7 | player | n/a | reverted | made seeks −580 ms; recorded |
| FTV-1 | Fire TV | S1 | yes | buildstamp.test.ts; live zzo /api/config reports 0.17.27-zzo / 58c3fef |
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
- Suite 3× in a row, throttled e2e, mutation checks: NOT run (e2e is not green yet, UI-7). 2 h drift run: running (47696111573).
- Deploy: DONE 2026-12-06 20:18 UTC. Ledger backed up first (`VACUUM INTO`, integrity ok) to
  `tank/backups/evsiu-cinema/evsiu-state-predeploy-zzo-20261206-201642.db`; old image tagged `evsiu-cinema:rollback-zzn-6e5d330`;
  `deploy/truenas/install.sh` built 58c3fef from a source tarball and redeployed (compose unchanged, diffed first). Checked: container
  healthy, /healthz ok with 0.17.27-zzo, VERIFY_MODE and other app.env values kept, media.evsiu.com/healthz 200.
  Rollback: `docker tag evsiu-cinema:rollback-zzn-6e5d330 evsiu-cinema:local` then `midclt call -j app.redeploy evsiu-cinema`.
- Version 0.17.27-zzo with release notes (docs/release-zzo-2026-12-06.md).

## What only Edison can do
1. On the Fire TV 4K: open the app, check Settings > About shows 0.17.27-zzo, hold Down on Home and say whether it feels smooth. About 5 min.
2. Decide on the sports chunk: keep its 11 KB budget and fund a deeper split, or accept 12.9 KB for the real people and logos feature. About 1 min.
