# Release zk (2026-11-06): integration of 15 branches on rel-zj

Branch `rel-zk` (worktree `/home/claude/wt-rel-zk`), version `0.17.0-zk`. Base: live release zj (`4fa31ef`; remote `rel-zj` later `48bd200`, font revert). **Not deployed.**

## Merged branches (in merge order)

| # | Branch | Head | What it does |
|---|---|---|---|
| 1 | zk-look | 425371d | rel-zj merged into the look branch (base of the release) |
| 2 | zk-appletv | 1175c26 | Apple TV Liquid Glass pass (`appletv.css`, generated from `scripts/appletv.src.css` by `scripts/appletv-expand.py` because Chromium 85 has no `:is()`), tinted glass focus and selection, sentence case |
| 3 | zk-swarmfx | 878f603 | Swarm FX wired in: tick on ready, error crown, glyphs, hybrid colour, Prepare stage ledger |
| 4 | zk-backlog | fa5c712 | "Checking it plays" stage, arr errors hold last good state, dead Live channels down 3 min, two opt-in flags (see `docs/notes/backlog-zk-2026-11-06.md`) |
| 5 | zk-perf | c6a2b93 | Fire TV perf: swarm DPR 1 with measured trial, cheaper shader, offscreen pause, guide layer release (`docs/notes/firetv-perf-2026-11-06.md`) |
| 6 | zk-player | 5079a01 | Sleek TV player bar, bigger Play glyph, swarm-only loaders |
| 7 | zk-player2 | 5626476 | TV bar is the browser bar scaled; one capture-phase key state machine, Back ladder, raw Android codes |
| 8 | zk-manage | cbde046 | Manage / clear-all (`docs/notes/manage-clear-2026-11-06.md`) |
| 9 | zk-download | d3bcea9 | Download controls on title pages: movie button, per-episode icons, show menu, storage and limit guards |
| 10 | zk-art-volume | 9d20294 | Art focal point and letterbox, no overscan crop on TV, preview volume matches playback |
| 11 | zk-people | 4ab7cae | Person pages: roles, chips, library/everything scope, People search filter |
| 12 | zk-seasonal | 6fd6717 | Seasonal tiles fitted to the tile; its `.bt-title` fix is the only one kept |
| 13 | zk-search | d50a9a3 | Paged search with totals, library vs available, themes and holidays, coverage diagnostics |
| 14 | zk-watch | 9d8a936 | Watch stage bar without the glass rim |
| 15 | zk-sports-people | 0eb76fc | Real people and logos in sports |
| 16 | zk-dpad | 2c6e7d1 | D-pad audit and fixes (`nav/keys.ts`; its tinted `--focus` kept together with appletv focus rules) |

## Conflicts resolved (both sides' intent kept)

* `PrepareView.tsx`: swarmfx ledger plus backlog `STAGE_CAPTION.verifying` stage name.
* `SwarmLoader.tsx`, `swarmRender.ts`: perf governor (`createTvGovernor`, `watchOnScreen`, cap) together with fx uniforms (uP0-3 only set when the shader has them).
* `Search.tsx`: zk-search paging plus zk-people scope/role chips (`peopleOnly`).
* `catalog.ts`: dismissed rows dropped from Up Next and Recent; seasonal rows after Trending; Mock/Live imports unioned.
* `nav/spatial.tsx`: zk-dpad key helpers.
* `main.tsx` CSS order: ... look-glass, manage, appletv, seasonal-tiles, art-fit, tv-perf. people, search-more, watch-controls, sports-people, download, player-browser, sports events and look-glass-sports are lazy, imported by their pages (sports-people last among lazies).
* Cross-cutting: larger Play triangle; slim outline `play-sharp` form replaces `FORMS.play` in swarmFx (no chunk growth).
* Budget work to fit b9: `shared/people-label.ts` split out, sports half of look-glass moved to `look-glass-sports.css`, events CSS loaded with the sports pages.

## Deploy defaults (env additions, not hard-coded)

```
SEERR_WITHDRAW_ON_CANCEL=on
PRIORITISE_FIRST_EPISODE=on
MANAGE_DELETE_MAX=25            # code default is already 25
# FULL_CLEAR_DELETE: leave unset (off). JANITOR=on stays as before; clear-all needs both keys.
```
Both flags default OFF in code; the NAS env must add the two `=on` lines.

## Budget (b9)

JS 255,663 B gz of 256,000 (margin about 340 B), CSS about 63.4 KB of 64 KB. **Any further initial-bundle growth will fail b9**; move it to a lazy chunk.

## Verification

* typecheck, lint:compat, build: clean.
* vitest: 298 files, 4130 tests pass (swarm-fx with `--testTimeout=120000`), b9 passes.
* Playwright run one spec at a time on 7083/7084. The dpad-keys and dpad-crawl specs pass.
* Failures also present on rel-zj (`48bd200`, built and run on 7083): phone gutter on `.st-clk` / `.fx-roll`, animations FLIP and full-glass tests, r33 prepare-eta (zk-backlog documents it). Not regressions.
* Specs adjusted as stale after merges: `animations.spec.ts` (Manage focus stops), `zk-watch-controls.spec.ts` (600 ms wait for the width transition).
* Screenshots taken at 1920x1080 tv, 1280x720, 390x844 and reviewed (home, title, search, person, prepare, player, sports, settings, more).

## Decisions pending for Edison

1. Manage focus stops: Home now has extra Down stops (Manage pills); confirm that suits remote use.
2. Download retention and per-profile limits (`docs/notes/downloads-2026-11-06.md`).
3. Seerr withdraw and first-episode priority: on at deploy as above, or stay off.
4. Seed weights are not re-derived; needs real timings from the NAS (backlog doc section 5).
5. Search coverage diagnostics: keep visible or hide.

## Not verified on real devices

Fire TV and Tizen performance (swarm DPR 1 trial, governor), real remote key codes, Chromium 85 rendering of appletv glass and focus tint, Play triangle size on a physical TV, Live TV dead-channel timer against real streams, Seerr and Sonarr behaviour with the two flags on, Download and Manage delete against the real library, preview volume on real audio chains, person/sports images from live sources.
