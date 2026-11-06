# Loader options (2026-11-05)

Brief: keep the metaball look (soft glassy blue / cyan / violet gooey blobs, sharp, not blurry, not clipped) but make the loader read as
**loading** and show **progress**. 16 concepts were built and judged live. **Shipped: Bead ring.**

## How it was explored

- `web/src/fx/loaderScenes.ts`: every concept is a pure function `(t, p) -> balls` (p = 0..1, or null when progress is unknown), plus the one
  field renderer (`renderField`) that MetaCanvas now uses too. Capsules (a ball stretched between two points) were added to the renderer
  so liquid levels, streams and bars are possible. Generic finish (`finaleBalls`: merge, pop, shed four droplets, settle green) and
  generic failure (`failBalls`: separate onto a ring, dim, droop) apply to every concept.
- Lab: `node scripts/loader-lab.mjs <outDir> --shots` builds `web/loader-lab/` into a self-contained page (open `index.html` from disk)
  and writes a filmstrip per concept. Cards show every concept twice (left: no progress known; right: the progress slider, Run 0-100,
  Ready, Error, lowCost toggle). `?strip=<id>` renders 4 rows x 6 frames: loop, progress 5-97 %, ready 0-1.3 s, error 0-2 s.
- Filmstrips are in `docs/loader-lab/` (one JPG per concept, plus `gallery.png`).
- Clipping: `tests/unit/loader-scenes.test.ts` renders every concept in every state, full and lowCost, and fails if any visible pixel
  passes 86 % of the radius (where the app's circular mask starts to fade). Six concepts were over and are scaled in (`FIT`).

## Scores (1-5, 5 best)

Cost: 5 = cheap. Measured in V8 on this box (ms per frame at the 104 px field / 56 px lowCost field); a Fire TV is roughly 10-20x slower, so
the 56 px figure is the one that matters there (0.2 ms here, a few ms on the TV, well under the 50 ms lowCost frame gap).
Calm = not distracting over a 20-60 s wait.

| Rank | Concept | Reads as loading | Shows progress | Continuity | Cost | Sharp | Calm | Total | ms 104 / 56 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Bead ring** (`beads`) | 5 | 5 | 4 | 3 | 5 | 4 | **26** | 0.87 / 0.22 |
| 2 | Gooey bar (`bar`) | 4 | 5 | 3 | 4 | 5 | 4 | 25 | 0.56 / 0.17 |
| 2 | Binary merge (`binary`) | 3 | 3 | 5 | 5 | 5 | 4 | 25 | 1.13 / 0.12 |
| 2 | Four steps fuse (`steps`) | 3 | 4 | 4 | 5 | 5 | 4 | 25 | 0.41 / 0.12 |
| 2 | Breathing core (`core`) | 3 | 3 | 5 | 5 | 5 | 4 | 25 | 0.48 / 0.15 |
| 6 | Clock sweep (`sweep`) | 4 | 5 | 4 | 2 | 4 | 4 | 23 | 2.33 / 0.56 |
| 6 | Rising liquid (`vessel`) | 3 | 5 | 3 | 4 | 4 | 4 | 23 | 1.14 / 0.20 |
| 6 | Sand timer (`hourglass`) | 4 | 4 | 3 | 5 | 4 | 3 | 23 | 0.51 / 0.16 |
| 9 | Baton relay (`baton`) | 4 | 3 | 4 | 4 | 4 | 3 | 22 | 0.68 / 0.20 |
| 9 | Drip counter (`drip`) | 3 | 4 | 2 | 5 | 5 | 3 | 22 | 0.93 / 0.17 |
| 11 | Pour into pool (`pour`) | 3 | 4 | 3 | 4 | 4 | 3 | 21 | 0.92 / 0.27 |
| 12 | Tightening swarm (`swarm`) | 3 | 3 | 5 | 4 | 3 | 2 | 20 | 0.83 / 0.18 |
| 12 | Heartbeat (`heart`) | 3 | 2 | 4 | 5 | 4 | 2 | 20 | 0.62 / 0.18 |
| 14 | Zipper strands (`zipper`) | 3 | 5 | 3 | 2 | 3 | 3 | 19 | 1.05 / 0.24 |
| 15 | Infinity comet (`comet`) | 4 | 1 | 4 | 3 | 3 | 3 | 18 | 0.73 / 0.18 |
| 15 | Newton cradle (`cradle`) | 3 | 2 | 2 | 5 | 3 | 3 | 18 | 0.46 / 0.14 |

## Rationale

**Bead ring wins** because it is the only concept that is instantly a *progress spinner* and still unmistakably the metaball look.
- At a glance: a dotted track is the universal "loading ring". With unknown progress a short, fat, gooey run chases round it; no end is implied.
- Progress: the lit beads bridge into one liquid arc (the metaball merge is the progress fill), the leading bead is biggest, the unlit beads stay as
  small separate dots, so "how much is left" is readable from the dots alone. 12 beads = 8 % per bead; the shown value eases toward the real one.
- Continuity: same palette (art-aware, warms toward the end), same soft-threshold field, same 150 px, same mask and scrim.
- Sharp: small beads on a thin ring keep crisp edges; nothing is a big flat blob (the weakness of Rising liquid, Pour and Zipper, which look like
  solid slabs at 150 px).
- Ready: the arc closes to a ring, the ring merges into one blob, pops (overshoot), sheds four droplets that return, settles green and still.
- Error: beads separate onto a ring, dim to rose-grey, droop slowly; stays calm.
- Cost: 12 balls (10 in lowCost); 0.22 ms at the 56 px field here. Sweep (21 balls because of its capsule arc) was the dearest.

Notes on the others:
- Gooey bar is a close second and the right pick for wide layouts (not needed here: the loader is a 150 px square). Its fill is the best progress read.
- Binary merge / Breathing core / Four steps are the most on-brand and calmest but say "something is happening", not "loading".
- Clock sweep is the same idea as Bead ring with a continuous arc: heavier (21 balls) and its no-progress trail merges into one drop.
- Rising liquid, Pour, Zipper read progress best of the non-ring concepts but become big flat slabs; Comet, Heartbeat, Cradle show no progress.
- Sand timer and Drip counter are charming, but the flip / drips draw the eye over a 60 s wait.

## What shipped

- `MetaCanvas` draws the Bead ring scene (props `frame`, `size`, `lowCost` unchanged). `LoaderFrame` gained `progress: number | null` and
  `state: 'run' | 'ready' | 'failed'`; `failedFrame()` is new; `MetaLoader` gained `failed?: boolean` (default false) and adds `ml-failed`.
- Tiers kept (`resolveLoaderTier` unchanged: shader / canvas / ring, ring only for Effects Off). The Paper shader cannot draw a progress arc, so
  the `shader` tier now renders the same canvas scene (full 104 px field); `fx/MetaShader.tsx` and the frame-watch demotion are unchanged but the
  shader chunk is no longer loaded.
- `PrepareView` is unchanged: it already passes `progress` (0..1, 1 on the ready step) and the art. Nothing in it reports a failure yet, so `failed`
  is available but not wired.
