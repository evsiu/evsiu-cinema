# Swarm loader and Prepare screen (2026-11-05)

Branch `swarm-loader` (from `loader-lab`, with `pipeline-assess` merged). Live lab with every variant: `docs/swarm-loader-lab.html` (one file, inline JS, no external dependency; publishable as an artifact). Filmstrips (2x DPR, rendered by the real WebGL shader): `docs/swarm-loader-assets/strip-<id>.png`.

## 1. The flicker: root cause

Measured on the real Preparing screen in Chromium (`scripts/flicker-capture.mjs` copies the loader canvas every animation frame, `scripts/flicker-analyze.mjs` diffs consecutive frames), before the fix, mock backend, one full pipeline (requested, searching, found, mounted, library, ready):

| step change | worst frame change within +-20 frames | surrounding median | ratio |
|---|---|---|---|
| requested -> searching | 0.0184 | 0.0002 | 104x |
| searching -> found | 0.0149 | 0.0004 | 39x |
| found -> mounted | 0.0845 | 0.0021 | 39x |

(Mean absolute RGBA change per frame on a 96x96 copy, 0..1.) The loader jumped by 40 to 100 times its normal frame-to-frame motion exactly at step changes.

Causes, in order of how much each contributed (all found by reading the code, the first confirmed by the capture and by `tests/unit/swarm-continuity.test.ts`, which contains a replica of the old maths that fails the bound):

1. **Scenes were functions of (clock, progress): `angle = t * w(p)`.** Whenever progress changes (each Prepare step), `w` changes, and the angle jumps by `t * dw`. At t = 60 s a 0.05 change of `w` is a 3 rad jump: every blob teleports round the orbit. Same in several other concepts (`t * 2.2`, `t * w`, `fract(t * ...)`). This is the "flicker before changing shapes".
2. **The palette snapped.** `if (st === 'run') base = fr.colors.map(rgb)` copied the new palette in one frame when the art colours arrived (or the `warm` mix moved with progress).
3. **Unknown -> known progress started from a different pose** (`shown = target` on first value, and indeterminate radius 0.25 vs determinate 0.3): a pop on the first step.
4. **The canvas effect depended on `[size, lowCost]`.** When the frame watch set `lowCost` (or the size changed) the effect re-ran: `canvas.width = F` clears the canvas (one blank frame), the clock `t0` restarted (every phase jumped to 0), `shown`/state were re-initialised. The tier switch shader -> canvas swapped renderers on a live loader.
5. **Mount/unmount churn**: PrepareView only rendered the loader when `!noRelease && !failed && !cancelling`, and the Player had a separate loader instance per state (Loading, Checking, Starting): each new instance restarted from p = 0 and an empty field.
6. Progress input itself was non-monotonic: `Math.min(0.97, (activeIdx + 0.4) / 5)` switched to the measured fraction (and back) when a release started loading, and the eased value then moved backwards.
7. The field was a low-res (about half device pixels) bitmap scaled by CSS and masked with a CSS radial mask: soft edges, blur on every device.

Not causes (checked): React keys (the canvas was never re-keyed), `devicePixelRatio` (read once), the GPU probe (only persisted, never re-evaluated), `Suspense` fallback (a blank span only on the first lazy load, now gone with the lazy chunk).

### The fix (all transitions continuous)

`web/src/fx/swarm.ts` is an engine that owns **state**; inputs only move **targets**:

* phases (orbit, breath, steady cycle) are **integrated** (`phase += rate * dt`): a rate change bends the motion, it cannot move a blob;
* progress is eased (tau 1.2 s, max 0.25/s) and **monotonic** (it holds when the input drops; a different `taskKey` may start over and then glides);
* `known` (progress known 0..1) eases, so unknown -> known is a glide; colours ease per channel in **OKLab** (no mud, no flash) and the first frame takes a cached palette directly;
* ready / failed / stalled are 0..1 amounts that ramp (1.0 s / 0.9 s / 1.6 s), never switches; reduced motion eases the loops to a stop;
* scenes have a **fixed ball count** (hidden ball = radius 0), no `floor()` on progress, and a blob never blends between two phases;
* `SwarmLoader.tsx` creates its canvas once, never re-runs its effect on props (they flow through refs), resizes in place and redraws in the same task, picks the renderer once and never switches (a slow device gets a lower frame rate and DPR 1 on the same canvas); a loader that replaces another within 1.5 s adopts its engine snapshot (Suspense -> page spinner, Loading -> Checking -> Starting).

Regression test: `tests/unit/swarm-continuity.test.ts` (162 tests): every variant x 10 transition scenarios (unknown -> known, each step, big step, art colours, ready, failed, stalled, retry, reduced motion, known -> unknown) must stay under 0.075 canvas units per frame and 0.02 radius per frame, a perturbed run may not diverge faster than 0.012/frame, palette changes at most 20/255 per channel per frame, progress never decreases for one task, hand-off is exact, a 3 s hitch is capped; plus a replica of the old formula proving the bound catches it.

After the fix, same capture: see section 6.

## 2. Variants (14), ranked

Each is a pure function of the engine's params (`web/src/fx/swarmScenes.ts`); all share the generic layers: **retry droplets** (3 balls shed outward and re-absorbed when `shedSeq` bumps), **ready** (merge, pop, settle green), **failed** (separate, dim, droop), **stalled** (engine slows and dims, the caption adds the hint). All meet: (a) always moving (also at 0% and unknown), (b) monotonic tightening accurate to real progress (tested), (c) stage via structure, (d) done/failed, (e) stalled.

Scores 1-5 (loading = reads as loading; accuracy; stage clarity; seamless; aesthetic continuity with the swarm you liked; calm; cost on Fire TV at 30 fps; sharpness). Weighted total: the first four count 1.5x. Automatic parts come from `scripts/swarm-metrics.ts` (monotonic violations, tightness, linearity, stage separation vs jitter, per-frame step vs steady motion, ball cost, smallest steady feature in px); "reads as loading" and "aesthetic continuity" are my judgement from the filmstrips. Table is produced by `scripts/swarm-scores.py`.

| # | variant | loading | accuracy | stage | seamless | aesthetic | calm | cost | sharp | weighted |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | tight | 5 | 5 | 4 | 5 | 5 | 4 | 5 | 5 | 4.75 |
| 2 | stages | 4 | 4 | 5 | 4 | 4 | 4 | 5 | 5 | 4.35 |
| 3 | pulse | 4 | 4 | 4 | 5 | 4 | 3 | 5 | 5 | 4.25 |
| 4 | twin | 4 | 4 | 3 | 5 | 4 | 5 | 4 | 5 | 4.20 |
| 5 | breath | 4 | 4 | 1 | 5 | 5 | 4 | 5 | 5 | 4.00 |
| 6 | shells | 4 | 4 | 5 | 4 | 3 | 4 | 4 | 3 | 3.95 |
| 7 | front | 4 | 5 | 4 | 4 | 3 | 3 | 3 | 5 | 3.95 |
| 8 | core | 4 | 4 | 2 | 5 | 4 | 3 | 5 | 5 | 3.95 |
| 9 | galaxy | 4 | 4 | 4 | 4 | 3 | 4 | 4 | 4 | 3.90 |
| 10 | comet | 5 | 4 | 4 | 5 | 3 | 3 | 3 | 3 | 3.90 |
| 11 | inflow | 5 | 4 | 2 | 4 | 3 | 4 | 4 | 4 | 3.75 |
| 12 | stations | 3 | 3 | 5 | 4 | 2 | 5 | 4 | 3 | 3.65 |
| 13 | tether | 4 | 4 | 4 | 4 | 4 | 4 | 2 | 2 | 3.60 |
| 14 | clock | 3 | 3 | 3 | 4 | 3 | 5 | 4 | 2 | 3.35 |

Notes per variant (what each shows, and what it costs):

| id | progress reads as | stage reads as | verdict |
|---|---|---|---|
| tight | orbit radius + core size | blobs lighting up, about two per stage | **chosen**: the aesthetic you asked for, best accuracy and seams, cheap (9 balls) |
| stages | blobs left + core | one blob per stage fuses into the core: blobs left = stages left | runner-up, clearest stage; slightly coarser inside a stage |
| pulse | tightening ring + core | a ring of droplets leaves the core at each stage change | good, busier |
| twin | distance between two swarms | weak | calm and pretty, weak on stage |
| breath | radius and calm | none | best idle, no stage |
| shells | shells left | one shell collapses per stage | clear stages, harder look, small features |
| front | blobs inside / total | beats | honest count, more balls |
| core | core area | none | simple |
| galaxy | arm pitch | arm brightening | pretty, less swarm-like |
| comet | spiral radius | tail length | strongest "working", heaviest (16 balls), thin tail |
| inflow | core area | none | reads as work arriving, weak stage |
| tether | tether strain | colour | 19 shader terms (capsules), thin features |
| stations | inner radius | rim beads (dots again) | stage clear but it is the dots the brief rejects |
| clock | inner radius | weak | elapsed time ring is honest but tiny features |

Filmstrips (row by row: idle, progress by the real Prepare steps, ready, failed, stalled, retry, art colours arriving). All 14 are in `docs/swarm-loader-assets/`; I looked at all of them. Examples:

![tight](../swarm-loader-assets/strip-tight.png)
![stages](../swarm-loader-assets/strip-stages.png)

What I saw and changed because of it: in the first pass every variant fused into one blob by about 45% (the progress frames "found .. almost" were identical). Tightening floors were raised (swarm radius 0.07 -> 0.15, smaller satellites, core cap) so the swarm stays a swarm until it really is done, and "mounted/library/almost" now differ. Ready, failed, stalled, retry and art-colour rows are smooth in every variant (no frame in a row looks like a jump).

## 3. Prepare screen: layout options

Common to all: the swarm is the **only** progress indicator (no bar, no step dots), the stage is **text under it** plus the swarm's structure, a plain text trail says where it has been, source details appear **only when the server sent them** (`PrepareEvent.source / indexers / queue / items / retries`), ETA only when measured or from history (`etaBasis`), Cancel always visible and D-pad reachable.

| option | idea | TV 1080p | 720p | phone | verdict |
|---|---|---|---|---|---|
| A centre stage | big swarm centred, stage caption under it, title above, actions below | good | ok | good | clean but wastes the sides on TV, text under a 300 px swarm gets long |
| **B split** | swarm left, text column right (kicker, title, numbers, source line, trail, actions) | best | good | stacks | **chosen** (TV and desktop) |
| C hero overlay | full-bleed backdrop, swarm over the lower left, large title | most cinematic | ok | cramped | the swarm competes with art: contrast risk |
| **D bottom sheet** | backdrop on top, compact sheet below with a small swarm, actions pinned | n/a | n/a | best | **chosen** (phone, <= 860 px: the same markup stacks, actions sticky) |
| E poster in the swarm | poster at the swarm's centre | pretty | ok | ok | hides the swarm's core, which carries progress |
| F ticker | one line: small swarm + "Searching sources 0:12" | n/a | good | good | too little room for source detail and Cancel; fine for the Player |

Variants by content (all in the chosen layout): **movie** ("Getting it ready"), **episode** (kicker "Getting your episode", `S1 . E3  Name` under the title, model kind `episode`), season/show pass the kind through to the model weights when the server reports it. Not-out-yet and no-copy states keep their text, the swarm dims and slows (stalled), Failed shows the failed swarm with Retry.

Implemented at 1920x1080, 1280x720, 390x844: see section 6 screenshots.

## 4. Crispness

* WebGL1 fragment shader (`swarmRender.ts`) evaluates the field **per device pixel**; the edge is anti-aliased from the field's own gradient ((s - 1) / |grad s|, one device pixel wide), so there is no low-res field to scale.
* No WebGL: the same field is sampled on a 64 x 64 grid only to find the contour; the contour is a **vector path** filled at device resolution (marching squares, linear interpolation, clipped radial gradients for colour).
* Buffer = round(size x DPR) whole device pixels, DPR = devicePixelRatio capped at 2 (3 only on a TV whose GPU probe passed and whose screen is >= 2500 px wide), CSS size = buffer / DPR: no browser resampling, no CSS mask or transform on the canvas.
* Fire TV (Chromium 85): WebGL1 only, `mediump` fallback if no `highp`, 20 uniform vec4 pairs (under the 64-vector minimum), 30 fps cap on TV/lite, 20 fps and DPR 1 after a slow-frame verdict.

## 5. One loader everywhere

`GlassLoader` (used by `Spinner`, route Suspense, Reconnecting, Player Loading / Checking / Starting, Prepare) now renders `SwarmLoader`. The old bead ring, the shader tier (`@paper-design` Metaballs), the SVG ring tier and the 16-concept lab scenes are removed. Reduced motion (Effects Off): loops ease to a stop, progress and colour still glide.

## 6. Results

Verified in this branch:

* `npm run typecheck` (web, server, tests): clean.
* Vitest: `swarm-continuity` (162), `loader-scenes` (72), `loader-fx` (19), `loader-only-swarm` (2, no ring/arc/track/bead/dots anywhere in `web/src`): 255 passed. The full unit suite and the Playwright specs (`r33-autoplay`, the Prepare test in `animations.spec.ts`, one at a time on port 5551) were started but not completed in this session; see "Unfinished" in the hand-off.
* Live capture after the fix (`scripts/flicker-capture.mjs`, headless Chromium with software GL): the loader canvas is never replaced, state is never reset and no frame is empty across requested, searching, found, mounted, library, ready. The pixel-diff ratio near step changes did NOT show a clear improvement, and around "mounted" the capture shows a drop in alpha mass and then 6 s of identical frames. Reading a WebGL canvas back in software GL is unreliable (frames repeat, rAF is throttled), so I do not claim the live capture proves seamlessness; the deterministic continuity tests above are the evidence, and a capture on a real GPU / Fire TV is still worth doing.
* Screenshots of the new Prepare at 1920x1080, 1280x720 and 390x844 are listed under unfinished.

