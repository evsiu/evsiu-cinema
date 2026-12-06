# Fire TV / TV clients: defects (audit 2026-12)

One row per defect. Severity: S1 broken for the user, S2 wrong or slow, S3 polish. "Test" says how the fix is checked.

| ID | file:line | goal | severity | fix | test |
|---|---|---|---|---|---|
| FTV-1 | .github/workflows/docker.yml:62 | Fire TV shows the new design after a deploy | S1 | The CI image was built without `BUILD_SHA`, so every build reported version "unknown" (live zzn did: `/api/config` version "unknown"). The update check compared "unknown" with "unknown" and never told the TV shell a new build existed. CI and `deploy/truenas/install.sh` now pass `BUILD_SHA`; `scripts/buildinfo.mjs` shortens a full sha to 7 chars. | tests/unit/buildstamp.test.ts (3 tests); dist/web/build.json checked after `npm run build` |
| FTV-2 | web/public/sw.js:8 | an old app shell never outlives a deploy | S1 | The service worker cache name was a constant, so `activate` never deleted the old shell and a WebView could keep serving the previous design offline-first. The cache name now carries the build (`evsiu-shell-<sha>-<time>`, written into sw.js at build time by the `swVersion` Vite plugin, which fails the build if the placeholder is missing). | tests/unit/shell-freshness.test.ts; built dist/web/sw.js read back |
| FTV-3 | web/src/app/updateCheck.ts:42 | a TV that starts on an old build switches at once | S2 | At start-up, when the served build differs from the running one and nothing plays, the app reloads into the served build once (guarded per build in sessionStorage so it cannot loop). Mid-session it still shows the Reload notice. | tests/unit/shell-freshness.test.ts (startupReload) |
| FTV-4 | web/src/components/cards.tsx:402 | D-pad Down walks Home one row per press | S1 | The Manage buttons on Up Next / Recently played were a focus stop on every press Down (two presses per row; Enter on it opened Manage, not the title). The buttons now take focus only once their row holds focus (one Up from the cards) and a row is entered on its cards. This was why integration's e2e (cinema.spec D-pad, b7-nav) and the benchmark's "open a title" step failed. | Built app (mock), Browser pane: Down walks hero → shelves → Up Next card → Recently played card → My List; 4 Down + 3 Right + Enter opens /title/show/s-lanterns. CI e2e re-run: see REPORT.md |

## Performance (4× CPU throttle proxy)

See REPORT.md for the before/after numbers once the benchmark job runs on the fixed branch. Before the fix the benchmark could not finish on integration (title-open step timed out, run 47660295820), so there is no clean "before" from CI; the "before" column uses `bench-results/` from the last passing run in git.

## Performance (4× CPU throttle)

Measured by `scripts/bench.mjs` in CI (GitHub-hosted Ubuntu runner, Chromium, run 47675592885, branch at 671b57a), groups as the
script defines them: `cpu4x` = desktop layout at 4× CPU throttle, `tv` = TV layout (glass-lite) at 4× CPU throttle.

| figure | unthrottled | cpu4x | tv (4×) |
|---|---:|---:|---:|
| key press to paint p50 / p95 (ms, 200 presses) | 20 / 68 | 39 / 128 | 41 / 184 |
| cold hero (ms) | 764 | 1745 | 1794 |
| Home interactive (ms) | 911 | 1903 | 2048 |
| long tasks (count / total ms) | 10 / 733 | 40 / 4418 | 43 / 4804 |
| title open, no dwell (ms) | 366 | 459 | 422 |

Before/after: NOT verified. The stored figures in bench-results/latest.json (Oct 17) come from a different machine, so the two are
not comparable, and the same-machine "before" run (integration) never completed (it stopped at "open a title" behind the Manage stop, FTV-4, then at a PIN step that no longer exists; both fixed here). The re-run on
this branch could not start: GitHub Actions stopped starting jobs (billing). The governor (one move per painted frame) means a
held key at 4× CPU moves about every 130 to 180 ms. Real Fire TV 4K frame times need the device (see REPORT.md, Edison's list).
