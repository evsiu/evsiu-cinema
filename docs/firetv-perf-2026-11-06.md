# Fire TV performance audit, 2026-11-06 (branch zk-perf, from rel-zj 4fa31ef)

Feedback: "the one on the Fire Stick is pretty laggy" (not sure if it is the swarm or the app in general).
Device: Fire TV Stick 4K (2018): Fire OS 6, Chromium 85 WebView, ~1.5 GB RAM, weak GPU.

READ THIS FIRST: nothing here was run on a Stick. All numbers are headless Chromium on a shared, heavily loaded x86 box (load average
20-40 while measuring) with software GL (SwiftShader) and the CPU throttle at 4x. They rank changes against each other (A/B, same
machine, interleaved); they are not Stick frame rates. Section 7 says what needs a real-Stick check and how.

## 1. In 3 lines

- The app was already cheap on a TV (Lite effects, flat glass, no backdrop blur, no running animations on Home/Title/Live/Player).
- The one place that was still expensive on a 4K Stick: the Preparing-screen swarm. The shell lays the page out at 1920 css px, so a
  4K Stick reports DPR 2 and the 700 css px swarm was a 1400 x 1400 fragment shader (4x the pixels) running a 20-ball loop with per-pixel colour mixing.
- Fixed: DPR 1 on TV by default (with a measured, opt-out-able trial on non-Fire-TV boxes), cheaper shader (same look), off-screen/hidden pause, Live-guide compositor layers released, one hot-path guard.

## 2. How the TV decides its profile (what exists, unchanged)

| Switch | Where | TV result |
| --- | --- | --- |
| layout-tv | `app/layout.ts`: UA `Tizen|Web0S|SMART-TV|AFT|BRAVIA` or `?layout=tv` | on |
| native-tv | Android TV shell injects it (`MainActivity.kt` VIEWPORT_JS), viewport `width=1920` | on |
| glass-lite | `app/glass.ts` `lowEndDevice()`: layout-tv, UA, <=4 cores, <=2 GB; plus a 20 ms frame-pacing check | on (flat glass, no backdrop-filter) |
| data-fx | `app/fx.ts` `resolveFx`: Auto -> lite on TV / low end, off on reduced motion | `lite` |
| glass tier | `glass/lens.ts` `tierFor`: lite => flat; TV never gets lens | flat |
| images | `art/sizes.ts` `measureWidth`: TV decodes at 1x, never above 1920 | 1x |
| weather canvas | `weather/wxCore.ts` tiers: lite = DPR 1, 30 fps, 0.5 Mpx | lite |
| seasonal motes | off on glass-lite | off |

Settings > Effects (Auto / Full / Lite / Off) is untouched. An explicit Full on a TV still gets Full motion, except the screen-sized Prepare
drift/beam/halo which are now held still on any TV layout (`styles/tv-perf.css`).

## 3. What runs on a TV, per page (measured with `scripts/tvperf.mjs --inventory`, layout=tv, Fire OS UA, 1920x1080)

| Page | DOM nodes | Running CSS animations | backdrop-filter | CSS filter | will-change layers | canvas |
| --- | --- | --- | --- | --- | --- | --- |
| Home | 1780 | 0 | 0 | 9 static drop-shadow/saturate (brand seal, 8 brand ornaments/photos) | 1 (hero-art) | none |
| Title | 617 | 0 | 0 | 1 (brand seal) | 0 | none |
| Live guide | 450 | 0 | 0 | 1 | **~75 (guide2-row, guide2-ch, gp)** before; ~2 after | none |
| Player (controls shown) | 97 | 0 | 0 | 0 | 1 (progress fill) | 90 px loader |
| Prepare | 102 | 0 (the loops are Lite-gated) | 0 | 1 static saturate on the art | 0 | swarm 700 css px (1400 px at DPR 2) |

Grep totals for context (all of `web/src/styles`): 116 backdrop-filter / blur / blend declarations (all overridden to none on glass-lite/layout-tv or inside non-TV-only blocks; the inventory above confirms 0 live), 27 `infinite` animations (ambient glows, ken-burns, drift, beam, motes, shimmer, sheen: all disabled by `html[data-fx=lite]`, `html.glass-lite` or `html.layout-tv` rules in `fx.css` / `tv.css`; the small LIVE pings and spinners keep running by design).

## 4. What changed, ranked by expected impact

1. Swarm DPR on TV (`web/src/fx/tvBudget.ts`, 2 hook lines in `SwarmLoader.tsx`). On a TV the swarm starts at DPR 1. A trial at DPR 2 is allowed only
   on a non-Fire-TV box, with the GPU probe passed, a screen >= 2500 device px, and a first 45-frame window on target; the trial is judged
   by its own 45-frame window (median gap <= 1.15x the frame budget) and the result is stored (`evsiu-tv-dpr`), a failure is final. A Fire TV (`AFT*` UA) is fixed at DPR 1.
   The canvas is still sized to exactly buffer px / DPR css px, so nothing is resampled differently; at DPR 1 on a DPR 2 screen the browser upscales
   a soft-edged metaball, and the screenshots before/after look the same (see 5).
2. Swarm shader (`swarmRender.ts`): each ball's colour (4-way palette blend) was recomputed per pixel per ball (about 14 ALU ops x 20 balls x every pixel);
   it is now computed once per ball on the CPU and passed as `uC[N]`. The ball loop also stops at the live ball count (`uN`). Same maths, same output.
3. Off-screen / hidden pause (`watchOnScreen` in `tvBudget.ts`): no drawing while `document.hidden` or when the canvas is outside the viewport (IntersectionObserver);
   resumes with a normal first step.
4. Live guide: ~75 standing compositor layers released on TV (`tv-perf.css`: `.gp`, `.guide2-ch`, `.guide2-row`, `.guide2-hour` `will-change: auto`, the focused cell keeps its layer).
5. Prepare drift / beam / halo / poster / sheen held still on any TV layout, also when Effects is set to Full by hand.
6. `glass/manager.ts`: the `<html>` class observer ran the full tier detection (3 x matchMedia, 3 x CSS.supports, userAgentData) on every `<html>` class flip, and
   `nav-hold` flips on every held D-pad key. It now only re-detects when `glass-lite`, `layout-tv` or `data-glass-force` actually changed. Profile showed `get userAgentData` at ~160 ms of a 7 s key run (4x throttle).
7. Settings > About gets one line, `Loader (Preparing screen): ...` (current DPR decision and the measured median frame).

Not changed on purpose: the D-pad engine (`nav/spatial.tsx`, `scrollAnim.ts`, `flip.ts`): reads happen before writes, scrolling is one rAF ease, no `behavior: smooth`,
`layoutMs` was ~3 ms per press in the profile, so there is no thrash to remove. Posters on TV are requested at 1x and decode async (`art.tsx` `decoding="async"`, windowed rows).
Boot on the shell: `detectCaps()` returns the native shell's measured caps immediately (no decodingInfo probes), the sports and weather modules are lazy chunks, the entry
chunk stays under budget (`tests/unit/b9-budget.test.ts` passes).

## 5. Measurements (headless, 4x CPU throttle, 1920x1080, layout=tv, Fire OS UA; `node scripts/tvperf.mjs`)

rAF frame gaps in ms over the whole interaction (D-pad presses at 180-400 ms cadence), 4x CPU throttle, two interleaved runs per side (before = rel-zj build on :5784, after = this branch on :5783). `>25 ms` is the share of gaps over 25 ms. Machine load average was 13-40 during these runs, so run-to-run spread is as large as most of the differences: treat anything that is not consistent across both runs as noise.

| Scenario | run | p50 before / after | p95 before / after | p99 before / after | >25 ms before / after | task time (ms) before / after |
| --- | --- | --- | --- | --- | --- | --- |
| Live guide (keys) | 1 | 16.7 / 33.3 | 66.7 / 66.6 | 299.9 / 66.6 | 12.4% / 7.2% | 3860 / 1982 |
| Live guide (keys) | 2 | 16.7 / 16.7 | 33.3 / 33.4 | 66.6 / 116.6 | 5.9% / 8.1% | 1632 / 1999 |
| Live guide, CSS-only A/B (3 interleaved runs, same page, only the `will-change` release injected) | 1-3 | 16.7 / 16.7 | 33.3 / 16.8 .. 33.3 | 199.9, 83.3, 100 / 33.4, 50, 50 | 9.7, 9.0, 11.4% / 5.1, 5.4, 6.6% | 2917, 1727, 1531 / 1382, 1128, 1236 |
| Home (keys) | 1 | 83.3 / 16.7 | 599.9 / 166.6 | 866.7 / 466.6 | 73.4% / 36.9% | 19581 / 12778 |
| Home (keys) | 2 | 16.7 / 33.2 | 149.9 / 233.3 | 266.7 / 550 | 35.8% / 50.0% | 9452 / 14545 |
| Title (keys) | 1 | 16.7 / (run lost) | 116.7 / - | 433.3 / - | 24.4% / - | 10791 / - |
| Title (keys) | 2 | 16.7 / 16.7 | 66.6 / 33.4 | 116.7 / 116.7 | 19.6% / 9.5% | 3181 / 2348 |
| Player, controls shown | 1 | 16.7 / 16.7 | 33.4 / 33.4 | 100 / 100 | 12.2% / 10.7% | 2897 / 3312 |
| Player, controls shown | 2 | 16.7 / 16.7 | 83.4 / 50 | 316.7 / 83.4 | 20.0% / 15.0% | 3984 / 1792 |
| Prepare + swarm (software GL, 1x CPU, DPR 2 as on a 4K Stick) | 1 | 5616 / 867 | 5616 / 1050 | n/a | 100% / 100% | see swarm table |

What the table does and does not say:
- Prepare is the only scenario this branch changes substantially, and it moves by an order of magnitude in this setup (swarm table below).
- Live guide: 5 of the 6 paired comparisons (3 CSS-only runs plus the first full run) favour the release of the standing layers, one does not; the effect looks real but modest and is not proven by this noise level.
- Home, Title, Player: no change was aimed at them (Home presses: the only related change is the `glass/manager.ts` guard, worth about 4 ms per press in the profile); the before/after spread here is the measurement noise of this box. Do not read these rows as improvements or regressions. The Home rows (p95 150-600 ms at 4x throttle on this box, both builds) say Home D-pad moves are still the heaviest thing in the app in this setup; the trace shows the cost is mostly native style / layerize / raster (RasterTask ~4 s and Layerize ~1.1 s of a 7 s 40-press run at 4x, software raster) rather than script, so a real-Stick check of Home is the first thing to do (section 7).


Swarm cost, software GL (the GPU process is CPU-bound here, so this is a relative number only), Prepare screen, 700 css px loader:

| Case | canvas buffer | median frame gap |
| --- | --- | --- |
| before, DPR 2 (4K Stick shape) | 1400 x 1400 | 5616 ms |
| after, DPR 2 reported (capped to 1) | 700 x 700 | 867 ms |
| before, DPR 1 | 700 x 700 | 1433 / 1717 ms (2 runs) |
| after, DPR 1 (shader change alone) | 700 x 700 | 750 / 933 ms (2 runs) |

So about 1.8x from the shader alone and about 6.5x with the DPR cap in this software-GL setup. A real Mali/PowerVR GPU is not ALU-bound the same way (fill rate and memory bandwidth matter), so expect a smaller but real gain; the 4x drop in fragments is hardware independent.
Before/after screenshots of the Prepare screen are visually identical in layout, colours and blob shapes.

Single-run notes: Home D-pad key runs showed p95 frame gaps of 230-380 ms with ~65 long tasks per 48 presses at 4x throttle on this box, both before and after
(nothing in this branch targets Home presses; the profile there is dominated by native style / layerize / raster work, not script).

## 6. Gates

- `npm run typecheck`: pass. `npm run lint:compat`: pass.
- `npx vitest run` (full, under load 20-40): 3789 passed, 25 failed; every failure is a timing or load case in files this branch does not touch
  (contract r9-speed / round3 / bff / c8-arr / live-relay-start home-build and timeout tests, `fmp4` 20 s timeout, `compat` 60 s eslint timeout). Re-run alone: `bff`, `b9-budget` (entry JS < 250 KB gz) and the new `zk-tv-budget` pass; `fmp4` and `compat` only time out under this load (`lint:compat` itself passes).
- e2e (mock project, built branch served on :5783): `b5-app-layout -g 'tv1080|tv720'` 2/2 pass. `animations.spec` + `r33-autoplay`: 5 passed, 3 failed, 9 did not run (serial after the first failure). Re-checked against the unmodified rel-zj build: `animations > FLIP poster -> title` and `r33-autoplay > Preparing screen: no invented percentage` (`prepare-eta` not found) fail identically there, so they are pre-existing and not caused by this branch (flagging them for whoever owns the Prepare ETA work). `animations > focus in / out` failed once under load and passed on the repeat (desktop focus timing sample, not a TV path). Because of those failures the rest of `animations.spec` (including its swarm canvas assertions at the end of the FLIP test) could not run in this pass; the canvas count and size are covered by the screenshots above and by the Prepare scenario in `tvperf.mjs` (one 700 css px canvas).

## 7. Real-Stick check (Edison, 10 minutes)

1. Install the build, open Settings > About. Note the line `Loader (Preparing screen): ...` (empty until a Prepare screen has run once).
2. Press Play on a title that is not downloaded yet so the Preparing screen runs for 10+ seconds. Watch the swarm: it should be smooth at 30 fps and look the same as before (slightly softer edges are expected at DPR 1 on a 4K output).
   Back in Settings > About the loader line should read `DPR 1 (Fire TV: fixed), median frame ~33 ms`. A median over ~40 ms means the Stick still cannot hold 30 fps at 700 px: tell me and I will drop the swarm size on TV.
3. Home: hold Right on a rail for 3 seconds, and Down through 5 rows. Settings > About > `Navigation: ... p50 / p95 ... over 33 ms` is the frame probe (it records while arrow keys are used). Press `reset` first, repeat the moves, read it. Targets: p95 <= 50 ms, over-33-ms count small. Compare against the same moves on the previous build.
4. Live: open the guide, move Down/Right about 15 times and read the same line.
5. Remote read-out: failures and slow notes go to `/api/client-log` on the BFF (`docker logs <bff> | grep client-log`); the Settings line is the quickest check because it needs no log access.

What I could not measure and still need a Stick for: real GPU cost of the swarm at 700 px and DPR 1, the layer-count effect of the guide change on Mali/PowerVR, WebView 85's decode of the 1x posters, D-pad latency end to end (the Home key path was only profiled on x86 with software raster), and memory pressure at 1.5 GB over a long session.

## 8. Files and how to re-run

`node scripts/tvperf.mjs --base http://127.0.0.1:<port> --rate 4 --inventory [--dpr 2] [--only home,title,prepare,live,player] [--css '<injected css>']` against a MODE=mock BFF.


`web/src/fx/tvBudget.ts` (new), `web/src/fx/SwarmLoader.tsx` (hooks), `web/src/fx/swarmRender.ts` (shader colours + live count), `web/src/styles/tv-perf.css` (new, imported by `main.tsx`),
`web/src/glass/manager.ts`, `web/src/pages/Settings.tsx` (one line), `scripts/tvperf.mjs` (the audit harness), `tests/unit/zk-tv-budget.test.ts`.
PrepareView.tsx and prepare.css were not touched.
